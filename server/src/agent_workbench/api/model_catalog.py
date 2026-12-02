from fastapi import APIRouter

from agent_workbench.model_catalog import load_model_catalog


router = APIRouter(tags=["模型"])


@router.get("/api/models/catalog")
async def model_catalog() -> dict[str, list[dict[str, object]]]:
    return {"providers": load_model_catalog()}
