import asyncio
from uuid import uuid4

from agent_workbench.config import Settings


def make_manager():
    from agent_workbench.agent.service import RunManager

    return RunManager(Settings())


def test_child_progress_is_projected_to_parent_with_task_identity(monkeypatch):
    async def scenario():
        manager = make_manager()
        parent_id = uuid4()
        child_id = uuid4()
        manager.parent_by_child[child_id] = parent_id
        manager.task_by_child[child_id] = "task-1"
        projected = []

        async def publish(run_id, event_type, payload):
            projected.append((run_id, event_type, payload))

        monkeypatch.setattr(manager, "_publish_orchestration_event", publish)

        await manager._forward_runner_event(child_id, "agent.progress", {
            "stage": "tool",
            "status": "running",
            "title": "正在读取文件",
            "summary": "检查 server/src/agent_workbench",
            "tool": "workspace.read",
            "duration_ms": 1200,
            "arguments": {"path": "secret.txt"},
            "messages": [{"role": "user", "content": "private"}],
        })

        assert projected == [(parent_id, "child_run.progress", {
            "task_id": "task-1",
            "child_run_id": str(child_id),
            "stage": "tool",
            "status": "running",
            "title": "正在读取文件",
            "summary": "检查 server/src/agent_workbench",
            "tool": "workspace.read",
            "tool_count": 0,
            "duration_ms": 1200,
        })]

    asyncio.run(scenario())


def test_child_tool_events_increment_projected_tool_count(monkeypatch):
    async def scenario():
        manager = make_manager()
        parent_id = uuid4()
        child_id = uuid4()
        manager.parent_by_child[child_id] = parent_id
        manager.task_by_child[child_id] = "task-1"
        projected = []

        async def publish(run_id, event_type, payload):
            projected.append((run_id, event_type, payload))

        monkeypatch.setattr(manager, "_publish_orchestration_event", publish)
        await manager._forward_runner_event(child_id, "tool.started", {"tool": "workspace.read"})
        await manager._forward_runner_event(child_id, "tool.succeeded", {"tool": "workspace.read"})

        assert projected[-1][2]["tool_count"] == 1
        assert projected[-1][2]["title"] == "工具调用完成"

    asyncio.run(scenario())


def test_unmatched_child_progress_is_not_projected(monkeypatch):
    async def scenario():
        manager = make_manager()
        projected = []

        async def publish(*args):
            projected.append(args)

        monkeypatch.setattr(manager, "_publish_orchestration_event", publish)

        await manager._forward_runner_event(uuid4(), "agent.progress", {
            "stage": "analysis",
            "status": "running",
            "title": "分析中",
            "summary": "",
        })

        assert projected == []

    asyncio.run(scenario())
