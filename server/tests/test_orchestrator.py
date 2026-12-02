import asyncio


def test_orchestrator_waits_for_plan_confirmation_before_children():
    from agent_workbench.agent.collaboration import parse_delegation_plan
    from agent_workbench.agent.orchestrator import OrchestrationRunner

    events: list[str] = []
    children: list[str] = []

    async def planner():
        return parse_delegation_plan({
            "split": True,
            "tasks": [
                {"id": "a", "title": "a", "role": "explorer", "instruction": "a"},
                {"id": "b", "title": "b", "role": "reviewer", "instruction": "b"},
            ],
        })

    async def child(task):
        children.append(task.id)
        return {"summary": task.id, "findings": [], "recommendations": [], "artifacts": [], "confidence": 1}

    async def parent(digest):
        events.append(f"parent:{digest}")

    async def emit(name, _payload):
        events.append(name)

    async def scenario():
        runner = OrchestrationRunner(
            planner=planner,
            child_runner=child,
            parent_runner=parent,
            emit=emit,
            content="inspect",
        )
        await runner.start()
        assert runner.status == "waiting_for_approval"
        assert children == []
        await runner.confirm(True)
        assert sorted(children) == ["a", "b"]
        assert runner.status == "succeeded"
        assert "orchestration.plan_created" in events
        assert "orchestration.completed" in events

    asyncio.run(scenario())


def test_orchestrator_runs_three_children_in_parallel_and_reports_partial_failure():
    from agent_workbench.agent.collaboration import parse_delegation_plan
    from agent_workbench.agent.orchestrator import OrchestrationRunner

    active = 0
    peak = 0
    events: list[str] = []

    async def planner():
        return parse_delegation_plan({
            "split": True,
            "tasks": [
                {"id": str(index), "title": str(index), "role": "explorer", "instruction": "read"}
                for index in range(4)
            ],
        })

    async def child(task):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0)
        active -= 1
        if task.id == "1":
            raise RuntimeError("child failed")
        return {"summary": task.id, "findings": [], "recommendations": [], "artifacts": [], "confidence": 0.5}

    async def parent(_digest):
        return None

    async def emit(name, _payload):
        events.append(name)

    async def scenario():
        runner = OrchestrationRunner(
            planner=planner,
            child_runner=child,
            parent_runner=parent,
            emit=emit,
            content="inspect",
            max_concurrency=3,
        )
        await runner.start()
        await runner.confirm(True)
        assert peak == 3
        assert runner.status == "succeeded"
        assert "orchestration.partial_failure" in events

    asyncio.run(scenario())


def test_orchestrator_can_retry_a_failed_read_only_task():
    from agent_workbench.agent.collaboration import parse_delegation_plan
    from agent_workbench.agent.orchestrator import OrchestrationRunner

    attempts = 0

    async def planner():
        return parse_delegation_plan({
            "split": True,
            "tasks": [
                {"id": "a", "title": "a", "role": "explorer", "instruction": "read"},
                {"id": "b", "title": "b", "role": "reviewer", "instruction": "review"},
            ],
        })

    async def child(task):
        nonlocal attempts
        if task.id == "a":
            attempts += 1
            if attempts == 1:
                raise RuntimeError("temporary failure")
        return {"summary": task.id, "findings": [], "recommendations": [], "artifacts": [], "confidence": 1}

    async def parent(_digest):
        return None

    async def emit(_name, _payload):
        return None

    async def scenario():
        runner = OrchestrationRunner(
            planner=planner,
            child_runner=child,
            parent_runner=parent,
            emit=emit,
            content="inspect",
        )
        await runner.start()
        await runner.confirm(True)
        assert "a" in runner.failures
        await runner.retry("a")
        assert "a" not in runner.failures
        assert any(report.summary == "a" for report in runner.reports)

    asyncio.run(scenario())


def test_orchestrator_can_retry_a_failed_implementer_task():
    from agent_workbench.agent.collaboration import parse_delegation_plan
    from agent_workbench.agent.orchestrator import OrchestrationRunner

    attempts = 0

    async def planner():
        return parse_delegation_plan({
            "split": True,
            "tasks": [
                {"id": "a", "title": "a", "role": "implementer", "instruction": "write"},
                {"id": "b", "title": "b", "role": "explorer", "instruction": "read"},
            ],
        })

    async def child(task):
        nonlocal attempts
        if task.id == "a":
            attempts += 1
            if attempts == 1:
                raise RuntimeError("模型连接中断,本轮未完成,请重试")
        return {"summary": task.id, "findings": [], "recommendations": [], "artifacts": [], "confidence": 1}

    async def parent(_digest):
        return None

    async def emit(_name, _payload):
        return None

    async def scenario():
        runner = OrchestrationRunner(
            planner=planner,
            child_runner=child,
            parent_runner=parent,
            emit=emit,
            content="write two files",
        )
        await runner.start()
        await runner.confirm(True)
        assert "a" in runner.failures
        await runner.retry("a")
        assert "a" not in runner.failures
        assert any(report.summary == "a" for report in runner.reports)

    asyncio.run(scenario())
