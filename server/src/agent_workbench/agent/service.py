from __future__ import annotations

import asyncio
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select

from agent_workbench.agent.collaboration import (
    READ_ONLY_ROLES,
    DelegationPlan,
    DelegationTaskSpec,
    build_synthesis_messages,
    effective_permission,
    normalize_report,
    parse_delegation_plan,
)
from agent_workbench.agent.connector_mcp import build_connector_tools
from agent_workbench.agent.external_tools import (
    add_connector_tools,
    add_result_reader,
    build_web_search_tools,
    wrap_mcp_tools,
)
from agent_workbench.agent.mcp_results import McpResultStore
from agent_workbench.agent.context import ConversationContext, prepare_conversation_context
from agent_workbench.agent.model import (
    WORKSPACE_TOOL_DEFINITIONS,
    ModelConfig,
    build_chat_model,
    build_summary_model,
)
from agent_workbench.agent.orchestrator import OrchestrationRunner
from agent_workbench.agent.prompts import CHILD_REPORT_PROMPT, COLLABORATION_PLANNER_PROMPT
from agent_workbench.agent.runner import AgentRunner
from agent_workbench.agent.protocol import tool_channel
from agent_workbench.agent.web_search_mcp import WebSearchMcp
from agent_workbench.config import Settings
from agent_workbench.db import SessionLocal
from agent_workbench.models import AgentRun, Conversation, DelegationTask, ToolCall
from agent_workbench.repositories import (
    create_agent_report,
    create_delegation_task,
    create_run,
    finalize_run,
    record_conversation_usage,
    record_event,
)


class DatabaseRunRepository:
    def __init__(self, run_id: UUID) -> None:
        self.run_id = run_id

    async def record_event(self, run_id: UUID, event_type: str, payload: dict[str, Any]) -> None:
        async with SessionLocal() as db:
            run = await db.get(AgentRun, run_id)
            if run is not None:
                await record_event(
                    db,
                    run_id,
                    event_type,
                    payload,
                    parent_run_id=run.parent_run_id,
                    child_run_id=(
                        run.id
                        if run.parent_run_id
                        else UUID(str(payload["child_run_id"]))
                        if payload.get("child_run_id")
                        else None
                    ),
                )
                if event_type == "run.completed":
                    finalize_run(run, "succeeded")
                    parts_payload = payload.get("parts")
                    if isinstance(parts_payload, list) and parts_payload:
                        parts = parts_payload
                    else:
                        text = str(payload.get("content", ""))
                        parts = [{"type": "markdown", "content": text}] if text else []
                    from agent_workbench.agent.content_schema import parts_to_plain_text

                    run.result_summary = parts_to_plain_text(parts)[:4_000]
                    if run.parent_run_id is None:
                        from agent_workbench.repositories import create_message

                        await create_message(
                            db,
                            user_id=run.user_id,
                            conversation_id=run.conversation_id,
                            run_id=run.id,
                            role="assistant",
                            parts=parts,
                        )
                elif event_type == "run.failed":
                    finalize_run(run, "failed", error_message=str(payload.get("error", "未知错误")))
                elif event_type == "run.cancelled":
                    finalize_run(run, "cancelled")
                elif event_type == "run.usage":
                    conversation = await db.get(Conversation, run.conversation_id)
                    if conversation is not None:
                        await record_conversation_usage(
                            db,
                            conversation,
                            input_tokens=int(payload.get("input_tokens", 0) or 0),
                            output_tokens=int(payload.get("output_tokens", 0) or 0),
                            context_window_tokens=int(payload.get("context_window_tokens", 0) or 0),
                            compressed=bool(payload.get("compression_applied", False)),
                            additional_input_tokens=int(payload.get("summary_input_tokens", 0) or 0),
                            additional_output_tokens=int(payload.get("summary_output_tokens", 0) or 0),
                        )
                    run.input_tokens = int(payload.get("input_tokens", 0) or 0)
                    run.output_tokens = int(payload.get("output_tokens", 0) or 0)
                elif event_type == "tool.requested":
                    request = payload
                    existing = await db.execute(
                        select(ToolCall).where(ToolCall.request_id == request["request_id"])
                    )
                    if existing.scalar_one_or_none() is None:
                        db.add(
                            ToolCall(
                                request_id=request["request_id"],
                                run_id=run.id,
                                user_id=run.user_id,
                                workspace_id=UUID(request["workspace_id"]),
                                tool_name=request["tool"],
                                relative_path=request["path"],
                                arguments_json=request.get("arguments", {}),
                                status="awaiting_approval" if request.get("requires_approval") else "waiting_for_client",
                            )
                        )
                elif event_type in {"tool.completed", "tool.failed"}:
                    request_id = payload.get("request_id")
                    if request_id:
                        tool_result = await db.execute(
                            select(ToolCall).where(ToolCall.request_id == request_id)
                        )
                        tool_call = tool_result.scalar_one_or_none()
                        if tool_call is not None:
                            tool_call.status = payload.get("status", "failed")
                            tool_call.result_json = payload
                            tool_call.error_message = payload.get("error_message")
            await db.commit()


class RunManager:
    def __init__(self, settings: Settings, connector_runtime: Any | None = None) -> None:
        self.settings = settings
        self.runners: dict[UUID, AgentRunner] = {}
        self.orchestrators: dict[UUID, OrchestrationRunner] = {}
        self.parent_by_child: dict[UUID, UUID] = {}
        self.task_by_child: dict[UUID, str] = {}
        self.child_tool_counts: dict[UUID, int] = {}
        self.child_runs_by_parent: dict[UUID, set[UUID]] = {}
        self.delegation_task_ids: dict[UUID, dict[str, UUID]] = {}
        self.delegation_task_by_child: dict[UUID, UUID] = {}
        self._event_queues: dict[UUID, set[asyncio.Queue[dict[str, Any]]]] = {}
        self._event_locks: dict[UUID, asyncio.Lock] = {}
        self._write_locks: dict[str, asyncio.Lock] = {}
        self.web_search_mcp = WebSearchMcp(settings)
        self.mcp_result_store = McpResultStore(
            endpoint=settings.minio_endpoint,
            access_key=settings.minio_access_key,
            secret_key=settings.minio_secret_key,
            bucket=settings.minio_bucket,
            secure=settings.minio_secure,
        )
        self.connector_runtime = connector_runtime

    async def prepare_context(
        self,
        db,
        *,
        model_config: ModelConfig | None = None,
        **kwargs: Any,
    ) -> ConversationContext:
        try:
            summary_model = build_summary_model(model_config)
        except Exception:
            summary_model = None
        return await prepare_conversation_context(
            db,
            settings=self.settings,
            summary_model=summary_model,
            context_window_tokens=(
                model_config.context_window_tokens if model_config else None
            ),
            **kwargs,
        )

    async def start(
        self,
        *,
        run_id: UUID,
        user_id: UUID,
        conversation_id: UUID,
        workspace_id: UUID | None,
        content: str,
        history: list[dict[str, Any]] | None = None,
        prepared_messages: list[dict[str, Any]] | None = None,
        context_usage: dict[str, Any] | None = None,
        model_config: ModelConfig | None = None,
        connectors: Sequence[Any] = (),
        permission_mode: str = "default",
        execution_mode: str = "auto",
    ):
        if execution_mode == "single":
            return await self._launch_agent(
                run_id=run_id,
                user_id=user_id,
                conversation_id=conversation_id,
                workspace_id=workspace_id,
                content=content,
                history=history,
                prepared_messages=prepared_messages,
                context_usage=context_usage,
                model_config=model_config,
                connectors=connectors,
                permission_mode=permission_mode,
                role="parent",
                finalize=True,
            )

        task_ids: dict[str, UUID] = {}

        async def planner() -> DelegationPlan:
            planner_model = build_chat_model(model_config, workspace_tools=[])
            response = await planner_model.ainvoke([
                {"role": "system", "content": COLLABORATION_PLANNER_PROMPT},
                {"role": "user", "content": content},
            ])
            plan = parse_delegation_plan(self._response_text(response))
            if plan.split:
                async with SessionLocal() as db:
                    parent = await db.get(AgentRun, run_id)
                    if parent is None:
                        raise RuntimeError("父运行不存在")
                    parent.status = "waiting_for_approval"
                    for spec in plan.tasks:
                        task = await create_delegation_task(
                            db,
                            parent_run_id=run_id,
                            title=spec.title,
                            instruction=spec.instruction,
                            role=spec.role,
                            priority=spec.priority,
                            depends_on=list(spec.depends_on),
                        )
                        task_ids[spec.id] = task.id
                        self.delegation_task_ids.setdefault(run_id, {})[spec.id] = task.id
                    await db.commit()
            return plan

        async def child_runner(spec: DelegationTaskSpec) -> dict[str, Any]:
            child_id = UUID(int=0)
            async with SessionLocal() as db:
                parent = await db.get(AgentRun, run_id)
                if parent is None:
                    raise RuntimeError("父运行不存在")
                child = await create_run(
                    db,
                    run_id=uuid4(),
                    user_id=user_id,
                    conversation_id=conversation_id,
                    model_name=model_config.model_name if model_config else None,
                    parent_run_id=run_id,
                    agent_profile_id=spec.role,
                    role=spec.role,
                    depth=1,
                    prompt=spec.instruction,
                )
                child_id = child.id
                task_id = task_ids.get(spec.id)
                if task_id is not None:
                    task = await db.get(DelegationTask, task_id)
                    if task is not None:
                        task.child_run_id = child.id
                        task.status = "running"
                        task.started_at = datetime.now(UTC)
                await db.commit()
            self.parent_by_child[child_id] = run_id
            self.task_by_child[child_id] = spec.id
            if task_id is not None:
                self.delegation_task_by_child[child_id] = task_id
            self.child_runs_by_parent.setdefault(run_id, set()).add(child_id)
            await self._publish_orchestration_event(
                run_id,
                "child_run.started",
                {"task_id": spec.id, "child_run_id": str(child_id), "title": spec.title, "role": spec.role},
            )
            lock = None
            if spec.role == "implementer" and workspace_id is not None:
                lock = self._write_locks.setdefault(str(workspace_id), asyncio.Lock())
            if lock is None:
                return await self._run_child_agent(
                    child_id, spec, user_id, conversation_id, workspace_id, model_config,
                    connectors, permission_mode, task_ids.get(spec.id), run_id,
                )
            async with lock:
                return await self._run_child_agent(
                    child_id, spec, user_id, conversation_id, workspace_id, model_config,
                    connectors, permission_mode, task_ids.get(spec.id), run_id,
                )

        async def parent_runner(report_digest: str) -> None:
            parent_content, parent_messages = build_synthesis_messages(
                content, prepared_messages, report_digest
            )
            parent_task = await self._launch_agent(
                run_id=run_id,
                user_id=user_id,
                conversation_id=conversation_id,
                workspace_id=workspace_id,
                content=parent_content,
                history=history,
                prepared_messages=parent_messages,
                context_usage=context_usage,
                model_config=model_config,
                connectors=connectors,
                permission_mode=permission_mode,
                role="parent",
                tools_enabled=not bool(report_digest),
                finalize=True,
            )
            await self.wait(run_id)
            if parent_task is None:
                raise RuntimeError("父 Agent 未启动")

        orchestrator = OrchestrationRunner(
            planner=planner,
            child_runner=child_runner,
            parent_runner=parent_runner,
            emit=lambda event_type, payload: self._handle_orchestration_event(run_id, event_type, payload),
            content=content,
        )
        self.orchestrators[run_id] = orchestrator
        asyncio.create_task(orchestrator.start())
        return None

    async def _run_child_agent(
        self,
        child_id: UUID,
        spec: DelegationTaskSpec,
        user_id: UUID,
        conversation_id: UUID,
        workspace_id: UUID | None,
        model_config: ModelConfig | None,
        connectors: Sequence[Any],
        parent_permission: str,
        task_id: UUID | None,
        parent_run_id: UUID,
    ) -> dict[str, Any]:
        runner = await self._build_runner(
            child_id,
            workspace_id=workspace_id,
            model_config=model_config,
            connectors=connectors,
            permission_mode=effective_permission(parent_permission, spec.role),
            role=spec.role,
        )
        task = await runner.launch(
            f"{CHILD_REPORT_PROMPT}\n\n任务：{spec.instruction}",
            user_id=user_id,
            conversation_id=conversation_id,
            workspace_id=workspace_id,
            run_id=child_id,
            context_usage={},
        )
        await runner.wait(child_id)
        if task.status != "succeeded":
            task_status = "cancelled" if task.status == "cancelled" else "failed"
            message = task.error_message or ("子 Agent 已取消" if task_status == "cancelled" else "子 Agent 执行失败")
            await self._finish_delegation_task(task_id, task_status, message)
            raise RuntimeError(message)
        try:
            report = normalize_report(task.assistant_content)
        except ValueError:
            report = normalize_report({"summary": task.assistant_content[:4_000], "confidence": 0.4})
        async with SessionLocal() as db:
            await create_agent_report(
                db,
                child_run_id=child_id,
                summary=report.summary,
                findings=report.findings,
                recommendations=report.recommendations,
                artifacts=report.artifacts,
                confidence=report.confidence,
                needs_follow_up=report.needs_follow_up,
            )
            await db.commit()
        await self._finish_delegation_task(task_id, "succeeded", None)
        return {
            "child_run_id": str(child_id),
            "summary": report.summary,
            "findings": report.findings,
            "recommendations": report.recommendations,
            "artifacts": report.artifacts,
            "confidence": report.confidence,
            "needs_follow_up": report.needs_follow_up,
        }

    async def _finish_delegation_task(self, task_id: UUID | None, status: str, error: str | None) -> None:
        if task_id is None:
            return
        async with SessionLocal() as db:
            task = await db.get(DelegationTask, task_id)
            if task is not None:
                task.status = status
                task.error_message = error
                task.completed_at = datetime.now(UTC)
            await db.commit()

    async def _cancel_delegation_tasks(
        self, *, parent_run_id: UUID | None = None, child_run_id: UUID | None = None
    ) -> None:
        if child_run_id is not None:
            tracked = self.delegation_task_by_child.get(child_run_id)
            task_ids = [tracked] if tracked else []
        else:
            task_ids = list(self.delegation_task_ids.get(parent_run_id, {}).values())
        if not task_ids:
            return
        async with SessionLocal() as db:
            for task_id in task_ids:
                task = await db.get(DelegationTask, task_id)
                if task is not None and task.status in {"pending", "running"}:
                    task.status = "cancelled"
                    task.completed_at = datetime.now(UTC)
            await db.commit()

    async def _build_runner(
        self,
        run_id: UUID,
        *,
        workspace_id: UUID | None,
        model_config: ModelConfig | None,
        connectors: Sequence[Any],
        permission_mode: str,
        role: str,
        tools_enabled: bool = True,
        finalize: bool = False,
    ) -> AgentRunner:
        external_tools = {}
        if tools_enabled:
            web_tools = await self.web_search_mcp.get_tools()
            external_tools = build_web_search_tools(web_tools)
            if self.connector_runtime is None:
                legacy_connectors = [
                    (item[0], item[1]) if isinstance(item, tuple) else (item.name, item.url)
                    for item in connectors
                ]
                legacy_tools = await build_connector_tools(legacy_connectors, base={})
                external_tools.update(wrap_mcp_tools(legacy_tools))
            else:
                for connector in connectors:
                    runtime_tools = await self.connector_runtime.tools(connector.id)
                    if runtime_tools:
                        external_tools = add_connector_tools(
                            external_tools,
                            connector_id=connector.id,
                            connector_name=connector.name,
                            transport=connector.transport,
                            tools=runtime_tools,
                        )
            if external_tools:
                external_tools = add_result_reader(external_tools, self.mcp_result_store)
        if not tools_enabled:
            allowed = set()
            workspace_tools = []
        elif workspace_id is None:
            allowed = set()
            workspace_tools = []
        elif role in READ_ONLY_ROLES:
            allowed = {"workspace.list", "workspace.read"}
            workspace_tools = [
                definition for definition in WORKSPACE_TOOL_DEFINITIONS
                if definition["function"]["name"] in allowed
            ]
        else:
            allowed = None
            workspace_tools = None
        runner = AgentRunner(
            model=build_chat_model(
                model_config,
                [spec.tool for spec in external_tools.values()],
                workspace_tools=workspace_tools,
            ),
            repositories=DatabaseRunRepository(run_id),
            channel=tool_channel,
            external_tools=external_tools,
            result_store=self.mcp_result_store,
            max_external_tool_rounds=self.settings.max_external_tool_rounds,
            max_workspace_tool_rounds=self.settings.max_workspace_tool_rounds,
            permission_mode=permission_mode,
            allowed_workspace_tools=allowed,
            event_sink=self._forward_runner_event,
            finalize=finalize,
        )
        self.runners[run_id] = runner
        return runner

    async def _launch_agent(self, *, run_id: UUID, user_id: UUID, conversation_id: UUID, workspace_id: UUID | None, content: str, history: list[dict[str, Any]] | None, prepared_messages: list[dict[str, Any]] | None, context_usage: dict[str, Any] | None, model_config: ModelConfig | None, connectors: Sequence[Any], permission_mode: str, role: str, tools_enabled: bool = True, finalize: bool = False):
        runner = await self._build_runner(
            run_id,
            workspace_id=workspace_id,
            model_config=model_config,
            connectors=connectors,
            permission_mode=permission_mode,
            role=role,
            tools_enabled=tools_enabled,
            finalize=finalize,
        )
        return await runner.launch(
            content,
            user_id=user_id,
            conversation_id=conversation_id,
            workspace_id=workspace_id,
            run_id=run_id,
            history=history,
            prepared_messages=prepared_messages,
            context_usage=context_usage,
        )

    @staticmethod
    def _response_text(response: Any) -> str:
        content = getattr(response, "content", response)
        if isinstance(content, list):
            return "".join(str(item.get("text", "")) if isinstance(item, dict) else str(item) for item in content)
        return str(content)

    async def _handle_orchestration_event(self, run_id: UUID, event_type: str, payload: dict[str, Any]) -> None:
        if event_type == "orchestration.partial_failure":
            await self._fail_unscheduled_delegation_tasks(
                run_id, dict(payload.get("failures") or {})
            )
        await self._publish_orchestration_event(run_id, event_type, payload)

    async def _fail_unscheduled_delegation_tasks(self, parent_run_id: UUID, failures: dict[str, str]) -> None:
        task_ids = self.delegation_task_ids.get(parent_run_id, {})
        async with SessionLocal() as db:
            for spec_id, reason in failures.items():
                task_id = task_ids.get(spec_id)
                if task_id is None:
                    continue
                task = await db.get(DelegationTask, task_id)
                if task is not None and task.status in {"pending", "waiting_for_dependencies"}:
                    task.status = "failed"
                    task.error_message = reason
                    task.completed_at = datetime.now(UTC)
            await db.commit()

    async def _publish_orchestration_event(self, run_id: UUID, event_type: str, payload: dict[str, Any]) -> None:
        lock = self._event_locks.setdefault(run_id, asyncio.Lock())
        async with lock:
            await DatabaseRunRepository(run_id).record_event(run_id, event_type, payload)
            await self._publish_to_subscribers(run_id, event_type, payload)

    async def _forward_runner_event(self, run_id: UUID, event_type: str, payload: dict[str, Any]) -> None:
        await self._publish_to_subscribers(run_id, event_type, payload)
        parent_id = self.parent_by_child.get(run_id)
        if parent_id is not None:
            task_id = self.task_by_child.get(run_id)
            if task_id is None:
                return
            if event_type in {"tool.requested", "tool.started"}:
                self.child_tool_counts[run_id] = self.child_tool_counts.get(run_id, 0) + 1
            if event_type == "tool.requested":
                mapped = "child_run.waiting_for_approval" if payload.get("requires_approval") else "child_run.progress"
            elif event_type in {"agent.progress", "tool.started", "tool.succeeded", "tool.completed", "tool.failed"}:
                mapped = "child_run.progress"
            else:
                mapped = {
                    "run.completed": "child_run.completed",
                    "run.failed": "child_run.failed",
                    "run.cancelled": "child_run.cancelled",
                }.get(event_type)
            if mapped is not None:
                progress = self._child_progress_payload(
                    run_id,
                    task_id,
                    event_type,
                    payload,
                )
                await self._publish_orchestration_event(
                    parent_id,
                    mapped,
                    progress,
                )

    def _child_progress_payload(
        self,
        run_id: UUID,
        task_id: str,
        event_type: str,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        if event_type == "agent.progress":
            stage = str(payload.get("stage") or "analysis")[:40]
            status = str(payload.get("status") or "running")[:40]
            title = str(payload.get("title") or "处理中")[:200]
            summary = str(payload.get("summary") or "")[:500]
            tool = payload.get("tool")
        elif event_type == "tool.requested":
            stage = "confirmation" if payload.get("requires_approval") else "tool"
            status = "waiting"
            title = "等待用户确认" if payload.get("requires_approval") else "等待工具执行"
            summary = "子 Agent 正在等待工作区工具返回"
            tool = payload.get("tool")
        elif event_type in {"tool.started"}:
            stage = "tool"
            status = "running"
            title = "正在调用工具"
            summary = "子 Agent 正在执行工具调用"
            tool = payload.get("tool")
        elif event_type in {"tool.completed", "tool.succeeded"}:
            stage = "tool"
            status = "succeeded"
            title = "工具调用完成"
            summary = "子 Agent 已收到工具结果"
            tool = payload.get("tool")
        elif event_type == "tool.failed":
            stage = "tool"
            status = "failed"
            title = "工具调用失败"
            summary = "子 Agent 的工具调用未完成"
            tool = payload.get("tool")
        else:
            stage = ""
            status = "running"
            title = "处理中"
            summary = ""
            tool = None
        result: dict[str, Any] = {
            "task_id": task_id,
            "child_run_id": str(run_id),
            "stage": stage,
            "status": status,
            "title": title,
            "summary": summary,
            "tool_count": self.child_tool_counts.get(run_id, 0),
        }
        if tool:
            result["tool"] = str(tool)[:120]
        duration_ms = payload.get("duration_ms")
        if isinstance(duration_ms, int):
            result["duration_ms"] = max(0, duration_ms)
        return result

    async def _publish_to_subscribers(self, run_id: UUID, event_type: str, payload: dict[str, Any]) -> None:
        for queue in self._event_queues.get(run_id, set()):
            await queue.put({"event": event_type, "data": payload})

    async def wait(self, run_id: UUID):
        runner = self.runners.get(run_id)
        if runner is not None:
            return await runner.wait(run_id)
        orchestrator = self.orchestrators.get(run_id)
        if orchestrator is not None:
            while orchestrator.status not in {"succeeded", "failed", "cancelled"}:
                await asyncio.sleep(0.01)
        return None

    async def confirm(self, run_id: UUID, accepted: bool) -> None:
        orchestrator = self.orchestrators.get(run_id)
        if orchestrator is None:
            raise RuntimeError("没有待确认的协作计划")
        asyncio.create_task(orchestrator.confirm(accepted))

    async def retry(self, run_id: UUID, task_id: str) -> None:
        orchestrator = self.orchestrators.get(run_id)
        if orchestrator is None:
            raise RuntimeError("没有可重试的协作任务")
        await orchestrator.retry(task_id)

    def subscribe(self, run_id: UUID) -> asyncio.Queue[dict[str, Any]]:
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self._event_queues.setdefault(run_id, set()).add(queue)
        return queue

    def unsubscribe(self, run_id: UUID, queue: asyncio.Queue[dict[str, Any]]) -> None:
        self._event_queues.get(run_id, set()).discard(queue)

    def get(self, run_id: UUID) -> AgentRunner | None:
        return self.runners.get(run_id)

    async def cancel(self, run_id: UUID) -> None:
        orchestrator = self.orchestrators.get(run_id)
        parent_event_emitted = False
        if orchestrator is not None:
            await orchestrator.cancel()
            for child_id in self.child_runs_by_parent.get(run_id, set()):
                child_runner = self.runners.get(child_id)
                if child_runner is not None:
                    await child_runner.cancel(child_id)
            await self._cancel_delegation_tasks(parent_run_id=run_id)
        runner = self.runners.get(run_id)
        if runner is not None:
            parent_event_emitted = await runner.cancel(run_id)
            parent_id = self.parent_by_child.get(run_id)
            task_id = self.task_by_child.get(run_id)
            if parent_id is not None and task_id is not None:
                if not parent_event_emitted:
                    await self._publish_orchestration_event(
                        parent_id,
                        "child_run.cancelled",
                        {"task_id": task_id, "child_run_id": str(run_id)},
                    )
                await self._cancel_delegation_tasks(child_run_id=run_id)
        if orchestrator is not None and not parent_event_emitted:
            await self._publish_orchestration_event(
                run_id,
                "run.cancelled",
                {"reason": "user_cancelled"},
            )
