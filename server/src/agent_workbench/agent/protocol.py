from __future__ import annotations

import asyncio
from typing import Any

from agent_workbench.workspace_tools.protocol import ToolRequest, ToolResult


class RequestRegistry:
    def __init__(self) -> None:
        self._requests: set[str] = set()

    def register(self, request_id: str, tool: str) -> bool:
        del tool
        if request_id in self._requests:
            return False
        self._requests.add(request_id)
        return True


DISCONNECT_GRACE_SECONDS = 15.0


class ToolChannel:
    def __init__(self, disconnect_grace: float = DISCONNECT_GRACE_SECONDS) -> None:
        self._socket: Any | None = None
        self._pending: dict[str, asyncio.Future[ToolResult]] = {}
        self._registry = RequestRegistry()
        self._disconnect_grace = disconnect_grace
        self._grace_tasks: dict[str, asyncio.Task[None]] = {}

    def attach(self, socket: Any) -> None:
        self._socket = socket
        for task in self._grace_tasks.values():
            if not task.done():
                task.cancel()
        self._grace_tasks.clear()

    def detach(self, socket: Any) -> None:
        if self._socket is not socket:
            return
        self._socket = None
        self._schedule_grace_expiry()

    def _schedule_grace_expiry(self) -> None:
        if not self._pending:
            return
        if self._disconnect_grace <= 0:
            self._fail_pending()
            return
        loop = asyncio.get_running_loop()
        for request_id, future in list(self._pending.items()):
            if future.done() or request_id in self._grace_tasks:
                continue
            self._grace_tasks[request_id] = loop.create_task(
                self._fail_after_grace(request_id, future)
            )

    async def _fail_after_grace(
        self, request_id: str, future: asyncio.Future[ToolResult]
    ) -> None:
        try:
            await asyncio.sleep(self._disconnect_grace)
        finally:
            self._grace_tasks.pop(request_id, None)
        if not future.done():
            future.set_result(self._disconnected_result(request_id))

    def _fail_pending(self) -> None:
        for request_id, future in list(self._pending.items()):
            if not future.done():
                future.set_result(self._disconnected_result(request_id))
        self._pending.clear()

    @staticmethod
    def _disconnected_result(request_id: str) -> ToolResult:
        return ToolResult(
            request_id=request_id,
            success=False,
            status="waiting_for_client",
            error_code="CLIENT_DISCONNECTED",
            error_message="Electron 客户端已断开",
        )

    async def request(self, request: ToolRequest, timeout: float = 120.0) -> ToolResult:
        if self._socket is None:
            return ToolResult(
                request_id=request.request_id,
                success=False,
                status="waiting_for_client",
                error_code="CLIENT_DISCONNECTED",
                error_message="没有已连接的 Electron 客户端",
            )
        if not self._registry.register(request.request_id, request.tool):
            return ToolResult(
                request_id=request.request_id,
                success=False,
                status="failed",
                error_code="DUPLICATE_REQUEST",
                error_message="重复的工作区操作请求",
            )
        loop = asyncio.get_running_loop()
        future: asyncio.Future[ToolResult] = loop.create_future()
        self._pending[request.request_id] = future
        try:
            await self._socket.send_json(request.model_dump(mode="json"))
            return await asyncio.wait_for(future, timeout=timeout)
        except asyncio.TimeoutError:
            return ToolResult(
                request_id=request.request_id,
                success=False,
                status="waiting_for_client",
                error_code="TOOL_TIMEOUT",
                error_message="工作区工具响应超时",
            )
        finally:
            self._pending.pop(request.request_id, None)
            grace_task = self._grace_tasks.pop(request.request_id, None)
            if grace_task is not None and not grace_task.done():
                grace_task.cancel()

    def resolve(self, result: ToolResult) -> bool:
        future = self._pending.get(result.request_id)
        if future is None or future.done():
            return False
        future.set_result(result)
        return True


tool_channel = ToolChannel()

