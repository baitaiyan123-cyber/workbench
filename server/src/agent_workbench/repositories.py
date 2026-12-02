from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from agent_workbench.agent.content_schema import parts_to_plain_text
from agent_workbench.auth import hash_password
from agent_workbench.models import (
    AgentEvent,
    AgentReport,
    AgentProfile,
    AgentRun,
    Conversation,
    ConversationSummary,
    DelegationTask,
    Message,
    ToolCall,
    User,
    Workspace,
)


def title_from_first_message(content: str) -> str:
    normalized = re.sub(r"\s+", " ", content).strip()
    return normalized[:40] or "新会话"


async def get_user_by_email(db: AsyncSession, email: str) -> User | None:
    return (await db.execute(select(User).where(User.email == email.lower()))).scalar_one_or_none()


async def create_user(db: AsyncSession, email: str, password: str) -> User:
    user = User(email=email.lower(), password_hash=hash_password(password))
    db.add(user)
    await db.flush()
    return user


async def get_workspace_for_user(db: AsyncSession, user_id: UUID, workspace_id: UUID) -> Workspace | None:
    return (
        await db.execute(
            select(Workspace).where(Workspace.id == workspace_id, Workspace.user_id == user_id)
        )
    ).scalar_one_or_none()


async def list_workspaces(db: AsyncSession, user_id: UUID) -> list[Workspace]:
    result = await db.execute(
        select(Workspace).where(Workspace.user_id == user_id).order_by(Workspace.last_used_at.desc())
    )
    return list(result.scalars())


async def upsert_workspace(
    db: AsyncSession,
    user_id: UUID,
    workspace_id: UUID | None,
    display_name: str,
    local_root_alias: str,
    root_fingerprint: str,
) -> Workspace:
    workspace = None
    if workspace_id is not None:
        workspace = await get_workspace_for_user(db, user_id, workspace_id)
    if workspace is None:
        workspace = Workspace(
            id=workspace_id or uuid4(),
            user_id=user_id,
            display_name=display_name,
            local_root_alias=local_root_alias,
            root_fingerprint=root_fingerprint,
        )
        db.add(workspace)
    else:
        workspace.display_name = display_name
        workspace.local_root_alias = local_root_alias
        workspace.root_fingerprint = root_fingerprint
        workspace.last_used_at = datetime.now(UTC)
    await db.flush()
    return workspace


async def get_conversation_for_user(
    db: AsyncSession, user_id: UUID, conversation_id: UUID
) -> Conversation | None:
    return (
        await db.execute(
            select(Conversation).where(
                Conversation.id == conversation_id,
                Conversation.user_id == user_id,
            )
        )
    ).scalar_one_or_none()


async def list_conversations(db: AsyncSession, user_id: UUID) -> list[Conversation]:
    result = await db.execute(
        select(Conversation)
        .where(Conversation.user_id == user_id)
        .order_by(Conversation.updated_at.desc())
    )
    return list(result.scalars())


async def create_conversation(
    db: AsyncSession, user_id: UUID, workspace_id: UUID | None, title: str | None
) -> Conversation:
    conversation = Conversation(
        user_id=user_id,
        workspace_id=workspace_id,
        title=title or "新会话",
    )
    db.add(conversation)
    await db.flush()
    return conversation


async def rename_conversation(
    db: AsyncSession, conversation: Conversation, title: str
) -> Conversation:
    conversation.title = title.strip()
    await db.flush()
    return conversation


async def delete_conversation(db: AsyncSession, conversation: Conversation) -> None:
    await db.delete(conversation)
    await db.flush()


async def list_messages(db: AsyncSession, conversation_id: UUID) -> list[Message]:
    result = await db.execute(
        select(Message)
        .where(Message.conversation_id == conversation_id)
        .order_by(Message.created_at.asc())
    )
    return list(result.scalars())


async def get_conversation_summary(
    db: AsyncSession, user_id: UUID, conversation_id: UUID
) -> ConversationSummary | None:
    return (
        await db.execute(
            select(ConversationSummary).where(
                ConversationSummary.user_id == user_id,
                ConversationSummary.conversation_id == conversation_id,
            )
        )
    ).scalar_one_or_none()


async def upsert_conversation_summary(
    db: AsyncSession,
    *,
    user_id: UUID,
    conversation_id: UUID,
    content: str,
    covered_until_message_id: UUID | None,
) -> ConversationSummary:
    summary = await get_conversation_summary(db, user_id, conversation_id)
    if summary is None:
        summary = ConversationSummary(
            user_id=user_id,
            conversation_id=conversation_id,
            content=content,
            covered_until_message_id=covered_until_message_id,
        )
        db.add(summary)
    else:
        summary.content = content
        summary.version += 1
        summary.covered_until_message_id = covered_until_message_id
    await db.flush()
    return summary


async def record_conversation_usage(
    db: AsyncSession,
    conversation: Conversation,
    *,
    input_tokens: int,
    output_tokens: int,
    context_window_tokens: int,
    compressed: bool = False,
    additional_input_tokens: int = 0,
    additional_output_tokens: int = 0,
) -> Conversation:
    conversation.input_tokens_total += max(0, input_tokens) + max(0, additional_input_tokens)
    conversation.output_tokens_total += max(0, output_tokens) + max(0, additional_output_tokens)
    conversation.last_input_tokens = max(0, input_tokens)
    conversation.last_output_tokens = max(0, output_tokens)
    conversation.context_window_tokens = max(0, context_window_tokens)
    conversation.context_usage_ratio = (
        min(1.0, input_tokens / context_window_tokens)
        if context_window_tokens > 0
        else 0
    )
    if compressed:
        conversation.compression_count += 1
    await db.flush()
    return conversation


async def create_message(
    db: AsyncSession,
    *,
    user_id: UUID,
    conversation_id: UUID,
    role: str,
    parts: list[dict[str, Any]],
    run_id: UUID | None = None,
    status: str = "completed",
) -> Message:
    if role == "user":
        conversation = await get_conversation_for_user(db, user_id, conversation_id)
        if conversation is not None and conversation.title in (None, "新会话"):
            conversation.title = title_from_first_message(parts_to_plain_text(parts))
    message = Message(
        user_id=user_id,
        conversation_id=conversation_id,
        run_id=run_id,
        role=role,
        parts=parts,
        status=status,
    )
    db.add(message)
    await db.flush()
    return message


async def create_run(
    db: AsyncSession,
    *,
    run_id: UUID,
    user_id: UUID,
    conversation_id: UUID,
    model_name: str | None,
    parent_run_id: UUID | None = None,
    agent_profile_id: str | None = None,
    role: str = "parent",
    depth: int = 0,
    prompt: str | None = None,
) -> AgentRun:
    run = AgentRun(
        id=run_id,
        user_id=user_id,
        conversation_id=conversation_id,
        model_name=model_name,
        parent_run_id=parent_run_id,
        agent_profile_id=agent_profile_id,
        role=role,
        depth=depth,
        prompt=prompt,
        status="running",
    )
    db.add(run)
    await db.flush()
    return run


async def get_run_for_user(db: AsyncSession, user_id: UUID, run_id: UUID) -> AgentRun | None:
    return (
        await db.execute(
            select(AgentRun).where(AgentRun.id == run_id, AgentRun.user_id == user_id)
        )
    ).scalar_one_or_none()


TERMINAL_RUN_STATUSES = {"succeeded", "failed", "cancelled", "interrupted"}


def finalize_run(
    run: AgentRun,
    status: str,
    *,
    error_message: str | None = None,
) -> None:
    run.status = status
    run.error_message = error_message
    if status in TERMINAL_RUN_STATUSES:
        run.finished_at = datetime.now(UTC)


async def update_run(
    db: AsyncSession,
    run: AgentRun,
    *,
    status: str,
    error_message: str | None = None,
) -> AgentRun:
    finalize_run(run, status, error_message=error_message)
    await db.flush()
    return run


async def create_tool_call(
    db: AsyncSession,
    *,
    request_id: str,
    run_id: UUID,
    user_id: UUID,
    workspace_id: UUID,
    tool_name: str,
    relative_path: str,
    arguments: dict,
    status: str,
) -> ToolCall:
    tool_call = ToolCall(
        request_id=request_id,
        run_id=run_id,
        user_id=user_id,
        workspace_id=workspace_id,
        tool_name=tool_name,
        relative_path=relative_path,
        arguments_json=arguments,
        status=status,
    )
    db.add(tool_call)
    await db.flush()
    return tool_call


async def get_tool_call_by_request_id(db: AsyncSession, request_id: str) -> ToolCall | None:
    return (
        await db.execute(select(ToolCall).where(ToolCall.request_id == request_id))
    ).scalar_one_or_none()


async def finish_tool_call(
    db: AsyncSession,
    tool_call: ToolCall,
    *,
    status: str,
    result: dict,
    error_message: str | None = None,
) -> ToolCall:
    tool_call.status = status
    tool_call.result_json = result
    tool_call.error_message = error_message
    tool_call.completed_at = datetime.now(UTC)
    await db.flush()
    return tool_call


async def record_event(
    db: AsyncSession,
    run_id: UUID,
    event_type: str,
    payload: dict,
    *,
    parent_run_id: UUID | None = None,
    child_run_id: UUID | None = None,
) -> AgentEvent:
    sequence_result = await db.execute(
        select(AgentEvent.sequence)
        .where(AgentEvent.run_id == run_id)
        .order_by(AgentEvent.sequence.desc())
        .limit(1)
    )
    last_sequence = sequence_result.scalar_one_or_none()
    event = AgentEvent(
        run_id=run_id,
        parent_run_id=parent_run_id,
        child_run_id=child_run_id,
        sequence=(last_sequence or 0) + 1,
        event_type=event_type,
        payload_json=payload,
    )
    db.add(event)
    await db.flush()
    return event


async def create_delegation_task(
    db: AsyncSession,
    *,
    parent_run_id: UUID,
    title: str,
    instruction: str,
    role: str,
    priority: int = 0,
    depends_on: list[str] | None = None,
) -> DelegationTask:
    task = DelegationTask(
        parent_run_id=parent_run_id,
        title=title,
        instruction=instruction,
        role=role,
        priority=priority,
        depends_on=depends_on or [],
        status="waiting_for_dependencies" if depends_on else "pending",
    )
    db.add(task)
    await db.flush()
    return task


async def create_agent_report(
    db: AsyncSession,
    *,
    child_run_id: UUID,
    summary: str,
    findings: list[dict],
    recommendations: list[str],
    artifacts: list[dict],
    confidence: float,
    needs_follow_up: bool,
) -> AgentReport:
    report = AgentReport(
        child_run_id=child_run_id,
        summary=summary,
        findings=findings,
        recommendations=recommendations,
        artifacts=artifacts,
        confidence=confidence,
        needs_follow_up=needs_follow_up,
    )
    db.add(report)
    await db.flush()
    return report


async def list_collaboration_runs(
    db: AsyncSession, parent_run_id: UUID
) -> list[AgentRun]:
    result = await db.execute(
        select(AgentRun)
        .where((AgentRun.id == parent_run_id) | (AgentRun.parent_run_id == parent_run_id))
        .order_by(AgentRun.created_at.asc())
    )
    return list(result.scalars())


async def list_delegation_tasks(
    db: AsyncSession, parent_run_id: UUID
) -> list[DelegationTask]:
    result = await db.execute(
        select(DelegationTask)
        .where(DelegationTask.parent_run_id == parent_run_id)
        .order_by(DelegationTask.priority.asc(), DelegationTask.created_at.asc())
    )
    return list(result.scalars())


async def list_agent_reports(
    db: AsyncSession, child_run_ids: list[UUID]
) -> list[AgentReport]:
    if not child_run_ids:
        return []
    result = await db.execute(
        select(AgentReport)
        .where(AgentReport.child_run_id.in_(child_run_ids))
        .order_by(AgentReport.created_at.asc())
    )
    return list(result.scalars())


async def list_events(
    db: AsyncSession, run_id: UUID, after: int = 0
) -> list[AgentEvent]:
    result = await db.execute(
        select(AgentEvent)
        .where(AgentEvent.run_id == run_id, AgentEvent.sequence > after)
        .order_by(AgentEvent.sequence.asc())
    )
    return list(result.scalars())


def assemble_run_timeline(run: AgentRun, events: list[AgentEvent]) -> dict[str, Any]:
    started_at = getattr(run, "created_at", None)
    finished_at = getattr(run, "finished_at", None)
    duration_ms: int | None = None
    if isinstance(started_at, datetime) and isinstance(finished_at, datetime):
        duration_ms = max(0, int((finished_at - started_at).total_seconds() * 1000))
    progress: list[dict[str, Any]] = []
    reasoning: dict[str, str] = {}
    completed_content: str | None = None
    completed_parts: list[dict[str, Any]] | None = None
    partial_parts: list[str] = []
    for event in events:
        payload = event.payload_json or {}
        if event.event_type == "agent.progress":
            item: dict[str, Any] = {
                key: str(payload.get(key) or "")
                for key in ("stage", "status", "title", "summary")
            }
            for key in (
                "tool", "request_id", "step_id", "result_id", "command",
                "source", "connector_id", "connector_name", "transport", "error_code",
            ):
                value = payload.get(key)
                if value:
                    item[key] = str(value)
            result_chars = payload.get("result_chars")
            if isinstance(result_chars, int):
                item["result_chars"] = result_chars
            duration_ms_value = payload.get("duration_ms")
            if isinstance(duration_ms_value, int):
                item["duration_ms"] = duration_ms_value
            if isinstance(payload.get("retryable"), bool):
                item["retryable"] = payload["retryable"]
            exit_code = payload.get("exit_code")
            if isinstance(exit_code, int):
                item["exit_code"] = exit_code
            output = payload.get("output")
            if isinstance(output, str) and output:
                item["output"] = output
            progress.append(item)
        elif event.event_type == "assistant.reasoning.delta":
            step_id = str(payload.get("step_id") or "")
            chunk = payload.get("content")
            if step_id and isinstance(chunk, str) and chunk:
                reasoning[step_id] = reasoning.get(step_id, "") + chunk
        elif event.event_type == "run.completed":
            parts_payload = payload.get("parts")
            if isinstance(parts_payload, list):
                completed_parts = parts_payload
            completed_content = str(payload.get("content") or "")
        elif event.event_type == "assistant.delta":
            chunk = payload.get("content")
            if isinstance(chunk, str):
                partial_parts.append(chunk)
    if completed_parts is not None:
        timeline_parts = completed_parts
    else:
        text = completed_content if completed_content is not None else "".join(partial_parts)
        timeline_parts = [{"type": "markdown", "content": text}] if text else []
    return {
        "run_id": str(run.id),
        "parent_run_id": str(getattr(run, "parent_run_id", None)) if getattr(run, "parent_run_id", None) else None,
        "role": getattr(run, "role", "parent"),
        "depth": getattr(run, "depth", 0),
        "status": run.status,
        "parts": timeline_parts,
        "progress": progress,
        "reasoning": reasoning,
        "duration_ms": duration_ms,
    }


def collaboration_progress_items(progress: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], int]:
    safe_items: list[dict[str, Any]] = []
    tool_count = 0
    for item in progress:
        safe_item = {
            "stage": str(item.get("stage") or "")[:40],
            "status": str(item.get("status") or "")[:40],
            "title": str(item.get("title") or "")[:200],
            "summary": str(item.get("summary") or "")[:500],
        }
        if item.get("tool"):
            safe_item["tool"] = str(item["tool"])[:120]
        if isinstance(item.get("duration_ms"), int):
            safe_item["duration_ms"] = max(0, item["duration_ms"])
        safe_items.append(safe_item)
        if safe_item["stage"] in {"tool", "command", "mcp", "web_search"}:
            tool_count += 1
    recent = safe_items[-3:]
    return recent, tool_count


async def list_conversation_timeline(
    db: AsyncSession, conversation_id: UUID
) -> list[dict[str, Any]]:
    result = await db.execute(
        select(AgentRun)
        .where(AgentRun.conversation_id == conversation_id)
        .order_by(AgentRun.created_at.asc())
    )
    runs = list(result.scalars())
    timelines = [assemble_run_timeline(run, await list_events(db, run.id)) for run in runs]
    timelines_by_id = {timeline["run_id"]: timeline for timeline in timelines}
    parent_ids = {run.id for run in runs if run.parent_run_id is None}
    for timeline in timelines:
        if timeline["run_id"] not in {str(parent_id) for parent_id in parent_ids}:
            continue
        parent_id = UUID(timeline["run_id"])
        tasks = await list_delegation_tasks(db, parent_id)
        child_ids = [run.id for run in runs if run.parent_run_id == parent_id]
        reports = await list_agent_reports(db, child_ids)
        child_timeline_by_id = {
            str(child_id): timelines_by_id[str(child_id)]
            for child_id in child_ids
            if str(child_id) in timelines_by_id
        }
        task_payloads = []
        for task in tasks:
            child_timeline = child_timeline_by_id.get(str(task.child_run_id)) if task.child_run_id else None
            recent_progress, tool_count = collaboration_progress_items(
                child_timeline["progress"] if child_timeline else []
            )
            task_payload = {
                "id": str(task.id),
                "parent_run_id": str(task.parent_run_id),
                "child_run_id": str(task.child_run_id) if task.child_run_id else None,
                "title": task.title,
                "instruction": task.instruction,
                "role": task.role,
                "status": task.status,
                "priority": task.priority,
                "depends_on": task.depends_on,
                "error_message": task.error_message,
                "created_at": task.created_at,
                "started_at": task.started_at,
                "completed_at": task.completed_at,
                "recent_progress": recent_progress,
                "tool_count": tool_count,
            }
            if recent_progress:
                task_payload["latest_progress"] = recent_progress[-1]
            task_payloads.append(task_payload)
        timeline["collaboration"] = {
            "parent_run_id": str(parent_id),
            "status": next((run.status for run in runs if run.id == parent_id), "running"),
            "tasks": task_payloads,
            "reports": [
                {
                    "child_run_id": str(report.child_run_id),
                    "summary": report.summary,
                    "findings": report.findings,
                    "recommendations": report.recommendations,
                    "artifacts": report.artifacts,
                    "confidence": report.confidence,
                    "needs_follow_up": report.needs_follow_up,
                    "created_at": report.created_at,
                }
                for report in reports
            ],
        }
    return timelines

