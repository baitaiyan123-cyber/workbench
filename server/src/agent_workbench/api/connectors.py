from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from agent_workbench.auth import CurrentUser
from agent_workbench.connectors.models import ConnectorRuntimeView, ConnectorTarget


class ConnectorLogsResponse(BaseModel):
    connector_id: str
    logs: list[str]


router = APIRouter(prefix="/api/connectors", tags=["连接器"])


def get_runtime(request: Request):
    return request.app.state.connector_runtime


@router.get("/runtime", response_model=list[ConnectorRuntimeView])
async def get_runtime_status(current_user: CurrentUser, request: Request) -> list[ConnectorRuntimeView]:
    del current_user
    return await get_runtime(request).status()


@router.post("/runtime/start", response_model=ConnectorRuntimeView)
async def start_runtime(
    target: ConnectorTarget,
    current_user: CurrentUser,
    request: Request,
) -> ConnectorRuntimeView:
    del current_user
    return await get_runtime(request).start(target)


@router.post("/runtime/stop/{connector_id}", response_model=ConnectorRuntimeView)
async def stop_runtime(
    connector_id: str,
    current_user: CurrentUser,
    request: Request,
) -> ConnectorRuntimeView:
    del current_user
    runtime = get_runtime(request)
    known = getattr(runtime, "known", None)
    if callable(known) and not await known(connector_id):
        raise HTTPException(status_code=404, detail="连接器运行实例不存在")
    return await runtime.stop(connector_id)


@router.get("/runtime/{connector_id}/logs", response_model=ConnectorLogsResponse)
async def get_runtime_logs(
    connector_id: str,
    current_user: CurrentUser,
    request: Request,
) -> ConnectorLogsResponse:
    del current_user
    return ConnectorLogsResponse(connector_id=connector_id, logs=await get_runtime(request).logs(connector_id))


@router.post("/runtime/shutdown", status_code=204)
async def shutdown_runtime(current_user: CurrentUser, request: Request) -> None:
    del current_user
    await get_runtime(request).close_all()
