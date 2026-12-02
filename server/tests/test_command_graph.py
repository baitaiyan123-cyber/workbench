from dataclasses import dataclass
from uuid import UUID

from agent_workbench.agent.graph import build_agent_graph
from agent_workbench.workspace_tools.protocol import ToolResult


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
                        "id": "cmd-call-1",
                        "name": "workspace_exec",
                        "args": {"command": "npm test", "cwd": ".", "timeout_ms": 5},
                    }
                ]
            )
        return FakeMessage(content="命令执行完成")

    async def astream(self, messages):
        response = await self.ainvoke(messages)
        yield response


class FakeChannel:
    def __init__(self, result: ToolResult | None = None):
        self.requests = []
        self.result = result

    async def request(self, request):
        self.requests.append(request)
        if self.result is not None:
            return self.result
        return ToolResult(
            request_id=request.request_id,
            success=True,
            status="succeeded",
            data={
                "stdout": "ok\n",
                "stderr": "",
                "exit_code": 0,
                "duration_ms": 12,
                "truncated": False,
                "sandbox": "seatbelt",
            },
        )


WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000010")
RUN_ID = UUID("00000000-0000-0000-0000-000000000001")


async def test_graph_routes_workspace_exec_and_returns_command_output_to_model():
    model = FakeModel()
    channel = FakeChannel()
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(model, channel, record_event)
    result = await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "运行测试"}],
            "run_id": RUN_ID,
            "workspace_id": WORKSPACE_ID,
        }
    )

    request = channel.requests[0]
    assert request.tool == "workspace.exec"
    assert request.command == "npm test"
    assert request.cwd == "."
    assert request.path == "."
    assert request.timeout_ms == 1000
    assert request.requires_approval is False

    assert any(
        event_type == "agent.progress"
        and payload["stage"] == "command"
        and payload["status"] == "running"
        and payload["command"] == "npm test"
        for event_type, payload in events
    )
    assert any(
        event_type == "agent.progress"
        and payload["stage"] == "command"
        and payload["status"] == "succeeded"
        and payload["exit_code"] == 0
        and "ok" in payload["output"]
        for event_type, payload in events
    )

    tool_message = next(message for message in model.messages[1] if message.get("role") == "tool")
    assert "ok" in tool_message["content"]
    assert result["assistant_content"] == "命令执行完成"


async def test_client_disconnect_reports_missing_result_instead_of_command_failure():
    model = FakeModel()
    disconnected = ToolResult(
        request_id="cmd-call-1",
        success=False,
        status="waiting_for_client",
        error_code="CLIENT_DISCONNECTED",
        error_message="Electron 客户端已断开",
    )
    channel = FakeChannel(result=disconnected)
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(model, channel, record_event)
    await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "运行测试"}],
            "run_id": RUN_ID,
            "workspace_id": WORKSPACE_ID,
        }
    )

    failed_progress = [
        payload
        for event_type, payload in events
        if event_type == "agent.progress"
        and payload["stage"] == "command"
        and payload["status"] == "failed"
    ]
    assert failed_progress
    assert failed_progress[-1]["title"] == "未收到命令结果"
    assert "命令可能已在本地执行" in failed_progress[-1]["summary"]
    assert all(
        payload["title"] != "命令执行失败"
        for event_type, payload in events
        if event_type == "agent.progress" and payload["stage"] == "command"
    )


class RetryAfterReadModel:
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
                        "id": "read-missing-1",
                        "name": "workspace_read",
                        "args": {"path": "packages/agent/src/orchestrator.ts"},
                    }
                ]
            )
        return FakeMessage(content="我先列出目录再读取")

    async def astream(self, messages):
        response = await self.ainvoke(messages)
        yield response


async def test_failed_read_is_returned_to_model_so_it_can_retry():
    model = RetryAfterReadModel()
    missing = ToolResult(
        request_id="read-missing-1",
        success=False,
        status="failed",
        error_code="FILE_OPERATION_FAILED",
        error_message="ENOENT: no such file or directory, stat 'orchestrator.ts'",
    )
    channel = FakeChannel(result=missing)
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(model, channel, record_event)
    result = await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "agent 的分阶段编排实现"}],
            "run_id": RUN_ID,
            "workspace_id": WORKSPACE_ID,
        }
    )

    assert model.calls == 2
    assert result["status"] == "succeeded"
    assert result["assistant_content"] == "我先列出目录再读取"
    tool_message = next(message for message in model.messages[1] if message.get("role") == "tool")
    assert "FILE_OPERATION_FAILED" in tool_message["content"]
    assert "workspace.list" in tool_message["content"]
    assert any(event_type == "tool.failed" for event_type, _ in events)


async def test_rejected_command_continues_so_agent_can_explain():
    model = FakeModel()
    rejected = ToolResult(
        request_id="cmd-call-1",
        success=False,
        status="rejected",
        error_code="USER_REJECTED",
        error_message="用户拒绝了命令执行",
    )
    channel = FakeChannel(result=rejected)
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(model, channel, record_event)
    result = await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "运行测试"}],
            "run_id": RUN_ID,
            "workspace_id": WORKSPACE_ID,
        }
    )

    assert model.calls == 2
    assert result["status"] == "succeeded"
    assert result["assistant_content"] == "命令执行完成"
    assert any(
        event_type == "agent.progress"
        and payload["stage"] == "command"
        and payload["status"] == "failed"
        and payload["title"] == "已拒绝执行"
        for event_type, payload in events
    )
    assert any(event_type == "tool.failed" for event_type, _ in events)
    tool_message = next(
        message for message in model.messages[1] if message.get("role") == "tool"
    )
    assert "用户拒绝" in tool_message["content"]
    assert "不要" in tool_message["content"]


async def test_failed_command_is_returned_to_model_so_it_can_retry():
    model = FakeModel()
    failed = ToolResult(
        request_id="cmd-call-1",
        success=False,
        status="failed",
        error_code="COMMAND_FAILED",
        error_message="命令退出码 1",
        data={
            "exit_code": 1,
            "stdout": "---总数---\n",
            "stderr": "ls: images/: No such file or directory\n",
        },
    )
    channel = FakeChannel(result=failed)
    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(model, channel, record_event)
    result = await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "运行测试"}],
            "run_id": RUN_ID,
            "workspace_id": WORKSPACE_ID,
        }
    )

    assert model.calls == 2
    assert result["status"] == "succeeded"
    assert result["assistant_content"] == "命令执行完成"

    failed_progress = [
        payload
        for event_type, payload in events
        if event_type == "agent.progress"
        and payload["stage"] == "command"
        and payload["title"] == "命令执行失败"
    ]
    assert failed_progress
    assert failed_progress[-1]["exit_code"] == 1
    assert "No such file or directory" in failed_progress[-1]["output"]

    tool_message = next(message for message in model.messages[1] if message.get("role") == "tool")
    assert "COMMAND_FAILED" in tool_message["content"]
    assert "No such file or directory" in tool_message["content"]
    assert "不要重复" in tool_message["content"]


class FakeWriteModel:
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
                        "id": "write-call-1",
                        "name": "workspace_write",
                        "args": {"path": "notes.txt", "content": "hello"},
                    }
                ]
            )
        return FakeMessage(content="写入完成")

    async def astream(self, messages):
        response = await self.ainvoke(messages)
        yield response


async def test_full_access_write_requests_skip_approval():
    for mode, expected in (("default", True), ("full", False)):
        model = FakeWriteModel()
        channel = FakeChannel()
        events = []

        async def record_event(event_type, payload):
            events.append((event_type, payload))

        graph = build_agent_graph(model, channel, record_event, permission_mode=mode)
        await graph.ainvoke(
            {
                "messages": [{"role": "user", "content": "写一个文件"}],
                "run_id": RUN_ID,
                "workspace_id": WORKSPACE_ID,
            }
        )

        request = channel.requests[0]
        assert request.tool == "workspace.write"
        assert request.requires_approval is expected

        waiting = [
            payload
            for event_type, payload in events
            if event_type == "agent.progress" and payload.get("title") == "等待确认本地修改"
        ]
        assert bool(waiting) is expected
