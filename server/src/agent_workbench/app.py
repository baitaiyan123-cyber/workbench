from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from agent_workbench.agent.service import RunManager
from agent_workbench.api import auth, connectors, conversations, health, model_catalog, workspaces, ws
from agent_workbench.api.stream import router as stream_router
from agent_workbench.config import load_settings
from agent_workbench.connectors.runtime import create_default_runtime_manager
from agent_workbench.db import close_db, engine, ensure_schema, SessionLocal


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = load_settings()
    async with SessionLocal() as db:
        await ensure_schema(db)
    app.state.connector_runtime = create_default_runtime_manager(settings)
    app.state.run_manager = RunManager(settings, connector_runtime=app.state.connector_runtime)
    app.state.run_manager.mcp_result_store.ensure_bucket()
    app.state.session_factory = SessionLocal
    yield
    await app.state.connector_runtime.close_all()
    await close_db()


# settings = load_settings()
app = FastAPI(title="Agent Workbench", version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(health.router)
app.include_router(model_catalog.router)
app.include_router(auth.router)
app.include_router(connectors.router)
app.include_router(workspaces.router)
app.include_router(conversations.router)
app.include_router(stream_router)
app.include_router(ws.router)
