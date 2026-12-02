from __future__ import annotations

import asyncio
import logging
import os
import re
import socket
import tempfile
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol
from urllib.parse import urlsplit, urlunsplit

from agent_workbench.config import Settings
from agent_workbench.connectors.models import ConnectorRuntimeView, ConnectorTarget


logger = logging.getLogger(__name__)


class ProcessHandle(Protocol):
    pid: int

    async def terminate(self) -> None: ...

    async def wait(self) -> None: ...


class ClientHandle(Protocol):
    async def connect(self) -> None: ...

    async def list_tools(self) -> Sequence[Any]: ...

    async def close(self) -> None: ...

    async def logs(self) -> Sequence[str]: ...


class PortAllocator(Protocol):
    async def acquire(self) -> int: ...

    async def release(self, port: int) -> None: ...


ProcessFactory = Callable[
    [ConnectorTarget, int | None, Callable[[int], Awaitable[None]]],
    Awaitable[ProcessHandle],
]
ClientFactory = Callable[[ConnectorTarget, ProcessHandle | None, int | None], Awaitable[ClientHandle]]


def _remote_target_url(target: ConnectorTarget) -> str | None:
    if not target.url:
        return None
    if not target.path:
        return target.url

    parsed = urlsplit(target.url)
    base_path = parsed.path or "/"
    target_path = f"/{target.path.lstrip('/')}"
    normalized_base = base_path.rstrip("/") or "/"
    normalized_target = target_path.rstrip("/") or "/"
    if normalized_base == normalized_target or normalized_base.endswith(normalized_target):
        joined_path = base_path
    elif base_path.endswith("/"):
        joined_path = f"{base_path.rstrip('/')}{target_path}"
    else:
        joined_path = f"{base_path}{target_path}"
    return urlunsplit((parsed.scheme, parsed.netloc, joined_path, parsed.query, parsed.fragment))


class EphemeralPortAllocator:
    def __init__(self) -> None:
        self._used: set[int] = set()
        self._lock = asyncio.Lock()

    async def acquire(self) -> int:
        async with self._lock:
            for _ in range(10):
                with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
                    sock.bind(("127.0.0.1", 0))
                    port = int(sock.getsockname()[1])
                if port not in self._used:
                    self._used.add(port)
                    return port
            raise RuntimeError("无法申请可用 HTTP 端口")

    async def release(self, port: int) -> None:
        async with self._lock:
            self._used.discard(port)


class _NoopProcess:
    pid = 0

    async def terminate(self) -> None:
        return None

    async def wait(self) -> None:
        return None


class _SubprocessHandle:
    def __init__(self, process: asyncio.subprocess.Process) -> None:
        self._process = process

    @property
    def pid(self) -> int:
        return self._process.pid or 0

    async def terminate(self) -> None:
        if self._process.returncode is None:
            self._process.terminate()

    async def wait(self) -> None:
        await self._process.wait()


class _FastMcpClientHandle:
    def __init__(self, client: Any, log_path: Path | None = None) -> None:
        self._client = client
        self._log_path = log_path
        self._adapter: Any | None = None
        self._entered = False

    async def connect(self) -> None:
        from langchain.mcp import MCPAdapter

        self._adapter = MCPAdapter(self._client)
        await self._adapter.__aenter__()
        self._entered = True

    async def list_tools(self) -> Sequence[Any]:
        if self._adapter is None:
            raise RuntimeError("MCP client 尚未连接")
        return await self._adapter.list_tools()

    async def close(self) -> None:
        if self._entered and self._adapter is not None:
            await self._adapter.__aexit__(None, None, None)
            self._entered = False

    async def logs(self) -> Sequence[str]:
        if self._log_path is None:
            return []
        try:
            content = await asyncio.to_thread(self._log_path.read_text, encoding="utf-8")
        except OSError:
            return []
        return content.splitlines()[-200:]


async def default_process_factory(
    target: ConnectorTarget,
    port: int | None,
    on_exit: Callable[[int], Awaitable[None]],
) -> ProcessHandle:
    if target.transport == "stdio":
        # FastMCP's StdioTransport owns the stdio child process.
        return _NoopProcess()
    if not target.command:
        raise RuntimeError("本地 HTTP 连接器缺少启动命令")
    env = dict(os.environ)
    env.update(target.env)
    if port is not None and target.port_env:
        env[target.port_env] = str(port)
    process = await asyncio.create_subprocess_exec(
        target.command,
        *target.args,
        cwd=target.cwd,
        env=env,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    handle = _SubprocessHandle(process)

    async def wait_for_exit() -> None:
        await process.wait()
        await on_exit(process.returncode or 0)

    asyncio.create_task(wait_for_exit())
    return handle


def resolve_sse_event_size(settings: Settings, target: ConnectorTarget) -> int:
    if target.max_sse_event_size_bytes is not None:
        value = target.max_sse_event_size_bytes
    elif target.name in settings.mcp_sse_event_size_overrides:
        value = settings.mcp_sse_event_size_overrides[target.name]
    else:
        value = settings.mcp_default_sse_event_size_bytes
    if value > settings.mcp_max_sse_event_size_bytes:
        raise ValueError(
            f"MCP SSE 事件上限 {value} 超过最大配置 {settings.mcp_max_sse_event_size_bytes}"
        )
    return value


async def default_client_factory(
    target: ConnectorTarget,
    _process: ProcessHandle | None,
    port: int | None,
    settings: Settings | None = None,
) -> ClientHandle:
    from fastmcp import Client
    from fastmcp.client.transports import SSETransport, StdioTransport, StreamableHttpTransport

    headers = dict(target.headers)
    if target.bearer_token:
        headers["Authorization"] = f"Bearer {target.bearer_token}"
    request_headers = headers or None
    if target.transport == "stdio":
        if not target.command:
            raise RuntimeError("本地 stdio 连接器缺少启动命令")
        safe_id = re.sub(r"[^a-zA-Z0-9_.-]", "_", target.id)
        log_path = Path(tempfile.gettempdir()) / f"agent-workbench-mcp-{safe_id}.stderr.log"
        try:
            log_path.write_text("", encoding="utf-8")
        except OSError as exc:
            raise RuntimeError(f"无法创建 MCP 日志文件: {exc}") from exc
        # Preserve PATH, HOME, and runtime defaults while allowing mcp.json to override
        # credentials and service-specific variables.
        environment = dict(os.environ)
        environment.update(target.env)
        transport = StdioTransport(command=target.command, args=target.args, env=environment, cwd=target.cwd, log_file=log_path)
    else:
        url = target.url
        if target.source == "package":
            if port is None:
                raise RuntimeError("本地 HTTP 连接器缺少运行端口")
            url = f"http://127.0.0.1:{port}{target.path or '/mcp'}"
        else:
            url = _remote_target_url(target)
        if not url:
            raise RuntimeError("HTTP 连接器缺少 URL")
        if target.transport == "sse":
            logger.warning("SSE transport does not support max_sse_event_size; using client default")
            transport = SSETransport(url, headers=request_headers)
        else:
            resolved = resolve_sse_event_size(settings or Settings(), target)
            transport = StreamableHttpTransport(url, headers=request_headers, max_sse_event_size=resolved)
    return _FastMcpClientHandle(Client(transport=transport), log_path if target.transport == "stdio" else None)


def create_default_runtime_manager(settings: Settings | None = None) -> "ConnectorRuntimeManager":
    async def client_factory(
        target: ConnectorTarget,
        process: ProcessHandle | None,
        port: int | None,
    ) -> ClientHandle:
        return await default_client_factory(target, process, port, settings)

    return ConnectorRuntimeManager(
        process_factory=default_process_factory,
        client_factory=client_factory,
        port_allocator=EphemeralPortAllocator(),
    )


@dataclass
class _RuntimeEntry:
    target: ConnectorTarget
    status: str = "closed"
    process: ProcessHandle | None = None
    client: ClientHandle | None = None
    port: int | None = None
    tools: dict[str, Any] = field(default_factory=dict)
    started_at: datetime | None = None
    last_health_at: datetime | None = None
    last_error: str | None = None
    logs: list[str] = field(default_factory=list)


def _tool_name(tool: Any) -> str | None:
    if isinstance(tool, Mapping):
        value = tool.get("name")
    else:
        value = getattr(tool, "name", None)
    return value if isinstance(value, str) and value else None


def _redact_log(message: str) -> str:
    pattern = re.compile(r"(?i)(api[_-]?key|token|password|cookie|authorization)(\s*[:=]\s*)([^\s,;]+)")
    return pattern.sub(r"\1\2[REDACTED]", message)


class ConnectorRuntimeManager:
    def __init__(
        self,
        *,
        process_factory: ProcessFactory | None = None,
        client_factory: ClientFactory | None = None,
        port_allocator: PortAllocator | None = None,
        max_port_attempts: int = 3,
    ) -> None:
        self._process_factory = process_factory
        self._client_factory = client_factory
        self._port_allocator = port_allocator
        self._max_port_attempts = max_port_attempts
        self._entries: dict[str, _RuntimeEntry] = {}
        self._lock = asyncio.Lock()

    async def start(self, target: ConnectorTarget) -> ConnectorRuntimeView:
        async with self._lock:
            existing = self._entries.get(target.id)
            if existing and existing.status in {"starting", "running"}:
                return self._view(existing)
            entry = existing or _RuntimeEntry(target=target)
            entry.target = target
            entry.status = "starting"
            entry.last_error = None
            self._entries[target.id] = entry

            attempts = self._max_port_attempts if target.transport == "streamable-http" and target.source == "package" else 1
            for _ in range(attempts):
                port = await self._acquire_port(target)
                try:
                    process = await self._start_process(target, port, entry)
                    entry.process = process
                    entry.port = port
                    client = await self._create_client(target, process, port)
                    entry.client = client
                    await client.connect()
                    raw_tools = await client.list_tools()
                    tools = {name: tool for tool in raw_tools if (name := _tool_name(tool))}
                except OSError as exc:
                    await self._cleanup_failed_attempt(entry, port)
                    if "EADDRINUSE" in str(exc) and attempts > 1:
                        attempts -= 1
                        continue
                    return self._fail(entry, target, exc)
                except Exception as exc:
                    await self._cleanup_failed_attempt(entry, port)
                    return self._fail(entry, target, exc)

                entry.tools = tools
                entry.status = "running"
                entry.started_at = datetime.now(UTC)
                entry.last_health_at = entry.started_at
                entry.last_error = None
                return self._view(entry)

            return self._fail(entry, target, RuntimeError("HTTP 端口分配失败"))

    async def stop(self, connector_id: str) -> ConnectorRuntimeView:
        async with self._lock:
            entry = self._entries.get(connector_id)
            if entry is None:
                entry = _RuntimeEntry(target=ConnectorTarget(id=connector_id, name=connector_id, source="remote", transport="streamable-http", url="http://127.0.0.1"))
                self._entries[connector_id] = entry
            entry.status = "stopping"
            await self._preserve_client_logs(entry)
            if entry.client is not None:
                await entry.client.close()
            if entry.process is not None:
                await entry.process.terminate()
            await self._release_port(entry.port)
            entry.client = None
            entry.process = None
            entry.port = None
            entry.tools = {}
            entry.status = "closed"
            return self._view(entry)

    async def status(self) -> list[ConnectorRuntimeView]:
        async with self._lock:
            return [self._view(entry) for entry in self._entries.values()]

    async def known(self, connector_id: str) -> bool:
        async with self._lock:
            return connector_id in self._entries

    async def tools(self, connector_id: str) -> Mapping[str, Any]:
        async with self._lock:
            entry = self._entries.get(connector_id)
            if entry is None or entry.status != "running":
                return {}
            return dict(entry.tools)

    async def logs(self, connector_id: str) -> list[str]:
        async with self._lock:
            entry = self._entries.get(connector_id)
            if entry is None:
                return []
            stored = list(entry.logs)
            client = entry.client
        live = await self._read_client_logs(client)
        return (stored + live)[-200:]

    async def record_log(self, connector_id: str, message: str) -> None:
        async with self._lock:
            entry = self._entries.setdefault(connector_id, _RuntimeEntry(target=self._missing_target(connector_id)))
            entry.logs.append(_redact_log(message))
            entry.logs[:] = entry.logs[-200:]

    async def close_all(self) -> None:
        for connector_id in [entry.target.id for entry in list(self._entries.values()) if entry.status != "closed"]:
            await self.stop(connector_id)

    async def _read_client_logs(self, client: ClientHandle | None) -> list[str]:
        if client is None:
            return []
        reader = getattr(client, "logs", None)
        if not callable(reader):
            return []
        try:
            values = await reader()
        except Exception:
            return []
        return [_redact_log(value) for value in values if isinstance(value, str)][-200:]

    async def _preserve_client_logs(self, entry: _RuntimeEntry) -> None:
        live = await self._read_client_logs(entry.client)
        if live:
            entry.logs = (entry.logs + live)[-200:]

    async def _acquire_port(self, target: ConnectorTarget) -> int | None:
        if target.transport != "streamable-http" or target.source != "package":
            return None
        if self._port_allocator is None:
            raise RuntimeError("本地 HTTP 连接器缺少端口分配器")
        return await self._port_allocator.acquire()

    async def _start_process(self, target: ConnectorTarget, port: int | None, entry: _RuntimeEntry) -> ProcessHandle | None:
        if target.source != "package":
            return None
        if self._process_factory is None:
            raise RuntimeError("本地连接器缺少进程工厂")

        async def on_exit(code: int) -> None:
            async with self._lock:
                if entry.status in {"stopping", "closed"}:
                    return
                entry.status = "start-failed"
                entry.last_error = f"MCP 进程已退出，退出码 {code}"
                entry.tools = {}
                entry.client = None
                await self._release_port(entry.port)
                entry.port = None

        return await self._process_factory(target, port, on_exit)

    async def _create_client(self, target: ConnectorTarget, process: ProcessHandle | None, port: int | None) -> ClientHandle:
        if self._client_factory is None:
            raise RuntimeError("连接器缺少 MCP Client 工厂")
        return await self._client_factory(target, process, port)

    async def _cleanup_failed_attempt(self, entry: _RuntimeEntry, port: int | None) -> None:
        await self._preserve_client_logs(entry)
        if entry.client is not None:
            await entry.client.close()
            entry.client = None
        if entry.process is not None:
            await entry.process.terminate()
            entry.process = None
        await self._release_port(port)

    async def _release_port(self, port: int | None) -> None:
        if port is not None and self._port_allocator is not None:
            await self._port_allocator.release(port)

    def _fail(self, entry: _RuntimeEntry, target: ConnectorTarget, error: Exception) -> ConnectorRuntimeView:
        entry.status = "connection-failed" if target.source == "remote" else "start-failed"
        message = str(error)
        if entry.logs:
            message = f"{message}\n" + "\n".join(entry.logs[-5:])
        entry.last_error = message
        entry.tools = {}
        return self._view(entry)

    def _view(self, entry: _RuntimeEntry) -> ConnectorRuntimeView:
        return ConnectorRuntimeView(
            connector_id=entry.target.id,
            status=entry.status,  # type: ignore[arg-type]
            pid=entry.process.pid if entry.process is not None else None,
            port=entry.port,
            tool_count=len(entry.tools),
            started_at=entry.started_at,
            last_health_at=entry.last_health_at,
            last_error=entry.last_error,
        )

    @staticmethod
    def _missing_target(connector_id: str) -> ConnectorTarget:
        return ConnectorTarget(
            id=connector_id,
            name=connector_id,
            source="remote",
            transport="streamable-http",
            url="http://127.0.0.1",
        )
