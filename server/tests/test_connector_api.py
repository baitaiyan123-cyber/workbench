from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest

from agent_workbench.app import app
from agent_workbench.auth import get_current_user
from agent_workbench.connectors.models import ConnectorRuntimeView


@pytest.fixture
def auth_user():
    return SimpleNamespace(id=uuid4(), email="connector@example.com")


@pytest.fixture
async def api_client(auth_user):
    runtime = SimpleNamespace(
        status=AsyncMock(return_value=[]),
        start=AsyncMock(
            return_value=ConnectorRuntimeView(
                connector_id="local-1", status="running", tool_count=2
            )
        ),
        stop=AsyncMock(
            return_value=ConnectorRuntimeView(connector_id="local-1", status="closed")
        ),
        logs=AsyncMock(return_value=["token=[REDACTED]"]),
        close_all=AsyncMock(),
    )
    app.state.connector_runtime = runtime
    app.dependency_overrides[get_current_user] = lambda: auth_user
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client, runtime
    app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_runtime_start_requires_session_and_returns_view(api_client):
    client, runtime = api_client
    response = await client.post(
        "/api/connectors/runtime/start",
        json={
            "id": "local-1",
            "name": "DeepSeek",
            "source": "package",
            "transport": "stdio",
            "command": "node",
            "args": ["dist/index.js"],
            "cwd": "/tmp/deepseek",
            "env": {},
        },
    )

    assert response.status_code == 200
    assert response.json()["connector_id"] == "local-1"
    assert runtime.start.await_args.args[0].id == "local-1"


@pytest.mark.asyncio
async def test_runtime_stop_returns_closed_view(api_client):
    client, runtime = api_client
    response = await client.post("/api/connectors/runtime/stop/local-1")

    assert response.status_code == 200
    assert response.json()["status"] == "closed"
    runtime.stop.assert_awaited_once_with("local-1")


@pytest.mark.asyncio
async def test_runtime_logs_are_returned_without_secret_fields(api_client):
    client, runtime = api_client
    response = await client.get("/api/connectors/runtime/local-1/logs")

    assert response.status_code == 200
    assert response.json() == {"connector_id": "local-1", "logs": ["token=[REDACTED]"]}
    runtime.logs.assert_awaited_once_with("local-1")
