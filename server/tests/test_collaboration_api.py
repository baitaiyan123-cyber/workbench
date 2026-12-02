from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpx
import pytest

from agent_workbench.app import app
from agent_workbench.auth import get_current_user
from agent_workbench.db import get_db
from agent_workbench.models import AgentRun


def make_run(user_id, **overrides):
    now = datetime.now(UTC)
    fields = dict(
        id=uuid4(),
        user_id=user_id,
        conversation_id=uuid4(),
        status="running",
        model_name="mimo-v2.6-flash",
        role="parent",
        depth=0,
        created_at=now,
        updated_at=now,
    )
    fields.update(overrides)
    return AgentRun(**fields)


def make_db(result):
    db = AsyncMock()
    db.execute = AsyncMock(return_value=result)
    return db


def make_plan_db(run):
    run_result = MagicMock()
    run_result.scalar_one_or_none.return_value = run
    runs_result = MagicMock()
    runs_result.scalars.return_value = [run]
    tasks_result = MagicMock()
    tasks_result.scalars.return_value = []
    db = AsyncMock()
    db.execute = AsyncMock(side_effect=[run_result, runs_result, tasks_result])
    return db


@pytest.fixture
def auth_user():
    return SimpleNamespace(id=uuid4(), email="collab@example.com")


@pytest.fixture
async def api_client(auth_user):
    run_manager = SimpleNamespace(confirm=AsyncMock(), retry=AsyncMock())
    app.state.run_manager = run_manager
    app.dependency_overrides[get_current_user] = lambda: auth_user
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client, run_manager
    app.dependency_overrides.clear()


async def test_decide_collaboration_returns_404_for_missing_run(api_client, auth_user):
    client, run_manager = api_client
    result = MagicMock()
    result.scalar_one_or_none.return_value = None
    app.dependency_overrides[get_db] = lambda: make_db(result)

    response = await client.post(
        f"/api/runs/{uuid4()}/collaboration/decision", json={"accepted": True}
    )

    assert response.status_code == 404
    run_manager.confirm.assert_not_awaited()


async def test_decide_collaboration_confirms_accepted_run(api_client, auth_user):
    client, run_manager = api_client
    run = make_run(auth_user.id)
    result = MagicMock()
    result.scalar_one_or_none.return_value = run
    app.dependency_overrides[get_db] = lambda: make_db(result)

    response = await client.post(
        f"/api/runs/{run.id}/collaboration/decision", json={"accepted": True}
    )

    assert response.status_code == 200
    assert response.json()["id"] == str(run.id)
    run_manager.confirm.assert_awaited_once_with(run.id, True)


async def test_get_collaboration_returns_plan_for_parent_run(api_client, auth_user):
    client, _ = api_client
    run = make_run(auth_user.id)
    app.dependency_overrides[get_db] = lambda: make_plan_db(run)

    response = await client.get(f"/api/runs/{run.id}/collaboration")

    assert response.status_code == 200
    body = response.json()
    assert body["parent_run_id"] == str(run.id)
    assert body["status"] == "running"
    assert body["tasks"] == []
    assert body["reports"] == []


async def test_retry_collaboration_task_returns_plan(api_client, auth_user):
    client, run_manager = api_client
    run = make_run(auth_user.id)
    app.dependency_overrides[get_db] = lambda: make_plan_db(run)

    response = await client.post(f"/api/runs/{run.id}/collaboration/tasks/task-1/retry")

    assert response.status_code == 200
    run_manager.retry.assert_awaited_once_with(run.id, "task-1")
