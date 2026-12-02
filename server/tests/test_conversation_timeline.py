from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4


def make_event(event_type, payload, sequence=1):
    return SimpleNamespace(event_type=event_type, payload_json=payload, sequence=sequence)


def test_conversation_timeline_restores_recent_child_progress(monkeypatch):
    import asyncio

    from agent_workbench import repositories

    parent_id = uuid4()
    child_id = uuid4()
    conversation_id = uuid4()
    task = SimpleNamespace(
        id=uuid4(),
        parent_run_id=parent_id,
        child_run_id=child_id,
        title="检查项目结构",
        instruction="只读检查",
        role="explorer",
        status="running",
        priority=0,
        depends_on=[],
        error_message=None,
        created_at=None,
        started_at=None,
        completed_at=None,
    )
    parent = SimpleNamespace(
        id=parent_id,
        parent_run_id=None,
        conversation_id=conversation_id,
        role="parent",
        depth=0,
        status="running",
        created_at=None,
        finished_at=None,
    )
    child = SimpleNamespace(
        id=child_id,
        parent_run_id=parent_id,
        conversation_id=conversation_id,
        role="explorer",
        depth=1,
        status="running",
        created_at=None,
        finished_at=None,
    )
    child_events = [
        make_event(
            "agent.progress",
            {
                "stage": "tool",
                "status": "running",
                "title": f"步骤 {index}",
                "summary": f"摘要 {index}",
                "tool": "workspace.read",
            },
            sequence=index,
        )
        for index in range(1, 5)
    ]

    class FakeResult:
        def scalars(self):
            return [parent, child]

    class FakeDb:
        async def execute(self, _query):
            return FakeResult()

    async def list_events(_db, run_id, after=0):
        return child_events if run_id == child_id else []

    async def list_tasks(_db, run_id):
        return [task] if run_id == parent_id else []

    async def list_reports(_db, child_ids):
        return []

    monkeypatch.setattr(repositories, "list_events", list_events)
    monkeypatch.setattr(repositories, "list_delegation_tasks", list_tasks)
    monkeypatch.setattr(repositories, "list_agent_reports", list_reports)

    timeline = asyncio.run(repositories.list_conversation_timeline(FakeDb(), conversation_id))
    collaboration = next(item for item in timeline if item["run_id"] == str(parent_id))["collaboration"]
    restored_task = collaboration["tasks"][0]

    assert restored_task["tool_count"] == 4
    assert [item["title"] for item in restored_task["recent_progress"]] == [
        "步骤 2", "步骤 3", "步骤 4"
    ]
    assert restored_task["latest_progress"]["title"] == "步骤 4"


def test_assemble_timeline_collects_progress_reasoning_and_content():
    from agent_workbench.repositories import assemble_run_timeline

    run = SimpleNamespace(id=uuid4(), status="succeeded")
    events = [
        make_event(
            "agent.progress",
            {
                "stage": "analysis",
                "status": "running",
                "title": "正在分析任务",
                "summary": "判断下一步动作",
                "step_id": "step-1",
            },
        ),
        make_event("assistant.reasoning.delta", {"content": "先搜索 ", "step_id": "step-1"}),
        make_event("assistant.reasoning.delta", {"content": "再整理", "step_id": "step-1"}),
        make_event(
            "agent.progress",
            {
                "stage": "analysis",
                "status": "succeeded",
                "title": "已确定需要联网检索",
                "summary": "准备调用搜索工具",
                "tool": "web_search",
                "request_id": "req-1",
                "step_id": "step-1",
            },
        ),
        make_event(
            "run.completed",
            {"parts": [{"type": "markdown", "content": "最终回答"}]},
        ),
    ]

    timeline = assemble_run_timeline(run, events)

    assert timeline["run_id"] == str(run.id)
    assert timeline["status"] == "succeeded"
    assert timeline["parts"] == [{"type": "markdown", "content": "最终回答"}]
    assert timeline["reasoning"] == {"step-1": "先搜索 再整理"}
    assert [item["title"] for item in timeline["progress"]] == [
        "正在分析任务",
        "已确定需要联网检索",
    ]
    assert timeline["progress"][1]["request_id"] == "req-1"
    assert timeline["progress"][1]["step_id"] == "step-1"


def test_assemble_timeline_rebuilds_partial_reply_for_failed_run():
    from agent_workbench.repositories import assemble_run_timeline

    run = SimpleNamespace(id=uuid4(), status="failed")
    events = [
        make_event("assistant.reasoning.delta", {"content": "思考中", "step_id": "step-1"}),
        make_event("assistant.delta", {"content": "已经生成的"}),
        make_event("assistant.delta", {"content": "部分内容"}),
        make_event("run.failed", {"error": "思考模式未回传 reasoning_content"}),
    ]

    timeline = assemble_run_timeline(run, events)

    assert timeline["parts"] == [{"type": "markdown", "content": "已经生成的部分内容"}]
    assert timeline["reasoning"] == {"step-1": "思考中"}
    assert timeline["status"] == "failed"


def test_assemble_timeline_keeps_command_execution_fields():
    from agent_workbench.repositories import assemble_run_timeline

    run = SimpleNamespace(id=uuid4(), status="succeeded")
    events = [
        make_event(
            "agent.progress",
            {
                "stage": "command",
                "status": "running",
                "title": "执行命令",
                "summary": "npm test",
                "command": "npm test",
                "cwd": ".",
            },
        ),
        make_event(
            "agent.progress",
            {
                "stage": "command",
                "status": "succeeded",
                "title": "命令执行完成",
                "summary": "退出码 0",
                "command": "npm test",
                "exit_code": 0,
                "output": "ok\n",
            },
        ),
    ]

    timeline = assemble_run_timeline(run, events)

    assert timeline["progress"][1]["command"] == "npm test"
    assert timeline["progress"][1]["exit_code"] == 0
    assert timeline["progress"][1]["output"] == "ok\n"


def test_timeline_preserves_source_metadata_and_error_fields():
    from agent_workbench.repositories import assemble_run_timeline

    run = SimpleNamespace(id=uuid4(), status="failed")
    events = [
        make_event(
            "agent.progress",
            {
                "stage": "mcp",
                "status": "failed",
                "title": "MCP 调用失败",
                "summary": "返回数据过大",
                "source": "mcp",
                "connector_id": "mcp-1",
                "connector_name": "lanhu-mcp",
                "transport": "streamable-http",
                "tool": "analyze_design",
                "duration_ms": 8420,
                "error_code": "MCP_SSE_EVENT_TOO_LARGE",
                "retryable": False,
            },
        )
    ]

    item = assemble_run_timeline(run, events)["progress"][0]

    assert item["source"] == "mcp"
    assert item["connector_id"] == "mcp-1"
    assert item["connector_name"] == "lanhu-mcp"
    assert item["transport"] == "streamable-http"
    assert item["tool"] == "analyze_design"
    assert item["duration_ms"] == 8420
    assert item["error_code"] == "MCP_SSE_EVENT_TOO_LARGE"
    assert item["retryable"] is False
    assert item["stage"] == "mcp"
    assert item["title"] == "MCP 调用失败"


def test_assemble_timeline_reports_run_duration():
    from agent_workbench.repositories import assemble_run_timeline

    started = datetime(2026, 11, 23, 10, 0, 0, tzinfo=UTC)
    finished = started + timedelta(seconds=4, milliseconds=250)
    run = SimpleNamespace(
        id=uuid4(), status="succeeded", created_at=started, finished_at=finished
    )
    events = [make_event("run.completed", {"content": "完成"})]

    timeline = assemble_run_timeline(run, events)

    assert timeline["duration_ms"] == 4250


def test_assemble_timeline_without_finish_reports_no_duration():
    from agent_workbench.repositories import assemble_run_timeline

    started = datetime(2026, 11, 23, 10, 0, 0, tzinfo=UTC)
    run = SimpleNamespace(
        id=uuid4(), status="running", created_at=started, finished_at=None
    )

    timeline = assemble_run_timeline(run, [])

    assert timeline["duration_ms"] is None


def test_finalize_run_stamps_finished_at_for_completed_run():
    from agent_workbench.repositories import finalize_run

    run = SimpleNamespace(status="running", error_message=None, finished_at=None)

    finalize_run(run, "succeeded")

    assert run.status == "succeeded"
    assert run.finished_at is not None


def test_finalize_run_records_failure_details():
    from agent_workbench.repositories import finalize_run

    run = SimpleNamespace(status="running", error_message=None, finished_at=None)

    finalize_run(run, "failed", error_message="boom")

    assert run.status == "failed"
    assert run.error_message == "boom"
    assert run.finished_at is not None


def test_assemble_timeline_wraps_string_content_event():
    from agent_workbench.repositories import assemble_run_timeline

    run = SimpleNamespace(id=uuid4(), status="succeeded")
    events = [make_event("run.completed", {"content": "字符串回答"})]

    timeline = assemble_run_timeline(run, events)

    assert timeline["parts"] == [{"type": "markdown", "content": "字符串回答"}]


def test_assemble_timeline_without_text_has_empty_parts():
    from agent_workbench.repositories import assemble_run_timeline

    run = SimpleNamespace(id=uuid4(), status="failed")
    events = [make_event("run.failed", {"error": "boom"})]

    timeline = assemble_run_timeline(run, events)

    assert timeline["parts"] == []
