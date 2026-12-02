from uuid import UUID

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy.ext.asyncio import AsyncSession

from agent_workbench.agent.protocol import tool_channel
from agent_workbench.auth import get_current_user_from_token
from agent_workbench.db import SessionLocal
from agent_workbench.workspace_tools.protocol import ToolResult
from agent_workbench.workspace_tools.security import validate_relative_path
from agent_workbench.repositories import get_workspace_for_user


router = APIRouter(tags=["工作区工具通道"])


@router.websocket("/api/ws/tools")
async def tools_socket(websocket: WebSocket) -> None:
    token = websocket.query_params.get("token")
    workspace_id_text = websocket.query_params.get("workspace_id")
    if not token or not workspace_id_text:
        await websocket.close(code=4401, reason="缺少认证信息")
        return
    try:
        workspace_id = UUID(workspace_id_text)
    except ValueError:
        await websocket.close(code=4400, reason="工作区标识无效")
        return

    async with SessionLocal() as db:
        try:
            user = await get_current_user_from_token(db, token)
            if await get_workspace_for_user(db, user.id, workspace_id) is None:
                await websocket.close(code=4404, reason="工作区不存在")
                return
        except Exception:
            await websocket.close(code=4401, reason="登录已失效")
            return

    await websocket.accept()
    tool_channel.attach(websocket)
    await websocket.send_json({"type": "auth.accepted", "workspace_id": str(workspace_id)})
    try:
        while True:
            message = await websocket.receive_json()
            if message.get("type") == "tool.result":
                result = ToolResult.model_validate(message)
                try:
                    validate_relative_path(result.data.get("path", "."))
                except ValueError:
                    await websocket.send_json(
                        {
                            "type": "error",
                            "code": "INVALID_RELATIVE_PATH",
                            "message": "路径必须是工作区内的相对路径",
                        }
                    )
                    continue
                tool_channel.resolve(result)
            elif message.get("type") == "run.cancel":
                continue
            elif message.get("type") == "ping":
                await websocket.send_json({"type": "pong"})
    except WebSocketDisconnect:
        tool_channel.detach(websocket)

