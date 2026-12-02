from fastapi import APIRouter

from agent_workbench.auth import CurrentUser, DbSession
from agent_workbench.repositories import list_workspaces, upsert_workspace
from agent_workbench.schemas import WorkspaceCreateRequest, WorkspaceResponse


router = APIRouter(prefix="/api/workspaces", tags=["工作区"])


@router.get("", response_model=list[WorkspaceResponse])
async def get_workspaces(current_user: CurrentUser, db: DbSession) -> list[WorkspaceResponse]:
    return [WorkspaceResponse.model_validate(item) for item in await list_workspaces(db, current_user.id)]


@router.post("", response_model=WorkspaceResponse)
async def save_workspace(
    payload: WorkspaceCreateRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> WorkspaceResponse:
    workspace = await upsert_workspace(
        db,
        current_user.id,
        payload.workspace_id,
        payload.display_name,
        payload.local_root_alias,
        payload.root_fingerprint,
    )
    await db.commit()
    return WorkspaceResponse.model_validate(workspace)

