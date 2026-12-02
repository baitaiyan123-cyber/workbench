import json
from dataclasses import dataclass
from types import SimpleNamespace

from langchain_core.messages import AIMessage, AIMessageChunk

from agent_workbench.agent.external_tools import ExternalTool
from agent_workbench.agent.graph import (
    _project_tool_result,
    _serialize_tool_preview,
    _serialize_tool_result,
    build_agent_graph,
)
from agent_workbench.agent.mcp_results import McpResultReference, McpResultStore
from agent_workbench.workspace_tools.protocol import ToolResult


def web_spec(tool):
    return ExternalTool(tool=tool, source="builtin-web-search", registered_name="web_search", tool_name="web_search")


@dataclass
class FakeMessage:
    tool_calls: list[dict] | None = None
    content: str = ""


class FakeModel:
    def __init__(self):
        self.calls = 0
        self.messages = []

    async def ainvoke(self, messages):
        self.messages.append(messages)
        self.calls += 1
        if self.calls == 1:
            return FakeMessage(
                tool_calls=[
                    {
                        "id": "web-call-1",
                        "name": "web_search",
                        "args": {"query": "LangChain MCP"},
                    }
                ]
            )
        return FakeMessage(content="根据搜索结果，LangChain 支持通过 MCP 接入外部工具。")


class FakeWebSearchTool:
    name = "web_search"

    def __init__(self):
        self.arguments = None

    async def ainvoke(self, arguments):
        self.arguments = arguments
        return {"results": [{"title": "LangChain MCP", "url": "https://docs.langchain.com"}]}


class ReasoningStreamingModel:
    def __init__(self):
        self.requests = []

    async def astream(self, messages):
        self.requests.append(messages)
        if len(self.requests) == 1:
            yield AIMessageChunk(
                content="",
                additional_kwargs={"reasoning_content": "先搜索 "},
            )
            yield AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "web-call-1",
                        "name": "web_search",
                        "args": {"query": "LangChain MCP"},
                    }
                ],
            )
            return
        yield AIMessageChunk(
            content="",
            additional_kwargs={"reasoning_content": "整理搜索结果"},
        )
        yield AIMessageChunk(content="根据搜索结果整理完成")


async def test_graph_executes_external_tool_and_loops_back_to_model(minio_store: McpResultStore):
    model = FakeModel()
    search = FakeWebSearchTool()
    result_store = minio_store
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(
        model,
        channel=None,
        record_event=record_event,
        external_tools={"web_search": web_spec(search)},
        result_store=result_store,
    )

    result = await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "查一下 LangChain MCP"}],
            "run_id": "00000000-0000-0000-0000-000000000001",
            "workspace_id": None,
        }
    )

    assert model.calls == 2
    assert search.arguments == {"query": "LangChain MCP"}
    assert result["assistant_content"].startswith("根据搜索结果")
    assert any(
        event_type == "agent.progress"
        and payload["stage"] == "web_search"
        and payload["status"] == "succeeded"
        for event_type, payload in events
    )
    saved_progress = next(
        payload
        for event_type, payload in events
        if event_type == "agent.progress"
        and payload["stage"] == "web_search"
        and payload["status"] == "succeeded"
    )
    assert saved_progress["result_id"].startswith("00000000-0000-0000-0000-000000000001:")
    assert saved_progress["result_chars"] > 0
    assert any(event_type == "run.completed" for event_type, _ in events)
    assert any(
        message.get("role") == "tool"
        for message in model.messages[1]
    )
    saved = await result_store.read(saved_progress["result_id"])
    assert "LangChain MCP" in saved["content"]
    tool_message = next(message for message in model.messages[1] if message.get("role") == "tool")
    assert saved_progress["result_id"] in tool_message["content"]


async def test_graph_emits_reasoning_deltas_and_reuses_them_for_next_model_call():
    model = ReasoningStreamingModel()
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(
        model,
        channel=None,
        record_event=record_event,
        external_tools={"web_search": web_spec(FakeWebSearchTool())},
    )

    await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "查一下 LangChain MCP"}],
            "run_id": "00000000-0000-0000-0000-000000000001",
            "workspace_id": None,
        }
    )

    reasoning_events = [
        payload for event_type, payload in events if event_type == "assistant.reasoning.delta"
    ]
    assert [payload["content"] for payload in reasoning_events] == ["先搜索 ", "整理搜索结果"]
    step_ids = {payload["step_id"] for payload in reasoning_events}
    assert len(step_ids) == 2
    assert all(isinstance(step_id, str) and step_id for step_id in step_ids)

    progress_step_ids = {
        payload["step_id"]
        for event_type, payload in events
        if event_type == "agent.progress" and payload.get("status") == "running"
    }
    assert reasoning_events[0]["step_id"] in progress_step_ids

    assistant_round_trip = next(
        message for message in model.requests[1] if message.get("role") == "assistant"
    )
    assert assistant_round_trip["reasoning_content"] == "先搜索 "


async def test_external_tool_failure_is_returned_to_model_without_failing_graph():
    class FailingTool(FakeWebSearchTool):
        async def ainvoke(self, arguments):
            del arguments
            raise RuntimeError("search timeout")

    model = FakeModel()
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(
        model,
        channel=None,
        record_event=record_event,
        external_tools={"web_search": web_spec(FailingTool())},
    )

    result = await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "查一下"}],
            "run_id": "00000000-0000-0000-0000-000000000001",
            "workspace_id": None,
        }
    )

    assert result["assistant_content"].startswith("根据搜索结果")
    assert any(
        event_type == "agent.progress"
        and payload["stage"] == "web_search"
        and payload["status"] == "failed"
        for event_type, payload in events
    )


class McpModel:
    def __init__(self):
        self.calls = 0

    async def ainvoke(self, messages):
        del messages
        self.calls += 1
        if self.calls == 1:
            return FakeMessage(
                tool_calls=[
                    {
                        "id": "mcp-call-1",
                        "name": "lanhu_analyze",
                        "args": {"query": "design"},
                    }
                ]
            )
        return FakeMessage(content="MCP 分析完成")


class LoopingModel:
    def __init__(self, *, tool_name="web_search", args_factory=None):
        self.calls = 0
        self.tool_name = tool_name
        self.args_factory = args_factory or (lambda number: {"query": f"q{number}"})

    async def ainvoke(self, messages):
        del messages
        self.calls += 1
        return FakeMessage(
            tool_calls=[
                {
                    "id": f"call-{self.calls}",
                    "name": self.tool_name,
                    "args": self.args_factory(self.calls),
                }
            ]
        )


class SSETool:
    def __init__(self):
        self.calls = 0

    async def ainvoke(self, arguments):
        del arguments
        self.calls += 1
        raise RuntimeError("Server-sent event exceeded the 1048576 byte limit.")


class TimeoutTool:
    def __init__(self):
        self.calls = 0

    async def ainvoke(self, arguments):
        del arguments
        self.calls += 1
        raise TimeoutError("timed out")


class ConnectionTool:
    def __init__(self):
        self.calls = 0

    async def ainvoke(self, arguments):
        del arguments
        self.calls += 1
        raise RuntimeError("connection refused")


class OkTool:
    def __init__(self):
        self.calls = 0

    async def ainvoke(self, arguments):
        del arguments
        self.calls += 1
        return {"ok": True}


async def test_mcp_success_emits_source_aware_progress_and_lifecycle(minio_store: McpResultStore):
    model = McpModel()
    tool = FakeWebSearchTool()
    spec = ExternalTool(
        tool=tool, source="mcp", registered_name="lanhu_analyze",
        tool_name="analyze_design", connector_id="mcp-1",
        connector_name="lanhu-mcp", transport="streamable-http",
    )
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(
        model, channel=None, record_event=record_event,
        external_tools={"lanhu_analyze": spec}, result_store=minio_store,
    )
    await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "分析设计稿"}],
            "run_id": "00000000-0000-0000-0000-000000000001",
            "workspace_id": None,
        }
    )

    running = next(
        payload for event_type, payload in events
        if event_type == "agent.progress" and payload.get("stage") == "mcp" and payload.get("status") == "running"
    )
    assert (running["source"], running["connector_name"], running["tool"]) == ("mcp", "lanhu-mcp", "analyze_design")
    assert running["title"] == "正在调用 MCP 工具：analyze_design"
    succeeded = next(
        payload for event_type, payload in events
        if event_type == "agent.progress" and payload.get("stage") == "mcp" and payload.get("status") == "succeeded"
    )
    assert succeeded["title"] == "MCP 调用完成：analyze_design"
    assert isinstance(succeeded["duration_ms"], int) and succeeded["duration_ms"] >= 0
    assert succeeded["result_chars"] > 0
    assert any(event_type == "tool.started" for event_type, _ in events)
    assert any(event_type == "tool.succeeded" for event_type, _ in events)


async def test_sse_too_large_fails_once_and_ends_with_final_reply():
    tool = SSETool()
    model = LoopingModel()
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(model, None, record_event, external_tools={"web_search": web_spec(tool)})
    await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "分析设计稿"}],
            "run_id": "00000000-0000-0000-0000-000000000001",
            "workspace_id": None,
        }
    )

    assert tool.calls == 1
    assert model.calls == 1
    failed = next(payload for event_type, payload in events if event_type == "agent.progress" and payload.get("status") == "failed")
    assert failed["error_code"] == "MCP_SSE_EVENT_TOO_LARGE"
    assert failed["retryable"] is False
    blocked = next(payload for event_type, payload in events if event_type == "agent.progress" and payload.get("status") == "blocked")
    assert blocked["title"] == "已停止重复调用"
    completed = next(payload for event_type, payload in events if event_type == "run.completed")
    assert "返回数据过大" in completed["content"]
    assert sum(1 for event_type, _ in events if event_type == "tool.started") == 1


async def test_retryable_failure_then_same_fingerprint_is_blocked_before_invoke():
    tool = TimeoutTool()
    model = LoopingModel(args_factory=lambda number: {"query": "same"})
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(model, None, record_event, external_tools={"web_search": web_spec(tool)})
    await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "查询"}],
            "run_id": "00000000-0000-0000-0000-000000000001",
            "workspace_id": None,
        }
    )

    assert tool.calls == 2
    assert model.calls == 2
    assert any(
        event_type == "agent.progress" and payload.get("error_code") == "MCP_TIMEOUT"
        for event_type, payload in events
    )
    assert any(
        event_type == "agent.progress" and payload.get("title") == "已停止重复调用"
        for event_type, payload in events
    )
    completed = next(payload for event_type, payload in events if event_type == "run.completed")
    assert "系统已停止重复调用" in completed["content"]


async def test_missing_mcp_result_returns_error_to_model_before_ending_run():
    class MissingResultTool:
        async def ainvoke(self, arguments):
            del arguments
            raise KeyError("MCP 结果不存在")

    class ReaderRecoveryModel:
        def __init__(self):
            self.calls = 0

        async def ainvoke(self, messages):
            del messages
            self.calls += 1
            if self.calls == 1:
                return FakeMessage(
                    tool_calls=[
                        {
                            "id": "read-missing",
                            "name": "mcp_result_read",
                            "args": {"result_id": "missing"},
                        }
                    ]
                )
            return FakeMessage(content="基于已有搜索摘要继续生成报告")

    model = ReaderRecoveryModel()
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    reader = ExternalTool(
        tool=MissingResultTool(),
        source="mcp-result-reader",
        registered_name="mcp_result_read",
        tool_name="mcp_result_read",
    )
    graph = build_agent_graph(
        model,
        None,
        record_event,
        external_tools={"mcp_result_read": reader},
    )
    result = await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "整理已有搜索结果"}],
            "run_id": "00000000-0000-0000-0000-000000000001",
            "workspace_id": None,
        }
    )

    assert model.calls == 2
    assert result["assistant_content"] == "基于已有搜索摘要继续生成报告"
    failed = next(payload for event_type, payload in events if event_type == "tool.failed")
    assert failed["error_code"] == "MCP_RESULT_NOT_FOUND"


async def test_three_failures_with_different_arguments_block_the_tool():
    tool = ConnectionTool()
    model = LoopingModel()
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(model, None, record_event, external_tools={"web_search": web_spec(tool)})
    await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "查询"}],
            "run_id": "00000000-0000-0000-0000-000000000001",
            "workspace_id": None,
        }
    )

    assert tool.calls == 3
    assert any(
        event_type == "agent.progress" and payload.get("error_code") == "MCP_RETRY_LIMIT"
        for event_type, payload in events
    )


async def test_external_round_limit_summarizes_before_ninth_execution():
    tool = OkTool()
    model = LoopingModel()

    async def record_event(event_type, payload):
        del event_type, payload

    graph = build_agent_graph(
        model, None, record_event,
        external_tools={"web_search": web_spec(tool)}, max_external_tool_rounds=8,
    )
    await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "查询"}],
            "run_id": "00000000-0000-0000-0000-000000000001",
            "workspace_id": None,
        }
    )

    assert tool.calls == 8
    assert model.calls == 10


async def test_external_round_limit_forces_final_summary_without_another_tool_call():
    class SummaryModel:
        def __init__(self):
            self.calls = 0

        async def ainvoke(self, messages):
            del messages
            self.calls += 1
            if self.calls <= 3:
                return FakeMessage(
                    tool_calls=[
                        {
                            "id": f"summary-call-{self.calls}",
                            "name": "web_search",
                            "args": {"query": f"q{self.calls}"},
                        }
                    ]
                )
            return FakeMessage(content="基于已有搜索结果生成的部分报告")

    tool = OkTool()
    model = SummaryModel()
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(
        model,
        None,
        record_event,
        external_tools={"web_search": web_spec(tool)},
        max_external_tool_rounds=2,
    )
    result = await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "查询"}],
            "run_id": "00000000-0000-0000-0000-000000000001",
            "workspace_id": None,
        }
    )

    assert tool.calls == 2
    assert model.calls == 4
    assert result["assistant_content"] == "基于已有搜索结果生成的部分报告"
    completed = next(payload for event_type, payload in events if event_type == "run.completed")
    assert completed["content"] == "基于已有搜索结果生成的部分报告"


async def test_workspace_rounds_are_separate_from_external_limit():
    class WorkspaceLoopModel:
        def __init__(self):
            self.calls = 0

        async def ainvoke(self, messages):
            del messages
            self.calls += 1
            return FakeMessage(
                tool_calls=[{"id": f"ws-{self.calls}", "name": "workspace_read", "args": {"path": "a.txt"}}]
            )

    class OkChannel:
        def __init__(self):
            self.calls = 0

        async def request(self, request):
            self.calls += 1
            return ToolResult(request_id=request.request_id, success=True, status="succeeded", data={"content": "x"})

    model = WorkspaceLoopModel()
    channel = OkChannel()
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(
        model, channel, record_event, external_tools={},
        max_external_tool_rounds=1, max_workspace_tool_rounds=1,
    )
    await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "读取"}],
            "run_id": "00000000-0000-0000-0000-000000000001",
            "workspace_id": "00000000-0000-0000-0000-000000000002",
        }
    )

    assert channel.calls == 1
    completed = next(payload for event_type, payload in events if event_type == "run.completed")
    assert "工作区工具调用轮数上限" in completed["content"]


async def test_failure_text_is_redacted():
    class SecretTool:
        async def ainvoke(self, arguments):
            del arguments
            raise RuntimeError("authorization: Bearer secret-token")

    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(
        LoopingModel(args_factory=lambda number: {"query": "same"}),
        None,
        record_event,
        external_tools={"web_search": web_spec(SecretTool())},
    )
    await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "查询"}],
            "run_id": "00000000-0000-0000-0000-000000000001",
            "workspace_id": None,
        }
    )

    for event_type, payload in events:
        if event_type in {"agent.progress", "tool.failed"}:
            assert "secret-token" not in json.dumps(payload, ensure_ascii=False)


def test_external_tool_result_omits_inline_images_and_projects_large_text():
    full_result = _serialize_tool_result([
        SimpleNamespace(type="text", text="设计分析"),
        SimpleNamespace(type="image", data="x" * 500_000),
        "y" * 100_000,
    ])
    preview_result = _serialize_tool_preview([
        SimpleNamespace(type="text", text="设计分析"),
        SimpleNamespace(type="image", data="x" * 500_000),
        "y" * 100_000,
    ])
    projected = _project_tool_result(
        preview_result,
        McpResultReference("run-1:abc", "run-1", "lanhu_analyze", len(full_result)),
    )

    assert len(full_result) > 60_000
    assert "x" * 1000 in full_result
    assert "x" * 1000 not in preview_result
    assert len(projected) <= 12_000
    assert "设计分析" in projected
    assert "result_id=run-1:abc" in projected
    assert "摘要预览" in projected


async def test_graph_collects_citations_from_web_search_results():
    model = FakeModel()
    search = FakeWebSearchTool()
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(
        model,
        channel=None,
        record_event=record_event,
        external_tools={"web_search": web_spec(search)},
    )

    result = await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "查一下 LangChain MCP"}],
            "run_id": "00000000-0000-0000-0000-000000000001",
            "workspace_id": None,
        }
    )

    assert result["citations"] == [
        {
            "citationId": "cite_1",
            "title": "LangChain MCP",
            "url": "https://docs.langchain.com",
        }
    ]
