from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from pathlib import Path

import pytest

from agent_workbench.config import Settings
from agent_workbench.connectors.models import ConnectorTarget
from agent_workbench.connectors.runtime import (
    ConnectorRuntimeManager,
    _FastMcpClientHandle,
    _remote_target_url,
    default_client_factory,
    resolve_sse_event_size,
)


def make_stdio_target() -> ConnectorTarget:
    return ConnectorTarget(
        id="local-1",
        name="DeepSeek",
        source="package",
        transport="stdio",
        command="node",
        args=["dist/index.js"],
        cwd="/tmp/deepseek",
        env={"DEEPSEEK_API_KEY": "secret"},
    )


def make_http_target() -> ConnectorTarget:
    return ConnectorTarget(
        id="http-1",
        name="Lanhu HTTP",
        source="package",
        transport="streamable-http",
        command="python",
        args=["server.py"],
        cwd="/tmp/lanhu",
        env={},
        port_env="SERVER_PORT",
        path="/mcp",
    )


def make_remote_target(*, transport: str = "streamable-http", path: str | None = "/mcp") -> ConnectorTarget:
    return ConnectorTarget(
        id="remote-1",
        name="Remote MCP",
        source="remote",
        transport=transport,
        url="https://example.com/base?tenant=demo",
        path=path,
        headers={"Authorization": "Bearer resolved-token"},
    )


def test_remote_target_url_joins_path_before_query_without_duplicate_slashes() -> None:
    assert _remote_target_url(make_remote_target()) == "https://example.com/base/mcp?tenant=demo"
    assert _remote_target_url(make_remote_target(path="mcp")) == "https://example.com/base/mcp?tenant=demo"
    assert _remote_target_url(make_remote_target(path="/base")) == "https://example.com/base?tenant=demo"


class FakeProcess:
    next_pid = 4000

    def __init__(self, on_exit: Callable[[int], Awaitable[None]]) -> None:
        self.pid = FakeProcess.next_pid
        FakeProcess.next_pid += 1
        self.on_exit = on_exit
        self.terminated = False

    async def terminate(self) -> None:
        self.terminated = True

    async def wait(self) -> None:
        return None


class FakeClient:
    def __init__(self, tools: list[dict[str, str]]) -> None:
        self.tools = tools
        self.closed = False
        self.connected = False

    async def connect(self) -> None:
        self.connected = True

    async def list_tools(self) -> list[dict[str, str]]:
        return self.tools

    async def close(self) -> None:
        self.closed = True


class FailingClient(FakeClient):
    async def connect(self) -> None:
        raise RuntimeError("MCP unavailable")


class FakePortAllocator:
    def __init__(self, ports: list[int]) -> None:
        self.ports = list(ports)
        self.released: list[int] = []

    async def acquire(self) -> int:
        return self.ports.pop(0)

    async def release(self, port: int) -> None:
        self.released.append(port)


class RuntimeHarness:
    def __init__(self, *, tools: list[dict[str, str]] | None = None) -> None:
        self.tools = tools or [{"name": "search"}]
        self.processes: list[FakeProcess] = []
        self.clients: list[FakeClient] = []
        self.spawned_ports: list[int | None] = []
        self.fail_ports: set[int] = set()
        self.fail_connect = False
        self.port_allocator = FakePortAllocator([41000, 41001, 41002])

        async def process_factory(target: ConnectorTarget, port: int | None, on_exit: Callable[[int], Awaitable[None]]) -> FakeProcess:
            self.spawned_ports.append(port)
            if port in self.fail_ports:
                raise OSError("EADDRINUSE")
            process = FakeProcess(on_exit)
            self.processes.append(process)
            return process

        async def client_factory(target: ConnectorTarget, process: FakeProcess | None, port: int | None) -> FakeClient:
            client = FailingClient(self.tools) if self.fail_connect else FakeClient(self.tools)
            self.clients.append(client)
            return client

        self.manager = ConnectorRuntimeManager(
            process_factory=process_factory,
            client_factory=client_factory,
            port_allocator=self.port_allocator,
        )


@pytest.mark.asyncio
async def test_stdio_start_discovers_tools_without_a_port() -> None:
    harness = RuntimeHarness(tools=[{"name": "deepseek_chat"}, {"name": "deepseek_reasoner"}])

    view = await harness.manager.start(make_stdio_target())

    assert view.status == "running"
    assert view.tool_count == 2
    assert view.port is None
    assert harness.spawned_ports == [None]
    assert harness.clients[0].connected is True


@pytest.mark.asyncio
async def test_duplicate_start_reuses_existing_process_and_client() -> None:
    harness = RuntimeHarness()
    target = make_stdio_target()

    first = await harness.manager.start(target)
    second = await harness.manager.start(target)

    assert second == first
    assert len(harness.processes) == 1
    assert len(harness.clients) == 1


@pytest.mark.asyncio
async def test_stop_closes_client_terminates_process_and_releases_port() -> None:
    harness = RuntimeHarness()
    target = make_http_target()
    started = await harness.manager.start(target)

    stopped = await harness.manager.stop(target.id)

    assert started.status == "running"
    assert stopped.status == "closed"
    assert harness.clients[0].closed is True
    assert harness.processes[0].terminated is True
    assert harness.port_allocator.released == [41000]


@pytest.mark.asyncio
async def test_http_port_collision_retries_before_marking_running() -> None:
    harness = RuntimeHarness()
    harness.fail_ports = {41000}

    view = await harness.manager.start(make_http_target())

    assert view.status == "running"
    assert view.port == 41001
    assert harness.spawned_ports == [41000, 41001]
    assert harness.port_allocator.released == [41000]


@pytest.mark.asyncio
async def test_client_failure_terminates_started_process() -> None:
    harness = RuntimeHarness()
    harness.fail_connect = True

    view = await harness.manager.start(make_http_target())

    assert view.status == "start-failed"
    assert harness.processes[0].terminated is True


@pytest.mark.asyncio
async def test_process_exit_marks_connector_failed_without_auto_restart() -> None:
    harness = RuntimeHarness()
    target = make_stdio_target()
    view = await harness.manager.start(target)

    await harness.processes[0].on_exit(1)
    await asyncio.sleep(0)
    failed = (await harness.manager.status())[0]

    assert view.status == "running"
    assert failed.status == "start-failed"
    assert len(harness.processes) == 1
    assert "退出码" in (failed.last_error or "")


@pytest.mark.asyncio
async def test_log_redaction_removes_credentials() -> None:
    harness = RuntimeHarness()
    target = make_stdio_target()
    await harness.manager.record_log(target.id, "DEEPSEEK_API_KEY=secret")

    logs = await harness.manager.logs(target.id)

    assert logs == ["DEEPSEEK_API_KEY=[REDACTED]"]


@pytest.mark.asyncio
async def test_close_all_stops_every_runtime() -> None:
    harness = RuntimeHarness()
    await harness.manager.start(make_stdio_target())
    await harness.manager.start(make_http_target())

    await harness.manager.close_all()

    assert all(process.terminated for process in harness.processes)
    assert all(client.closed for client in harness.clients)


@pytest.mark.asyncio
async def test_fastmcp_handle_keeps_langchain_adapter_open_until_close(monkeypatch) -> None:
    lifecycle = []

    class FakeAdapter:
        def __init__(self, client) -> None:
            lifecycle.append(("init", client))

        async def __aenter__(self):
            lifecycle.append("enter")
            return self

        async def list_tools(self):
            return [{"name": "search"}]

        async def __aexit__(self, *exc_info):
            lifecycle.append("exit")

    monkeypatch.setattr("langchain.mcp.MCPAdapter", FakeAdapter)
    handle = _FastMcpClientHandle(object())

    await handle.connect()
    assert await handle.list_tools() == [{"name": "search"}]
    await handle.close()

    assert lifecycle == [("init", lifecycle[0][1]), "enter", "exit"]


def test_resolve_sse_event_size_prefers_explicit_then_override_then_default():
    settings = Settings(mcp_sse_event_size_overrides={"lanhu-mcp": 16_777_216})
    base = dict(id="c1", name="lanhu-mcp", source="remote", transport="streamable-http", url="https://x/mcp")
    assert resolve_sse_event_size(settings, ConnectorTarget(**base)) == 16_777_216
    explicit = ConnectorTarget(**base, max_sse_event_size_bytes=4_194_304)
    assert resolve_sse_event_size(settings, explicit) == 4_194_304
    other = ConnectorTarget(**{**base, "name": "other"})
    assert resolve_sse_event_size(settings, other) == settings.mcp_default_sse_event_size_bytes


def test_resolve_sse_event_size_rejects_override_above_max():
    settings = Settings(
        mcp_default_sse_event_size_bytes=1024,
        mcp_max_sse_event_size_bytes=1024,
        mcp_sse_event_size_overrides={"big": 2048},
    )
    target = ConnectorTarget(id="c", name="big", source="remote", transport="streamable-http", url="https://x/mcp")
    with pytest.raises(ValueError, match="超过最大配置"):
        resolve_sse_event_size(settings, target)


@pytest.mark.asyncio
async def test_default_client_factory_passes_sse_event_size(monkeypatch):
    captured = {}

    class FakeTransport:
        def __init__(self, url, **kwargs):
            captured.update(kwargs)
            captured["url"] = url

    class FakeClient:
        def __init__(self, transport):
            captured["client"] = transport

    monkeypatch.setattr("fastmcp.client.transports.StreamableHttpTransport", FakeTransport)
    monkeypatch.setattr("fastmcp.Client", FakeClient)
    target = ConnectorTarget(id="c1", name="lanhu-mcp", source="remote", transport="streamable-http", url="https://x/mcp")
    settings = Settings(mcp_sse_event_size_overrides={"lanhu-mcp": 16_777_216})

    await default_client_factory(target, None, None, settings)

    assert captured["max_sse_event_size"] == 16_777_216


@pytest.mark.asyncio
async def test_fastmcp_handle_reads_stdio_stderr_log(tmp_path: Path) -> None:
    log_path = tmp_path / "mcp.stderr.log"
    log_path.write_text("[DeepSeek MCP] 服务器已启动\n调用 deepseek_chat\n", encoding="utf-8")
    handle = _FastMcpClientHandle(object(), log_path)

    assert await handle.logs() == ["[DeepSeek MCP] 服务器已启动", "调用 deepseek_chat"]
