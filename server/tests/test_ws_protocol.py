import asyncio
from uuid import UUID

from agent_workbench.agent.protocol import ToolChannel
from agent_workbench.workspace_tools.protocol import ToolRequest, ToolResult


class _Socket:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def send_json(self, payload: dict) -> None:
        self.sent.append(payload)


def _exec_request(request_id: str = "req-1") -> ToolRequest:
    return ToolRequest(
        request_id=request_id,
        run_id=UUID("00000000-0000-0000-0000-000000000001"),
        workspace_id=UUID("00000000-0000-0000-0000-000000000010"),
        tool="workspace.exec",
        path=".",
        command="echo ok",
    )


async def test_reconnect_within_grace_still_delivers_tool_result():
    channel = ToolChannel(disconnect_grace=5.0)
    first = _Socket()
    channel.attach(first)
    task = asyncio.create_task(channel.request(_exec_request(), timeout=10))
    await asyncio.sleep(0)

    channel.detach(first)
    await asyncio.sleep(0)
    assert not task.done()

    second = _Socket()
    channel.attach(second)
    channel.resolve(
        ToolResult(
            request_id="req-1",
            success=True,
            status="succeeded",
            data={"exit_code": 0},
        )
    )
    result = await asyncio.wait_for(task, timeout=1)
    assert result.success is True


async def test_disconnect_fails_pending_tool_after_grace_period():
    channel = ToolChannel(disconnect_grace=0.05)
    socket = _Socket()
    channel.attach(socket)
    task = asyncio.create_task(channel.request(_exec_request(), timeout=10))
    await asyncio.sleep(0)

    channel.detach(socket)
    result = await asyncio.wait_for(task, timeout=1)

    assert result.success is False
    assert result.status == "waiting_for_client"
    assert result.error_code == "CLIENT_DISCONNECTED"


def test_tool_result_matches_request_id():
    from agent_workbench.workspace_tools.protocol import ToolResult, ToolStatus

    result = ToolResult(
        request_id="req_1",
        success=True,
        status=ToolStatus.SUCCEEDED,
        data={"path": "src/main.py"},
    )

    assert result.request_id == "req_1"
    assert result.status == ToolStatus.SUCCEEDED


def test_duplicate_write_request_is_rejected_by_request_registry():
    from agent_workbench.agent.protocol import RequestRegistry

    registry = RequestRegistry()
    registry.register("req_1", "workspace.write")
    assert registry.register("req_1", "workspace.write") is False

