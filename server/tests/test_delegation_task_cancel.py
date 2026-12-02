from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from agent_workbench.config import Settings


def make_task(status):
    return SimpleNamespace(
        id=uuid4(), status=status, error_message=None, completed_at=None
    )


class FakeSession:
    def __init__(self, tasks_by_id):
        self.get = AsyncMock(side_effect=lambda _model, key: tasks_by_id.get(key))
        self.add = AsyncMock()
        self.flush = AsyncMock()
        self.commit = AsyncMock()

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


def make_session(tasks_by_id):
    return FakeSession(tasks_by_id)


@pytest.fixture
def manager():
    from agent_workbench.agent.service import RunManager

    return RunManager(Settings())


async def test_cancel_parent_run_finalizes_open_delegation_tasks(manager, monkeypatch):
    running = make_task("running")
    pending = make_task("pending")
    finished = make_task("succeeded")
    finished.finished_at = datetime.now(UTC)
    monkeypatch.setattr(
        "agent_workbench.agent.service.SessionLocal",
        lambda: make_session({running.id: running, pending.id: pending, finished.id: finished}),
    )

    parent_id = uuid4()
    manager.orchestrators[parent_id] = SimpleNamespace(cancel=AsyncMock())
    manager.delegation_task_ids[parent_id] = {
        "task-1": running.id,
        "task-2": pending.id,
        "task-3": finished.id,
    }

    await manager.cancel(parent_id)

    manager.orchestrators[parent_id].cancel.assert_awaited_once()
    assert running.status == "cancelled"
    assert running.completed_at is not None
    assert pending.status == "cancelled"
    assert pending.completed_at is not None
    assert finished.status == "succeeded"
    assert finished.completed_at is None


async def test_cancel_parent_run_publishes_parent_terminal_event(manager, monkeypatch):
    parent_id = uuid4()
    orchestrator = SimpleNamespace(cancel=AsyncMock())
    manager.orchestrators[parent_id] = orchestrator
    publish = AsyncMock()
    monkeypatch.setattr(manager, "_publish_orchestration_event", publish)

    await manager.cancel(parent_id)

    publish.assert_awaited_once_with(
        parent_id,
        "run.cancelled",
        {"reason": "user_cancelled"},
    )


async def test_cancel_child_run_finalizes_only_its_delegation_task(manager, monkeypatch):
    task = make_task("running")
    sibling = make_task("running")
    monkeypatch.setattr(
        "agent_workbench.agent.service.SessionLocal",
        lambda: make_session({task.id: task, sibling.id: sibling}),
    )

    parent_id = uuid4()
    child_id = uuid4()
    manager.parent_by_child[child_id] = parent_id
    manager.task_by_child[child_id] = "task-1"
    manager.delegation_task_by_child[child_id] = task.id
    manager.delegation_task_ids[parent_id] = {"task-1": task.id, "task-2": sibling.id}
    manager.runners[child_id] = SimpleNamespace(cancel=AsyncMock())
    manager.orchestrators[parent_id] = SimpleNamespace(cancel=AsyncMock())

    await manager.cancel(child_id)

    manager.runners[child_id].cancel.assert_awaited_once_with(child_id)
    manager.orchestrators[parent_id].cancel.assert_not_awaited()
    assert task.status == "cancelled"
    assert task.completed_at is not None
    assert sibling.status == "running"
    assert sibling.completed_at is None


async def test_partial_failure_marks_unscheduled_delegation_tasks_failed(manager, monkeypatch):
    unscheduled = make_task("waiting_for_dependencies")
    cancelled = make_task("cancelled")
    finished = make_task("succeeded")
    monkeypatch.setattr(
        "agent_workbench.agent.service.SessionLocal",
        lambda: make_session({
            unscheduled.id: unscheduled,
            cancelled.id: cancelled,
            finished.id: finished,
        }),
    )
    publish = AsyncMock()
    monkeypatch.setattr(manager, "_publish_orchestration_event", publish)

    parent_id = uuid4()
    manager.delegation_task_ids[parent_id] = {
        "t1": cancelled.id,
        "t2": finished.id,
        "t3": unscheduled.id,
    }

    await manager._handle_orchestration_event(
        parent_id,
        "orchestration.partial_failure",
        {"failures": {"t1": "子任务已取消", "t3": "依赖任务失败或无法调度"}},
    )

    assert unscheduled.status == "failed"
    assert unscheduled.error_message == "依赖任务失败或无法调度"
    assert unscheduled.completed_at is not None
    assert cancelled.status == "cancelled"
    assert finished.status == "succeeded"
    publish.assert_awaited_once_with(
        parent_id,
        "orchestration.partial_failure",
        {"failures": {"t1": "子任务已取消", "t3": "依赖任务失败或无法调度"}},
    )
