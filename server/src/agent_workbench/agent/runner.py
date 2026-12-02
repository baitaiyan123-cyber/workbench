from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import UTC, datetime
from collections.abc import Mapping
from typing import Any, Awaitable, Callable, Protocol
from uuid import UUID, uuid4

from openai import APIConnectionError, APITimeoutError

from agent_workbench.agent.content_schema import parts_to_plain_text
from agent_workbench.agent.external_tools import ExternalTool
from agent_workbench.agent.graph import build_agent_graph, initial_messages
from agent_workbench.agent.mcp_results import McpResultStore
from agent_workbench.workspace_tools.protocol import ToolRequest, ToolResult


def model_failure_message(exc: Exception) -> str:
    if isinstance(exc, APITimeoutError):
        return "模型响应超时(不是上下文超限),本轮未完成,请重试"
    if isinstance(exc, APIConnectionError):
        return "模型连接中断(不是上下文超限),本轮未完成,请重试"
    return str(exc)


class ChatModel(Protocol):
    async def ainvoke(self, messages: list[dict[str, Any]]) -> Any: ...


class ToolRequestChannel(Protocol):
    async def request(self, request: ToolRequest) -> ToolResult: ...


class Repository(Protocol):
    async def record_event(self, run_id: UUID, event_type: str, payload: dict[str, Any]) -> None: ...


class PendingChannel:
    def __init__(self) -> None:
        self.current_request: ToolRequest | None = None
        self._future: asyncio.Future[ToolResult] | None = None
        self._early_result: ToolResult | None = None

    async def request(self, request: ToolRequest) -> ToolResult:
        self.current_request = request
        self._future = asyncio.get_running_loop().create_future()
        if self._early_result is not None:
            self._future.set_result(self._early_result)
            self._early_result = None
        return await self._future

    def resolve(self, result: ToolResult) -> None:
        if self._future is not None and not self._future.done():
            self._future.set_result(result)
        else:
            self._early_result = result


@dataclass
class RunTask:
    run_id: UUID
    user_id: UUID
    conversation_id: UUID
    workspace_id: UUID | None
    status: str = "pending"
    pending_tool: ToolRequest | None = None
    assistant_content: str = ""
    parts: list[dict[str, Any]] | None = None
    error_message: str | None = None
    context_usage: dict[str, Any] = field(default_factory=dict)
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    ready: asyncio.Event = field(default_factory=asyncio.Event, repr=False)


class AgentRunner:
    def __init__(
        self,
        model: ChatModel,
        repositories: Repository | None = None,
        channel: ToolRequestChannel | None = None,
        external_tools: Mapping[str, ExternalTool] | None = None,
        result_store: McpResultStore | None = None,
        max_external_tool_rounds: int = 40,
        max_workspace_tool_rounds: int = 32,
        permission_mode: str = "default",
        allowed_workspace_tools: set[str] | None = None,
        event_sink: Callable[[UUID, str, dict[str, Any]], Awaitable[None]] | None = None,
        finalize: bool = False,
    ) -> None:
        self.model = model
        self.repositories = repositories
        self.channel = channel or PendingChannel()
        self.external_tools = dict(external_tools or {})
        self.result_store = result_store
        self.max_external_tool_rounds = max_external_tool_rounds
        self.max_workspace_tool_rounds = max_workspace_tool_rounds
        self.permission_mode = permission_mode
        self.allowed_workspace_tools = allowed_workspace_tools
        self.event_sink = event_sink
        self.finalize = finalize
        self.tasks: dict[UUID, RunTask] = {}
        self._background: dict[UUID, asyncio.Task[None]] = {}
        self._event_queues: dict[UUID, set[asyncio.Queue[dict[str, Any]]]] = {}

    async def start(
        self,
        content: str,
        user_id: UUID | None = None,
        conversation_id: UUID | None = None,
        workspace_id: UUID | None = None,
        run_id: UUID | None = None,
        history: list[dict[str, Any]] | None = None,
        prepared_messages: list[dict[str, Any]] | None = None,
        context_usage: dict[str, Any] | None = None,
    ) -> RunTask:
        task = await self.launch(
            content,
            user_id=user_id,
            conversation_id=conversation_id,
            workspace_id=workspace_id,
            run_id=run_id,
            history=history,
            prepared_messages=prepared_messages,
            context_usage=context_usage,
        )
        await task.ready.wait()
        return task

    async def launch(
        self,
        content: str,
        user_id: UUID | None = None,
        conversation_id: UUID | None = None,
        workspace_id: UUID | None = None,
        run_id: UUID | None = None,
        history: list[dict[str, Any]] | None = None,
        prepared_messages: list[dict[str, Any]] | None = None,
        context_usage: dict[str, Any] | None = None,
    ) -> RunTask:
        task = RunTask(
            run_id=run_id or uuid4(),
            user_id=user_id or uuid4(),
            conversation_id=conversation_id or uuid4(),
            workspace_id=workspace_id,
            status="running",
            context_usage=context_usage or {},
        )
        self.tasks[task.run_id] = task
        self._background[task.run_id] = asyncio.create_task(
            self._run(task, content, history or [], prepared_messages)
        )
        return task

    async def _run(
        self,
        task: RunTask,
        content: str,
        history: list[dict[str, Any]],
        prepared_messages: list[dict[str, Any]] | None,
    ) -> None:
        try:
            graph = build_agent_graph(
                self.model,
                self.channel,
                lambda event_type, payload: self._event(task, event_type, payload),
                external_tools=self.external_tools,
                result_store=self.result_store,
                max_external_tool_rounds=self.max_external_tool_rounds,
                max_workspace_tool_rounds=self.max_workspace_tool_rounds,
                permission_mode=self.permission_mode,
                allowed_workspace_tools=self.allowed_workspace_tools,
                finalize=self.finalize,
            )
            final_state = await graph.ainvoke(
                {
                    "messages": prepared_messages or initial_messages(content, history),
                    "run_id": task.run_id,
                    "workspace_id": task.workspace_id,
                    "context_usage": task.context_usage,
                }
            )
            await self._finalize(task, final_state)
        except asyncio.CancelledError:
            task.status = "cancelled"
            task.ready.set()
            raise
        except Exception as exc:
            error_message = model_failure_message(exc)
            task.status = "failed"
            task.error_message = error_message
            task.ready.set()
            await self._event(task, "run.failed", {"error": error_message})

    async def _finalize(self, task: RunTask, final_state: Any) -> None:
        if not isinstance(final_state, Mapping):
            return
        status = final_state.get("status")
        if status == "failed":
            error_message = str(final_state.get("error_message") or "运行失败")
            task.status = "failed"
            task.error_message = error_message
            task.ready.set()
            await self._event(task, "run.failed", {"error": error_message})
        elif status == "cancelled":
            task.status = "cancelled"
            task.ready.set()
            await self._event(task, "run.cancelled", {})

    async def accept_tool_result(self, run_id: UUID, result: dict[str, Any] | ToolResult) -> RunTask:
        task = self.tasks[run_id]
        parsed = result if isinstance(result, ToolResult) else ToolResult.model_validate(result)
        task.ready = asyncio.Event()
        if isinstance(self.channel, PendingChannel):
            self.channel.resolve(parsed)
        return task

    async def wait(self, run_id: UUID) -> RunTask:
        background = self._background.get(run_id)
        if background is not None:
            await background
        return self.tasks[run_id]

    async def cancel(self, run_id: UUID) -> bool:
        background = self._background.get(run_id)
        if background is None or background.done():
            return False
        background.cancel()
        task = self.tasks.get(run_id)
        if task is not None and task.status not in {"succeeded", "failed", "cancelled", "interrupted"}:
            task.status = "cancelled"
            await self._event(task, "run.cancelled", {})
            return True
        return False

    async def _event(self, task: RunTask, event_type: str, payload: dict[str, Any]) -> None:
        mark_ready = False
        if event_type == "tool.requested":
            task.pending_tool = ToolRequest.model_validate(payload)
            task.status = "waiting_for_approval" if task.pending_tool.requires_approval else "waiting_for_tool"
            mark_ready = True
        elif event_type == "tool.completed":
            task.pending_tool = None
            task.status = "running"
        elif event_type == "tool.failed":
            if payload.get("source") not in {"mcp", "builtin-web-search", "mcp-result-reader"}:
                task.pending_tool = None
                task.status = "running" if payload.get("status") == "rejected" else "failed"
                task.error_message = payload.get("error_message")
                mark_ready = True
        elif event_type == "run.completed":
            parts_payload = payload.get("parts")
            if isinstance(parts_payload, list) and parts_payload:
                task.parts = parts_payload
                task.assistant_content = parts_to_plain_text(parts_payload)
            else:
                task.assistant_content = str(payload.get("content", ""))
            task.status = "succeeded"
            mark_ready = True
        if self.repositories is not None:
            await self.repositories.record_event(task.run_id, event_type, payload)
        if self.event_sink is not None:
            await self.event_sink(task.run_id, event_type, payload)
        for queue in self._event_queues.get(task.run_id, set()):
            await queue.put({"event": event_type, "data": payload})
        if mark_ready:
            task.ready.set()

    def subscribe(self, run_id: UUID) -> asyncio.Queue[dict[str, Any]]:
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self._event_queues.setdefault(run_id, set()).add(queue)
        return queue

    def unsubscribe(self, run_id: UUID, queue: asyncio.Queue[dict[str, Any]]) -> None:
        self._event_queues.get(run_id, set()).discard(queue)
