from __future__ import annotations

import base64
import json
import logging
import time
from collections.abc import Mapping
from typing import Any, Awaitable, Callable, TypedDict
from uuid import UUID, uuid4

from langgraph.graph import END, START, StateGraph
from pydantic import ValidationError

from agent_workbench.agent.content_schema import MarkdownPart, MessageEnvelope, text_envelope
from agent_workbench.agent.external_tools import ExternalTool
from agent_workbench.agent.finalizer import build_final_envelope
from agent_workbench.agent.mcp_results import McpResultReference, McpResultStore
from agent_workbench.agent.prompts import SYSTEM_PROMPT
from agent_workbench.agent.tool_errors import ToolFailure, classify_tool_error, fingerprint, redact_text
from agent_workbench.workspace_tools.protocol import (
    EXEC_TOOLS,
    WRITE_TOOLS,
    ToolRequest,
    ToolResult,
    normalize_tool_name,
)
from agent_workbench.workspace_tools.security import (
    validate_command,
    validate_relative_path,
    validate_timeout,
)


logger = logging.getLogger(__name__)


class AgentState(TypedDict, total=False):
    messages: list[dict[str, Any]]
    run_id: UUID
    workspace_id: UUID | None
    pending_tool: ToolRequest | None
    pending_external_tool: dict[str, Any] | None
    assistant_content: str
    status: str
    error_message: str | None
    context_usage: dict[str, Any]
    external_tool_rounds: int
    workspace_tool_rounds: int
    failed_fingerprints: dict[str, int]
    tool_failures: dict[str, int]
    citations: list[dict[str, Any]]
    artifacts: list[dict[str, Any]]


EventCallback = Callable[[str, dict[str, Any]], Awaitable[None]]

RESULT_NOT_RECEIVED_CODES = frozenset({"CLIENT_DISCONNECTED", "TOOL_TIMEOUT"})
EXTERNAL_TOOL_PREVIEW_CHAR_LIMIT = 12_000


async def emit_message_parts(record_event: EventCallback, envelope: MessageEnvelope) -> None:
    for index, part in enumerate(envelope.parts):
        payload = part.model_dump(mode="json")
        await record_event("assistant.part.started", {"index": index, "type": payload["type"]})
        await record_event("assistant.part.completed", {"index": index, "part": payload})


def _chunked_text_envelope(content: str) -> MessageEnvelope:
    limit = 100_000
    if len(content) <= limit:
        return text_envelope(content)
    return MessageEnvelope(
        version=1,
        parts=[
            MarkdownPart(type="markdown", content=content[start : start + limit])
            for start in range(0, len(content), limit)
        ],
    )


def _collect_citations(raw_result: Any, start_index: int) -> list[dict[str, Any]]:
    payload: Any = raw_result
    if isinstance(payload, str):
        try:
            payload = json.loads(payload)
        except (ValueError, TypeError):
            return []
    if not isinstance(payload, Mapping):
        return []
    results = payload.get("results")
    if not isinstance(results, list):
        return []
    collected: list[dict[str, Any]] = []
    for item in results:
        if not isinstance(item, Mapping):
            continue
        title = str(item.get("title") or "").strip()
        url = str(item.get("url") or "").strip()
        if not title or not url:
            continue
        if not url.startswith(("http://", "https://")):
            continue
        entry: dict[str, Any] = {
            "citationId": f"cite_{start_index + len(collected) + 1}",
            "title": title[:500],
            "url": url[:2_048],
        }
        snippet = item.get("snippet") or item.get("description")
        if isinstance(snippet, str) and snippet:
            entry["snippet"] = snippet[:2_000]
        collected.append(entry)
    return collected


def build_agent_graph(
    model: Any,
    channel: Any,
    record_event: EventCallback,
    external_tools: Mapping[str, ExternalTool] | None = None,
    result_store: McpResultStore | None = None,
    max_external_tool_rounds: int = 40,
    max_workspace_tool_rounds: int = 32,
    permission_mode: str = "default",
    allowed_workspace_tools: set[str] | None = None,
    finalize: bool = False,
):
    external_tools = dict(external_tools or {})

    async def progress(stage: str, status: str, title: str, summary: str, **extra: Any) -> None:
        await record_event(
            "agent.progress",
            {
                "stage": stage,
                "status": status,
                "title": title,
                "summary": summary,
                **extra,
            },
        )

    async def emit_completed(text: str) -> None:
        if finalize:
            envelope = text_envelope(text)
            await emit_message_parts(record_event, envelope)
            await record_event(
                "run.completed",
                {"parts": [part.model_dump(mode="json") for part in envelope.parts]},
            )
        else:
            await record_event("run.completed", {"content": text})

    async def call_model(state: AgentState) -> dict[str, Any]:
        step_id = str(uuid4())
        await progress(
            "analysis",
            "running",
            "正在等待模型响应",
            "模型正在分析任务并决定是否需要调用工具",
            step_id=step_id,
        )
        response, reasoning = await _invoke_model(
            model, state["messages"], record_event, step_id
        )
        tool_call = _get_tool_call(response)
        if tool_call is None:
            analysis_title, analysis_summary = _analysis_summary(None)
            await progress("analysis", "succeeded", analysis_title, analysis_summary, step_id=step_id)
            content = _content(response)
            await progress(
                "finalization",
                "succeeded",
                "正在整理结果",
                "Agent 正在生成最终回复",
                step_id=step_id,
            )
            usage = dict(state.get("context_usage", {}))
            usage.update({"output_tokens": _response_output_tokens(response, content)})
            await record_event("run.usage", usage)
            if finalize:
                try:
                    envelope = build_final_envelope(
                        content,
                        citations=list(state.get("citations", [])),
                        artifacts=list(state.get("artifacts", [])),
                    )
                except ValidationError:
                    # never lose a fully streamed answer to schema limits
                    envelope = _chunked_text_envelope(content)
                await emit_message_parts(record_event, envelope)
                await record_event(
                    "run.completed",
                    {"parts": [part.model_dump(mode="json") for part in envelope.parts]},
                )
                return {
                    "assistant_content": content,
                    "status": "succeeded",
                    "pending_tool": None,
                    "pending_external_tool": None,
                }
            await emit_completed(content)
            return {
                "assistant_content": content,
                "status": "succeeded",
                "pending_tool": None,
                "pending_external_tool": None,
            }

        arguments = tool_call.get("args", {})
        raw_tool_name = str(tool_call["name"])
        if raw_tool_name in external_tools:
            spec = external_tools[raw_tool_name]
            tool_call_id = str(tool_call.get("id") or uuid4())
            progress_fields = _external_progress_fields(spec, tool_call_id, step_id)
            rounds = int(state.get("external_tool_rounds", 0))
            failed = dict(state.get("failed_fingerprints", {}))
            failures = dict(state.get("tool_failures", {}))
            key = spec.tool_name or spec.registered_name
            call_fingerprint = fingerprint(key, arguments)
            block_content: str | None = None
            if rounds >= max_external_tool_rounds:
                summary_prompt = (
                    f"工具调用预算已达到 {max_external_tool_rounds} 次。现在禁止继续调用任何工具。"
                    "请仅基于已经获得的工具结果，直接输出当前能完成的最终回答或部分报告；"
                    "明确标注缺失信息、数据口径和未完成项，不要输出工具调用格式。"
                )
                await progress(
                    "finalization",
                    "running",
                    "工具调用已达上限，正在生成总结",
                    "已关闭工具调用，Agent 正在基于已有结果整理最终回答",
                    step_id=step_id,
                )
                summary_response, _ = await _invoke_model(
                    _text_only_model(model),
                    state["messages"] + [{"role": "user", "content": summary_prompt}],
                    record_event,
                    step_id,
                )
                summary_content = _content(summary_response).strip()
                if _get_tool_call(summary_response) is not None or not summary_content:
                    summary_content = (
                        f"已达到单次运行最大外部工具调用轮数（{max_external_tool_rounds}）。"
                        "已停止继续调用，并基于当前已获得的信息结束本次运行。"
                    )
                await progress(
                    "finalization",
                    "succeeded",
                    "最终总结已生成",
                    "已基于当前已获得的信息整理回答",
                    step_id=step_id,
                )
                usage = dict(state.get("context_usage", {}))
                usage.update({"output_tokens": _response_output_tokens(summary_response, summary_content)})
                await record_event("run.usage", usage)
                await emit_completed(summary_content)
                return {
                    "assistant_content": summary_content,
                    "status": "succeeded",
                    "pending_tool": None,
                    "pending_external_tool": None,
                }
            elif failed.get(call_fingerprint, 0) >= 1 or failures.get(key, 0) >= 3:
                block_content = "相同的工具调用已失败，系统已停止重复调用。"
            if block_content is not None:
                stage, _ = _external_progress_copy(spec, "failed")
                await progress(
                    stage, "blocked", "已停止重复调用", block_content, **progress_fields
                )
                logger.warning(
                    "external tool blocked run_id=%s source=%s tool=%s rounds=%s",
                    state.get("run_id"), spec.source, key, rounds,
                )
                await emit_completed(block_content)
                return {
                    "assistant_content": block_content,
                    "status": "succeeded",
                    "pending_tool": None,
                    "pending_external_tool": None,
                }

            analysis_title, analysis_summary = _external_analysis_copy(spec)
            await progress(
                "analysis",
                "succeeded",
                analysis_title,
                analysis_summary,
                step_id=step_id,
                tool=progress_fields["tool"],
                request_id=tool_call_id,
            )
            stage, title = _external_progress_copy(spec, "running")
            await progress(
                stage,
                "running",
                title,
                _external_running_summary(spec, arguments),
                **progress_fields,
            )
            await record_event("tool.started", _external_event_payload(spec, tool_call_id, step_id))
            assistant_message = {
                "role": "assistant",
                "content": _content(response),
                "reasoning_content": reasoning,
                "tool_calls": [
                    {
                        "id": tool_call_id,
                        "type": "function",
                        "function": {
                            "name": raw_tool_name,
                            "arguments": json.dumps(arguments, ensure_ascii=False),
                        },
                    }
                ],
            }
            return {
                "messages": state["messages"] + [assistant_message],
                "pending_external_tool": {
                    "name": raw_tool_name,
                    "arguments": arguments,
                    "tool_call_id": tool_call_id,
                    "step_id": step_id,
                },
                "status": "waiting_for_tool",
                "external_tool_rounds": rounds + 1,
            }
        tool_name = normalize_tool_name(raw_tool_name)
        if allowed_workspace_tools is not None and tool_name not in allowed_workspace_tools:
            message = f"当前 Agent 只读，不能调用 {tool_name}。"
            await progress("tool", "blocked", "已阻止未授权工具", message, tool=tool_name)
            await emit_completed(message)
            return {
                "assistant_content": message,
                "status": "succeeded",
                "pending_tool": None,
                "pending_external_tool": None,
            }
        analysis_title, analysis_summary = _analysis_summary(tool_name)
        await progress("analysis", "succeeded", analysis_title, analysis_summary, step_id=step_id)
        if state.get("workspace_id") is None:
            content = "当前操作需要本地工作区，但当前会话没有选择本地文件夹。请先选择工作区后再执行本地文件操作。"
            await progress(
                "finalization",
                "succeeded",
                "正在整理结果",
                "Agent 正在生成最终回复",
                step_id=step_id,
            )
            usage = dict(state.get("context_usage", {}))
            usage.update({"output_tokens": _response_output_tokens(response, content)})
            await record_event("run.usage", usage)
            await emit_completed(content)
            return {
                "assistant_content": content,
                "status": "succeeded",
                "pending_tool": None,
                "pending_external_tool": None,
            }
        workspace_rounds = int(state.get("workspace_tool_rounds", 0))
        if workspace_rounds >= max_workspace_tool_rounds:
            content = (
                f"已达到工作区工具调用轮数上限（{max_workspace_tool_rounds}）。"
                "为避免重复调用，本次运行已停止。"
            )
            await progress(
                "tool", "blocked", "已停止重复调用", content, step_id=step_id
            )
            await emit_completed(content)
            return {
                "assistant_content": content,
                "status": "succeeded",
                "pending_tool": None,
                "pending_external_tool": None,
            }
        command = None
        cwd = None
        timeout_ms = None
        if tool_name in EXEC_TOOLS:
            command = validate_command(str(arguments.get("command", "")))
            cwd = validate_relative_path(str(arguments.get("cwd", ".")))
            timeout_ms = validate_timeout(arguments.get("timeout_ms"))
            arguments = {**arguments, "command": command, "cwd": cwd, "timeout_ms": timeout_ms}
        request = ToolRequest(
            request_id=str(uuid4()),
            run_id=state["run_id"],
            workspace_id=state["workspace_id"],
            tool=tool_name,
            path=cwd if tool_name in EXEC_TOOLS else validate_relative_path(str(arguments.get("path", "."))),
            arguments=arguments,
            expected_hash=arguments.get("expected_hash"),
            patch=arguments.get("patch"),
            command=command,
            cwd=cwd,
            timeout_ms=timeout_ms,
            requires_approval=tool_name in WRITE_TOOLS and permission_mode != "full",
        )
        if tool_name in EXEC_TOOLS:
            await progress(
                "command",
                "running",
                "正在执行命令",
                _command_summary(command or ""),
                tool=request.tool,
                request_id=request.request_id,
                command=command,
                cwd=cwd,
                timeout_ms=timeout_ms,
                step_id=step_id,
            )
        else:
            await progress(
                "tool",
                "running",
                "正在执行工作区操作",
                _tool_summary(request.tool, request.path),
                tool=request.tool,
                request_id=request.request_id,
                step_id=step_id,
            )
        assistant_message = {
            "role": "assistant",
            "content": _content(response),
            "reasoning_content": reasoning,
            "tool_calls": [
                {
                    "id": request.request_id,
                    "type": "function",
                    "function": {
                        "name": tool_name,
                        "arguments": json.dumps(request.arguments, ensure_ascii=False),
                    },
                }
            ],
        }
        await record_event("tool.requested", request.model_dump(mode="json"))
        if request.requires_approval:
            await progress(
                "confirmation",
                "waiting",
                "等待确认本地修改",
                _tool_summary(request.tool, request.path),
                tool=request.tool,
                request_id=request.request_id,
                step_id=step_id,
            )
        return {
            "messages": state["messages"] + [assistant_message],
            "pending_tool": request,
            "status": "waiting_for_approval" if request.requires_approval else "waiting_for_tool",
            "workspace_tool_rounds": workspace_rounds + 1,
        }

    async def run_tool(state: AgentState) -> dict[str, Any]:
        external = state.get("pending_external_tool")
        if external is not None:
            return await run_external_tool(state, external)

        request = state.get("pending_tool")
        if request is None:
            return {"status": "failed", "error_message": "缺少待执行的工作区工具请求"}

        result: ToolResult = await channel.request(request)
        is_exec = request.tool in EXEC_TOOLS
        data = result.data or {}
        if not result.success:
            rejected = result.status == "rejected"
            if is_exec:
                if rejected:
                    title = "已拒绝执行"
                    summary = _short_text(result.error_message or "用户拒绝了命令执行")
                elif result.error_code in RESULT_NOT_RECEIVED_CODES:
                    title = "未收到命令结果"
                    summary = "连接中断或客户端未响应，命令可能已在本地执行，请检查工作区"
                else:
                    title = "命令执行失败"
                    summary = _short_text(result.error_message or "命令未完成")
                await progress(
                    "command",
                    "failed",
                    title,
                    summary,
                    tool=request.tool,
                    request_id=request.request_id,
                    command=request.command,
                    cwd=request.cwd,
                    exit_code=data.get("exit_code"),
                    output=_command_output(data),
                )
            else:
                await progress(
                    "tool",
                    "failed",
                    "已拒绝执行" if rejected else "工作区操作失败",
                    _short_text(
                        result.error_message
                        or ("用户拒绝了本地修改" if rejected else "工作区工具未完成")
                    ),
                    tool=request.tool,
                    request_id=request.request_id,
                )
            await record_event("tool.failed", result.model_dump(mode="json"))
            if rejected:
                return {
                    "messages": state["messages"] + [
                        {
                            "role": "tool",
                            "tool_call_id": request.request_id,
                            "content": _rejected_tool_content(result),
                        }
                    ],
                    "pending_tool": None,
                    "status": "running",
                }
            if is_exec and result.error_code in RESULT_NOT_RECEIVED_CODES:
                return {
                    "pending_tool": None,
                    "status": "failed",
                    "error_message": result.error_message,
                }
            return {
                "messages": state["messages"] + [
                    {
                        "role": "tool",
                        "tool_call_id": request.request_id,
                        "content": (
                            _failed_command_tool_content(result)
                            if is_exec
                            else _failed_tool_content(result)
                        ),
                    }
                ],
                "pending_tool": None,
                "status": "running",
            }

        await record_event("tool.completed", result.model_dump(mode="json"))
        if is_exec:
            await progress(
                "command",
                "succeeded",
                "命令执行完成",
                _command_result_summary(data),
                tool=request.tool,
                request_id=request.request_id,
                command=request.command,
                cwd=request.cwd,
                exit_code=data.get("exit_code"),
                output=_command_output(data),
            )
        else:
            await progress(
                "tool",
                "succeeded",
                "工作区操作已完成",
                _tool_summary(request.tool, request.path),
                tool=request.tool,
                request_id=request.request_id,
            )
        artifacts = list(state.get("artifacts", []))
        if request.tool in WRITE_TOOLS:
            artifact_path = str(data.get("path") or request.path or "")
            if artifact_path and artifact_path != "." and not any(
                item.get("artifactId") == artifact_path for item in artifacts
            ):
                entry: dict[str, Any] = {
                    "artifactId": artifact_path,
                    "name": artifact_path.rsplit("/", 1)[-1],
                }
                size = data.get("size")
                if isinstance(size, int):
                    entry["size"] = size
                artifacts.append(entry)
        return {
            "messages": state["messages"] + [
                {
                    "role": "tool",
                    "tool_call_id": request.request_id,
                    "content": result.model_dump_json(),
                }
            ],
            "pending_tool": None,
            "status": "running",
            "artifacts": artifacts,
        }

    async def run_external_tool(state: AgentState, external: dict[str, Any]) -> dict[str, Any]:
        tool_name = str(external["name"])
        tool_call_id = str(external["tool_call_id"])
        step_id = str(external.get("step_id") or uuid4())
        arguments = external.get("arguments", {}) or {}
        spec = external_tools.get(tool_name)
        if spec is None:
            error_message = f"未找到外部工具：{tool_name}"
            await progress(
                "tool",
                "failed",
                "工具调用失败",
                error_message,
                tool=tool_name,
                request_id=tool_call_id,
                step_id=step_id,
            )
            return {
                "messages": state["messages"] + [
                    {"role": "tool", "tool_call_id": tool_call_id, "content": error_message}
                ],
                "pending_external_tool": None,
                "status": "running",
            }

        progress_fields = _external_progress_fields(spec, tool_call_id, step_id)
        key = spec.tool_name or spec.registered_name
        started = time.perf_counter()
        result = ""
        result_chars = 0
        reference: McpResultReference | None = None
        failure: ToolFailure | None = None
        raw_result: Any = None
        for attempt in range(2):
            try:
                raw_result = await spec.tool.ainvoke(arguments)
                full_result = _serialize_tool_result(raw_result)
                preview_result = _serialize_tool_preview(raw_result)
                reference = None
                if spec.source != "mcp-result-reader" and result_store is not None:
                    reference = await result_store.save(str(state["run_id"]), tool_name, full_result)
                result = (
                    preview_result
                    if spec.source == "mcp-result-reader"
                    else _project_tool_result(preview_result, reference)
                )
                result_chars = reference.total_chars if reference is not None else len(full_result)
                failure = None
                break
            except Exception as exc:
                failure = classify_tool_error(
                    exc, connector_name=spec.connector_name, tool_name=spec.tool_name
                )
                if failure.error_code == "MCP_TIMEOUT" and attempt == 0:
                    continue
                break
        duration_ms = int((time.perf_counter() - started) * 1000)

        if failure is not None:
            call_fingerprint = fingerprint(key, arguments)
            failed = dict(state.get("failed_fingerprints", {}))
            failed[call_fingerprint] = failed.get(call_fingerprint, 0) + 1
            failures = dict(state.get("tool_failures", {}))
            failures[key] = failures.get(key, 0) + 1
            stage, title = _external_progress_copy(spec, "failed")
            await progress(
                stage,
                "failed",
                title,
                _short_text(redact_text(failure.user_message)),
                **progress_fields,
                duration_ms=duration_ms,
                error_code=failure.error_code,
                retryable=failure.retryable,
            )
            failure_payload = _external_event_payload(spec, tool_call_id, step_id)
            failure_payload.update(
                {
                    "duration_ms": duration_ms,
                    "error_code": failure.error_code,
                    "retryable": failure.retryable,
                    "error_message": redact_text(failure.technical_message),
                }
            )
            await record_event("tool.failed", failure_payload)
            logger.warning(
                "external tool failed run_id=%s source=%s connector=%s tool=%s error_code=%s "
                "retryable=%s duration_ms=%s",
                state.get("run_id"), spec.source, spec.connector_name, key,
                failure.error_code, failure.retryable, duration_ms,
            )
            terminal = not failure.retryable or failed[call_fingerprint] >= 2 or failures[key] >= 3
            if terminal:
                content = _external_final_failure_message(spec, failure)
                await progress(
                    stage,
                    "blocked",
                    "已停止重复调用",
                    content,
                    **progress_fields,
                    error_code="MCP_RETRY_LIMIT",
                    retryable=False,
                )
                logger.warning(
                    "external tool circuit breaker run_id=%s tool=%s fingerprint=%s rounds=%s",
                    state.get("run_id"), key, call_fingerprint[:12],
                    state.get("external_tool_rounds"),
                )
                await emit_completed(content)
                return {
                    "messages": state["messages"] + [
                        {"role": "tool", "tool_call_id": tool_call_id, "content": content}
                    ],
                    "assistant_content": content,
                    "pending_external_tool": None,
                    "status": "succeeded",
                    "failed_fingerprints": failed,
                    "tool_failures": failures,
                }
            retry_message = (
                f"工具调用失败（{failure.error_code}）。{failure.user_message}。"
                "不要重复相同的调用；请改用其他方式或向用户说明。"
            )
            return {
                "messages": state["messages"] + [
                    {"role": "tool", "tool_call_id": tool_call_id, "content": retry_message}
                ],
                "pending_external_tool": None,
                "status": "running",
                "failed_fingerprints": failed,
                "tool_failures": failures,
            }

        stage, title = _external_progress_copy(spec, "succeeded")
        progress_extra: dict[str, Any] = {"result_chars": result_chars}
        if reference is not None:
            progress_extra["result_id"] = reference.result_id
        await progress(
            stage,
            "succeeded",
            title,
            _external_success_summary(spec, len(result)),
            **progress_fields,
            duration_ms=duration_ms,
            **progress_extra,
        )
        success_payload = _external_event_payload(spec, tool_call_id, step_id)
        success_payload.update({"duration_ms": duration_ms, "result_chars": result_chars})
        await record_event("tool.succeeded", success_payload)
        logger.info(
            "external tool succeeded run_id=%s source=%s connector=%s tool=%s duration_ms=%s result_chars=%s",
            state.get("run_id"), spec.source, spec.connector_name, key, duration_ms, result_chars,
        )
        citations = list(state.get("citations", []))
        citations.extend(_collect_citations(raw_result, len(citations)))
        return {
            "messages": state["messages"] + [
                {
                    "role": "tool",
                    "tool_call_id": tool_call_id,
                    "content": result,
                }
            ],
            "pending_external_tool": None,
            "status": "running",
            "citations": citations,
        }

    def after_model(state: AgentState) -> str:
        return (
            "tool"
            if state.get("pending_tool") is not None or state.get("pending_external_tool") is not None
            else "end"
        )

    def after_tool(state: AgentState) -> str:
        return "model" if state.get("status") == "running" else "end"

    workflow = StateGraph(AgentState)
    workflow.add_node("model", call_model)
    workflow.add_node("tool", run_tool)
    workflow.add_edge(START, "model")
    workflow.add_conditional_edges("model", after_model, {"tool": "tool", "end": END})
    workflow.add_conditional_edges("tool", after_tool, {"model": "model", "end": END})
    return workflow.compile()


def _tool_summary(tool: str, path: str) -> str:
    return f"{tool} · {path}"


def _rejected_tool_content(result: ToolResult) -> str:
    return (
        result.model_dump_json()
        + "\n用户拒绝了本次操作。不要再重复发起同一操作；"
        "请向用户说明已取消本次操作，并在必要时给出替代方案。"
    )


def _failed_tool_content(result: ToolResult) -> str:
    return (
        result.model_dump_json()
        + "\n本次工作区操作失败。请检查路径是否存在：可先用 workspace.list 查看目录结构后再重试，"
        "不要重复相同的无效调用。"
    )


def _failed_command_tool_content(result: ToolResult) -> str:
    return (
        result.model_dump_json()
        + "\n命令执行失败。请根据退出码、stdout 和 stderr 判断原因（例如路径或文件是否存在），"
        "修正后重试；不要重复相同的无效命令。"
    )


COMMAND_OUTPUT_LIMIT = 20000


def _command_summary(command: str, limit: int = 120) -> str:
    first_line = command.strip().splitlines()[0] if command.strip() else ""
    return _short_text(first_line, limit) or "执行命令"


def _command_output(data: Mapping[str, Any], limit: int = COMMAND_OUTPUT_LIMIT) -> str:
    parts: list[str] = []
    stdout = data.get("stdout")
    stderr = data.get("stderr")
    if isinstance(stdout, str) and stdout:
        parts.append(stdout)
    if isinstance(stderr, str) and stderr:
        parts.append(f"[stderr]\n{stderr}")
    text = "\n".join(parts)
    return text if len(text) <= limit else f"{text[: limit - 1]}…"


def _command_result_summary(data: Mapping[str, Any]) -> str:
    exit_code = data.get("exit_code")
    duration = data.get("duration_ms")
    parts: list[str] = []
    if isinstance(exit_code, int):
        parts.append(f"退出码 {exit_code}")
    if isinstance(duration, (int, float)):
        parts.append(f"{duration} ms")
    return " · ".join(parts) or "命令执行完成"


def _external_tool_summary(arguments: dict[str, Any]) -> str:
    query = arguments.get("query") or arguments.get("q") or arguments.get("search_query")
    return f"搜索内容：{query}" if query else "正在调用联网搜索工具"


def _external_progress_copy(spec: ExternalTool, status: str) -> tuple[str, str]:
    tool = spec.tool_name
    if spec.source == "builtin-web-search":
        return "web_search", {
            "running": "正在调用联网搜索",
            "succeeded": "联网搜索完成",
            "failed": "联网搜索失败",
        }.get(status, "正在调用联网搜索")
    if spec.source == "mcp-result-reader":
        return "tool", {
            "running": "正在读取 MCP 结果",
            "succeeded": "MCP 结果读取完成",
            "failed": "MCP 结果读取失败",
        }.get(status, "正在读取 MCP 结果")
    return "mcp", {
        "running": f"正在调用 MCP 工具：{tool}" if tool else "正在调用 MCP 工具",
        "succeeded": f"MCP 调用完成：{tool}" if tool else "MCP 调用完成",
        "failed": f"MCP 调用失败：{tool}" if tool else "MCP 调用失败",
    }.get(status, "正在调用 MCP 工具")


def _external_analysis_copy(spec: ExternalTool) -> tuple[str, str]:
    if spec.source == "builtin-web-search":
        return "已确定需要联网检索", "准备调用联网搜索工具获取实时信息"
    if spec.source == "mcp-result-reader":
        return "已确定需要读取 MCP 结果", "准备读取之前保存的结果"
    if spec.connector_name:
        return f"已确定调用 MCP：{spec.connector_name}", "准备调用 MCP 工具"
    return "已确定调用 MCP", "准备调用 MCP 工具"


def _external_summary(spec: ExternalTool) -> str:
    if spec.source == "mcp":
        return " · ".join(part for part in (spec.connector_name, spec.tool_name) if part)
    return spec.tool_name or spec.registered_name


def _external_running_summary(spec: ExternalTool, arguments: Mapping[str, Any]) -> str:
    if spec.source == "builtin-web-search":
        return _short_text(_external_tool_summary(dict(arguments)))
    return _external_summary(spec) or "准备调用工具"


def _external_success_summary(spec: ExternalTool, result_length: int) -> str:
    if spec.source == "builtin-web-search":
        return f"已获取工具结果（当前摘要 {result_length} 字符），正在整理回答"
    return _external_summary(spec) or "工具调用完成"


def _external_progress_fields(spec: ExternalTool, tool_call_id: str, step_id: str) -> dict[str, Any]:
    fields: dict[str, Any] = {
        "source": spec.source,
        "tool": spec.tool_name or spec.registered_name,
        "request_id": tool_call_id,
        "step_id": step_id,
    }
    if spec.source == "mcp":
        fields["connector_id"] = spec.connector_id
        fields["connector_name"] = spec.connector_name
        fields["transport"] = spec.transport
    return fields


def _external_event_payload(spec: ExternalTool, tool_call_id: str, step_id: str) -> dict[str, Any]:
    return {
        "source": spec.source,
        "tool": spec.tool_name or spec.registered_name,
        "connector_id": spec.connector_id,
        "connector_name": spec.connector_name,
        "request_id": tool_call_id,
        "step_id": step_id,
    }


def _external_final_failure_message(spec: ExternalTool, failure: ToolFailure) -> str:
    name = spec.connector_name or spec.tool_name or "MCP 工具"
    if failure.error_code == "MCP_SSE_EVENT_TOO_LARGE":
        return (
            f"{name} 返回数据过大，当前未能完成分析。"
            "建议缩小分析范围或让 MCP 服务端分页返回结果。"
        )
    return f"{name} 调用失败：{failure.user_message}。系统已停止重复调用。"


def _analysis_summary(tool: str | None) -> tuple[str, str]:
    if tool is None:
        return "已确定直接生成回复", "正在整理可见回答"
    summaries = {
        "workspace.list": ("已确定需要查看工作区", "准备获取工作区文件列表"),
        "workspace.read": ("已确定需要读取工作区内容", "准备读取相关文件"),
        "workspace.write": ("已确定需要写入工作区", "准备生成待确认的本地修改"),
        "workspace.edit": ("已确定需要编辑工作区内容", "准备生成待确认的本地修改"),
        "workspace.exec": ("已确定需要执行命令", "准备在工作区沙箱中运行命令"),
    }
    return summaries.get(tool, ("已确定需要执行工作区操作", "准备执行受控的工作区步骤"))


def _short_text(value: str, limit: int = 160) -> str:
    normalized = " ".join(value.split())
    return normalized if len(normalized) <= limit else f"{normalized[:limit - 1]}…"


def _normalize_external_value(value: Any) -> Any:
    if isinstance(value, str):
        return value
    if isinstance(value, bytes):
        return "[MCP 二进制内容已省略]"
    if isinstance(value, Mapping):
        value_type = value.get("type")
        if value_type == "image" or "data" in value and value_type in {"image", "resource"}:
            return "[MCP 图片内容已省略]"
        if value_type == "text" and isinstance(value.get("text"), str):
            return value["text"]
        return {str(key): _normalize_external_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_normalize_external_value(item) for item in value]
    value_type = getattr(value, "type", None)
    if value_type == "image":
        return "[MCP 图片内容已省略]"
    text = getattr(value, "text", None)
    if isinstance(text, str):
        return text
    content = getattr(value, "content", None)
    if content is not None:
        return _normalize_external_value(content)
    if getattr(value, "data", None) is not None:
        return "[MCP 二进制内容已省略]"
    return str(value)


def _serialize_tool_result(value: Any) -> str:
    safe_value = _json_safe_external_value(value)
    return safe_value if isinstance(safe_value, str) else json.dumps(safe_value, ensure_ascii=False)


def _serialize_tool_preview(value: Any) -> str:
    normalized = _normalize_external_value(value)
    return normalized if isinstance(normalized, str) else json.dumps(normalized, ensure_ascii=False, default=str)


def _json_safe_external_value(value: Any) -> Any:
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    if isinstance(value, bytes):
        return {
            "type": "binary",
            "encoding": "base64",
            "data": base64.b64encode(value).decode("ascii"),
        }
    if isinstance(value, Mapping):
        return {str(key): _json_safe_external_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe_external_value(item) for item in value]
    model_dump = getattr(value, "model_dump", None)
    if callable(model_dump):
        return _json_safe_external_value(model_dump(mode="json"))
    value_type = getattr(value, "type", None)
    text = getattr(value, "text", None)
    data = getattr(value, "data", None)
    if value_type is not None or text is not None or data is not None:
        payload: dict[str, Any] = {}
        if value_type is not None:
            payload["type"] = value_type
        if text is not None:
            payload["text"] = _json_safe_external_value(text)
        if data is not None:
            payload["data"] = _json_safe_external_value(data)
        mime_type = getattr(value, "mimeType", None) or getattr(value, "mime_type", None)
        if mime_type is not None:
            payload["mimeType"] = mime_type
        return payload
    content = getattr(value, "content", None)
    if content is not None:
        return _json_safe_external_value(content)
    return str(value)


def _project_tool_result(text: str, reference: McpResultReference | None) -> str:
    if len(text) <= EXTERNAL_TOOL_PREVIEW_CHAR_LIMIT and reference is None:
        return text
    if reference is None:
        return text[:EXTERNAL_TOOL_PREVIEW_CHAR_LIMIT] + f"\n...[结果过大，完整结果未保存，原始 {len(text)} 字符]..."
    instruction = (
        f"[MCP 完整结果已保存，result_id={reference.result_id}，共 {reference.total_chars} 字符。"
        "如需原文，请调用 mcp_result_read 按关键词或区间读取。]\n"
    )
    available = max(1, EXTERNAL_TOOL_PREVIEW_CHAR_LIMIT - len(instruction))
    if len(text) <= available:
        return instruction + text
    marker = f"\n...[摘要预览，已隐藏 {len(text) - available} 字符；请使用 result_id 按需读取]...\n"
    body_budget = max(1, available - len(marker))
    head = body_budget * 3 // 4
    tail = body_budget - head
    return f"{instruction}{text[:head]}{marker}{text[-tail:]}"


async def _invoke_model(
    model: Any,
    messages: list[dict[str, Any]],
    record_event: EventCallback,
    step_id: str,
    emit_deltas: bool = True,
) -> tuple[Any, str]:
    stream = getattr(model, "astream", None)
    if not callable(stream):
        response = await model.ainvoke(messages)
        reasoning = _reasoning(response)
        if reasoning:
            await record_event(
                "assistant.reasoning.delta",
                {"content": reasoning, "step_id": step_id},
            )
        return response, reasoning

    response: Any = None
    reasoning_parts: list[str] = []
    async for chunk in stream(messages):
        content = _content(chunk)
        if content and emit_deltas:
            await record_event("assistant.delta", {"content": content})
        reasoning = _reasoning(chunk)
        if reasoning:
            reasoning_parts.append(reasoning)
            await record_event(
                "assistant.reasoning.delta",
                {"content": reasoning, "step_id": step_id},
            )
        if response is None:
            response = chunk
            continue
        try:
            response = response + chunk
        except TypeError:
            response = chunk
    response = response if response is not None else {"content": ""}
    reasoning_text = "".join(reasoning_parts)
    if not reasoning_text:
        reasoning_text = _reasoning(response)
        if reasoning_text:
            await record_event(
                "assistant.reasoning.delta",
                {"content": reasoning_text, "step_id": step_id},
            )
    return response, reasoning_text


def _text_only_model(model: Any) -> Any:
    bound_model = getattr(model, "bound", None)
    for candidate in (bound_model, model):
        bind_tools = getattr(candidate, "bind_tools", None)
        if not callable(bind_tools):
            continue
        try:
            return bind_tools([])
        except Exception:
            continue
    return model


def _get_tool_call(response: Any) -> dict[str, Any] | None:
    calls = getattr(response, "tool_calls", None)
    if not calls and isinstance(response, dict):
        calls = response.get("tool_calls")
    if not calls:
        return None

    call = calls[0]
    arguments = call.get("args", {})
    if isinstance(arguments, str):
        arguments = json.loads(arguments)
    return {"name": call.get("name"), "args": arguments, "id": call.get("id")}


def _reasoning(response: Any) -> str:
    if isinstance(response, dict):
        value = response.get("reasoning_content")
        if value is None:
            value = response.get("additional_kwargs", {}).get("reasoning_content")
    else:
        value = getattr(response, "additional_kwargs", {}).get("reasoning_content")
        if value is None:
            value = getattr(response, "reasoning_content", None)
    return value if isinstance(value, str) else ""


def _content(response: Any) -> str:
    content = response.get("content", "") if isinstance(response, dict) else getattr(response, "content", "")
    if isinstance(content, list):
        return "".join(str(item.get("text", item)) for item in content)
    return str(content)


def _response_output_tokens(response: Any, content: str) -> int:
    usage = getattr(response, "usage_metadata", None)
    if not usage and isinstance(response, dict):
        usage = response.get("usage_metadata")
    if usage:
        return int(usage.get("output_tokens", usage.get("completion_tokens", 0)) or 0)
    return max(1, (len(content) + 3) // 4) if content else 0


def initial_messages(
    content: str,
    history: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        *(history or []),
        {"role": "user", "content": content},
    ]
