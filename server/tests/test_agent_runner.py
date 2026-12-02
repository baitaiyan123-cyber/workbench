import asyncio
from dataclasses import dataclass
from types import SimpleNamespace
from uuid import uuid4


@dataclass
class FakeMessage:
    tool_calls: list[dict] | None = None
    content: str = ""


class FakeModel:
    def __init__(self):
        self.calls = 0

    async def ainvoke(self, messages):
        del messages
        self.calls += 1
        if self.calls == 1:
            return FakeMessage(tool_calls=[{"name": "workspace_read", "args": {"path": "src/main.py"}}])
        return FakeMessage(content="工作区读取完成")


class FakeChannel:
    async def request(self, request):
        del request
        return None


@dataclass
class ChatOnlyMessage:
    tool_calls: list[dict] | None = None
    content: str = "这是普通聊天回复"


class ChatOnlyModel:
    async def ainvoke(self, messages):
        del messages
        return ChatOnlyMessage()


class HistoryCaptureModel:
    def __init__(self):
        self.messages = None

    async def ainvoke(self, messages):
        self.messages = messages
        return ChatOnlyMessage()


class StreamingModel:
    async def astream(self, messages):
        del messages
        yield FakeMessage(content="第一段")
        yield FakeMessage(content="第二段")


class BlockingChatModel:
    def __init__(self):
        self.started = asyncio.Event()
        self.release = asyncio.Event()

    async def ainvoke(self, messages):
        del messages
        self.started.set()
        await self.release.wait()
        return ChatOnlyMessage()


async def test_agent_graph_contains_model_and_tool_nodes():
    from agent_workbench.agent.graph import build_agent_graph

    async def record_event(event_type, payload):
        del event_type, payload

    graph = build_agent_graph(FakeModel(), FakeChannel(), record_event)

    assert {"model", "tool"}.issubset(graph.get_graph().nodes)


async def test_pending_channel_keeps_result_received_before_request_waits():
    from agent_workbench.agent.runner import PendingChannel
    from agent_workbench.workspace_tools.protocol import ToolResult

    channel = PendingChannel()
    channel.resolve(ToolResult(request_id="early", success=True, status="succeeded"))

    result = await asyncio.wait_for(
        channel.request(
            {
                "request_id": "early",
                "run_id": "00000000-0000-0000-0000-000000000001",
                "workspace_id": "00000000-0000-0000-0000-000000000002",
                "tool": "workspace.read",
                "path": "README.md",
            }
        ),
        timeout=1,
    )

    assert result.request_id == "early"


async def test_runner_pauses_until_file_result():
    from agent_workbench.agent.runner import AgentRunner

    runner = AgentRunner(model=FakeModel())
    task = await runner.start("读取 src/main.py 并说明问题", workspace_id=uuid4())

    assert task.status == "waiting_for_tool"
    assert task.pending_tool is not None
    assert task.pending_tool.tool == "workspace.read"

    await runner.accept_tool_result(
        task.run_id,
        {"request_id": task.pending_tool.request_id, "success": True, "status": "succeeded", "data": {"content": "print(1)"}},
    )
    completed = await asyncio.wait_for(runner.wait(task.run_id), timeout=1)

    assert completed.status == "succeeded"
    assert completed.assistant_content == "工作区读取完成"


async def test_runner_cancel_emits_cancelled_event():
    from agent_workbench.agent.runner import AgentRunner

    model = BlockingChatModel()
    runner = AgentRunner(model=model)
    task = await runner.launch("讲个笑话", workspace_id=None)
    queue = runner.subscribe(task.run_id)
    await asyncio.wait_for(model.started.wait(), timeout=1)

    await runner.cancel(task.run_id)

    event = None
    for _ in range(10):
        event = await asyncio.wait_for(queue.get(), timeout=1)
        if event["event"] == "run.cancelled":
            break
    assert event is not None and event["event"] == "run.cancelled"
    assert task.status == "cancelled"
    runner.unsubscribe(task.run_id, queue)


async def test_runner_continues_after_rejected_tool_result():
    from agent_workbench.agent.runner import AgentRunner

    runner = AgentRunner(model=FakeModel())
    task = await runner.start("读取文件", workspace_id=uuid4())
    await runner.accept_tool_result(
        task.run_id,
        {"request_id": task.pending_tool.request_id, "success": False, "status": "rejected", "error_message": "用户拒绝修改"},
    )

    completed = await runner.wait(task.run_id)
    assert completed.status == "succeeded"
    assert completed.assistant_content == "工作区读取完成"


async def test_runner_recovers_from_failed_read_and_continues():
    from agent_workbench.agent.runner import AgentRunner

    events: list[tuple[str, dict]] = []

    class RecordingRunner(AgentRunner):
        async def _event(self, task, event_type, payload):
            events.append((event_type, payload))
            await super()._event(task, event_type, payload)

    runner = RecordingRunner(model=FakeModel())
    task = await runner.start("读取文件", workspace_id=uuid4())
    await runner.accept_tool_result(
        task.run_id,
        {
            "request_id": task.pending_tool.request_id,
            "success": False,
            "status": "failed",
            "error_code": "TOOL_FAILED",
            "error_message": "工作区工具未完成",
        },
    )

    completed = await asyncio.wait_for(runner.wait(task.run_id), timeout=1)
    assert completed.status == "succeeded"
    assert completed.assistant_content == "工作区读取完成"
    assert not any(event_type == "run.failed" for event_type, _ in events)


class DroppingModel:
    def __init__(self, error: Exception):
        self.error = error

    async def ainvoke(self, messages):
        del messages
        raise self.error


async def test_runner_reports_stream_drops_with_actionable_message():
    import httpx
    from openai import APIConnectionError, APITimeoutError

    from agent_workbench.agent.runner import AgentRunner

    request = httpx.Request("POST", "http://model.local/v1/chat/completions")
    cases = [
        (
            APIConnectionError(request=request),
            "模型连接中断(不是上下文超限),本轮未完成,请重试",
        ),
        (
            APITimeoutError(request=request),
            "模型响应超时(不是上下文超限),本轮未完成,请重试",
        ),
    ]
    for error, expected in cases:
        events: list[tuple[str, dict]] = []

        class RecordingRunner(AgentRunner):
            async def _event(self, task, event_type, payload):
                events.append((event_type, payload))
                await super()._event(task, event_type, payload)

        runner = RecordingRunner(model=DroppingModel(error))
        task = await runner.start("继续清理 index.html", workspace_id=None)
        await runner.wait(task.run_id)

        assert task.status == "failed"
        assert task.error_message == expected
        failure = next(
            payload for event_type, payload in events if event_type == "run.failed"
        )
        assert failure["error"] == expected


class ExecModel:
    def __init__(self):
        self.calls = 0

    async def ainvoke(self, messages):
        del messages
        self.calls += 1
        if self.calls == 1:
            return FakeMessage(
                tool_calls=[{"name": "workspace_exec", "args": {"command": "npm test", "cwd": "."}}]
            )
        return FakeMessage(content="根据错误信息重试完成")


async def test_runner_continues_after_exec_failure():
    from agent_workbench.agent.runner import AgentRunner

    events: list[tuple[str, dict]] = []

    class RecordingRunner(AgentRunner):
        async def _event(self, task, event_type, payload):
            events.append((event_type, payload))
            await super()._event(task, event_type, payload)

    runner = RecordingRunner(model=ExecModel())
    task = await runner.start("运行测试", workspace_id=uuid4())
    await runner.accept_tool_result(
        task.run_id,
        {
            "request_id": task.pending_tool.request_id,
            "success": False,
            "status": "failed",
            "error_code": "TOOL_FAILED",
            "error_message": "命令执行失败",
        },
    )

    completed = await asyncio.wait_for(runner.wait(task.run_id), timeout=1)
    assert completed.status == "succeeded"
    assert completed.assistant_content == "根据错误信息重试完成"
    assert any(event_type == "tool.failed" for event_type, _ in events)
    assert not any(event_type == "run.failed" for event_type, _ in events)


async def test_runner_completes_ordinary_chat_without_workspace():
    from agent_workbench.agent.runner import AgentRunner

    runner = AgentRunner(model=ChatOnlyModel())
    task = await runner.start("解释一下什么是递归", workspace_id=None)

    completed = await runner.wait(task.run_id)

    assert completed.status == "succeeded"
    assert completed.assistant_content == "这是普通聊天回复"


async def test_runner_passes_conversation_history_before_current_message():
    from agent_workbench.agent.runner import AgentRunner

    model = HistoryCaptureModel()
    runner = AgentRunner(model=model)
    history = [
        {"role": "user", "content": "再当前目录创建一个网站"},
        {"role": "assistant", "content": "我已经列出方案，请确认后创建文件。"},
    ]

    task = await runner.start("可以", history=history)
    await runner.wait(task.run_id)

    assert model.messages[1:] == history + [{"role": "user", "content": "可以"}]


async def test_runner_uses_prepared_context_and_emits_usage():
    from agent_workbench.agent.runner import AgentRunner

    model = HistoryCaptureModel()
    events: list[tuple[str, dict]] = []

    class RecordingRunner(AgentRunner):
        async def _event(self, task, event_type, payload):
            events.append((event_type, payload))
            await super()._event(task, event_type, payload)

    prepared_messages = [
        {"role": "system", "content": "系统提示"},
        {"role": "system", "content": "会话摘要：创建网站"},
        {"role": "user", "content": "可以"},
    ]
    runner = RecordingRunner(model=model)
    task = await runner.start(
        "不会被重复追加",
        prepared_messages=prepared_messages,
        context_usage={
            "input_tokens": 120,
            "context_window_tokens": 1000,
            "compression_applied": True,
            "compression_count": 1,
            "summary_input_tokens": 30,
            "summary_output_tokens": 12,
        },
    )
    await runner.wait(task.run_id)

    assert model.messages == prepared_messages
    usage = next(payload for event_type, payload in events if event_type == "run.usage")
    assert usage["input_tokens"] == 120
    assert usage["compression_applied"] is True
    assert usage["compression_count"] == 1
    assert usage["output_tokens"] > 0


async def test_runner_explains_missing_workspace_without_requesting_tool():
    from agent_workbench.agent.runner import AgentRunner

    events: list[tuple[str, dict]] = []

    class RecordingRunner(AgentRunner):
        async def _event(self, task, event_type, payload):
            events.append((event_type, payload))
            await super()._event(task, event_type, payload)

    runner = RecordingRunner(model=FakeModel())
    task = await runner.start("读取 src/main.py", workspace_id=None)
    completed = await runner.wait(task.run_id)

    assert completed.status == "succeeded"
    assert "本地工作区" in completed.assistant_content
    assert all(event_type != "tool.requested" for event_type, _ in events)


async def test_runner_emits_safe_progress_events_for_model_and_tool_steps():
    from agent_workbench.agent.runner import AgentRunner

    events: list[tuple[str, dict]] = []

    class RecordingRunner(AgentRunner):
        async def _event(self, task, event_type, payload):
            events.append((event_type, payload))
            await super()._event(task, event_type, payload)

    runner = RecordingRunner(model=FakeModel())
    task = await runner.start("读取 src/main.py", workspace_id=uuid4())
    await runner.accept_tool_result(
        task.run_id,
        {
            "request_id": task.pending_tool.request_id,
            "success": True,
            "status": "succeeded",
            "data": {"content": "print(1)"},
        },
    )
    await runner.wait(task.run_id)

    progress = [payload for event_type, payload in events if event_type == "agent.progress"]
    assert progress[0]["stage"] == "analysis"
    assert progress[0]["status"] == "running"
    assert progress[0]["title"] == "正在等待模型响应"
    assert progress[0]["summary"] == "模型正在分析任务并决定是否需要调用工具"
    analysis = [item for item in progress if item["stage"] == "analysis"]
    assert analysis[1]["status"] == "succeeded"
    assert analysis[1]["title"] == "已确定需要读取工作区内容"
    assert analysis[1]["summary"] == "准备读取相关文件"
    assert any(item["stage"] == "tool" and item["tool"] == "workspace.read" for item in progress)
    assert any(item["status"] == "succeeded" and item["stage"] == "finalization" for item in progress)
    assert all("messages" not in item and "content" not in item for item in progress)


async def test_runner_emits_assistant_deltas_before_completion():
    from agent_workbench.agent.runner import AgentRunner

    events: list[tuple[str, dict]] = []

    class RecordingRunner(AgentRunner):
        async def _event(self, task, event_type, payload):
            events.append((event_type, payload))
            await super()._event(task, event_type, payload)

    runner = RecordingRunner(model=StreamingModel())
    task = await runner.start("回答问题")
    await runner.wait(task.run_id)

    delta_events = [(event_type, payload) for event_type, payload in events if event_type == "assistant.delta"]
    completion_index = next(index for index, item in enumerate(events) if item[0] == "run.completed")
    assert [payload["content"] for _, payload in delta_events] == ["第一段", "第二段"]
    assert all(index < completion_index for index, item in enumerate(events) if item[0] == "assistant.delta")
    assert all(set(payload) == {"content"} for _, payload in delta_events)
    progress = [payload for event_type, payload in events if event_type == "agent.progress"]
    assert any(item["title"] == "已确定直接生成回复" for item in progress)
    assert all("messages" not in item and "content" not in item for item in progress)


async def test_external_tool_failed_does_not_fail_run():
    from agent_workbench.agent.runner import AgentRunner, RunTask

    runner = AgentRunner(model=object())
    task = RunTask(
        run_id=uuid4(), user_id=uuid4(), conversation_id=uuid4(),
        workspace_id=None, status="running",
    )
    runner.tasks[task.run_id] = task

    await runner._event(task, "tool.failed", {"source": "mcp", "error_code": "MCP_TIMEOUT"})
    assert task.status == "running"

    await runner._event(task, "tool.failed", {"status": "failed", "error_message": "boom"})
    assert task.status == "failed"


async def test_runner_launch_returns_before_model_completes():
    from agent_workbench.agent.runner import AgentRunner

    model = BlockingChatModel()
    runner = AgentRunner(model=model)

    task = await runner.launch("回答问题")
    await asyncio.wait_for(model.started.wait(), timeout=1)

    assert task.status == "running"
    assert not runner._background[task.run_id].done()

    model.release.set()
    completed = await runner.wait(task.run_id)
    assert completed.status == "succeeded"



async def test_finalize_path_emits_part_events_and_parts_envelope():
    from langchain_core.messages import AIMessage

    from agent_workbench.agent.graph import build_agent_graph

    class StreamFinalizeModel:
        def __init__(self):
            self.ainvoke_calls = 0

        async def astream(self, messages):
            del messages
            yield AIMessage(content="流式整理前回答")

        async def ainvoke(self, messages):
            del messages
            self.ainvoke_calls += 1
            raise AssertionError("finalize 收尾不得发起第二次 LLM 调用")

    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    model = StreamFinalizeModel()
    graph = build_agent_graph(
        model, channel=None, record_event=record_event, finalize=True
    )
    result = await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "你好"}],
            "run_id": "00000000-0000-0000-0000-000000000001",
            "workspace_id": None,
        }
    )

    delta_contents = [
        payload["content"]
        for event_type, payload in events
        if event_type == "assistant.delta"
    ]
    assert delta_contents == ["流式整理前回答"]
    first_part_index = next(
        index
        for index, item in enumerate(events)
        if item[0] == "assistant.part.started"
    )
    last_delta_index = max(
        index
        for index, item in enumerate(events)
        if item[0] == "assistant.delta"
    )
    assert last_delta_index < first_part_index
    assert model.ainvoke_calls == 0
    started = [
        payload
        for event_type, payload in events
        if event_type == "assistant.part.started"
    ]
    completed_parts = [
        payload
        for event_type, payload in events
        if event_type == "assistant.part.completed"
    ]
    assert started and started[0]["type"] == "markdown"
    assert completed_parts[0]["part"] == {
        "type": "markdown",
        "content": "流式整理前回答",
    }
    run_completed = [
        payload for event_type, payload in events if event_type == "run.completed"
    ]
    assert len(run_completed) == 1
    assert run_completed[0]["parts"] == [
        {"type": "markdown", "content": "流式整理前回答"}
    ]
    assert result["assistant_content"] == "流式整理前回答"


async def test_finalize_path_appends_citation_and_file_cards():
    from langchain_core.messages import AIMessage

    from agent_workbench.agent.graph import build_agent_graph

    class PlainStreamModel:
        async def astream(self, messages):
            del messages
            yield AIMessage(content="回答完毕")

    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(
        PlainStreamModel(), channel=None, record_event=record_event, finalize=True
    )
    await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "搜索并生成报告"}],
            "run_id": "00000000-0000-0000-0000-000000000002",
            "workspace_id": None,
            "citations": [
                {"citationId": "cite_1", "title": "来源A", "url": "https://a.example"}
            ],
            "artifacts": [{"artifactId": "out.md", "name": "out.md"}],
        }
    )

    run_completed = [
        payload for event_type, payload in events if event_type == "run.completed"
    ]
    types = [part["type"] for part in run_completed[0]["parts"]]
    assert types == ["markdown", "citation", "file"]
    assert run_completed[0]["parts"][0]["content"] == "回答完毕"


async def test_deterministic_paths_wrap_content_as_parts_when_finalize():
    from agent_workbench.agent.graph import build_agent_graph

    class ToolCallingModel:
        async def ainvoke(self, messages):
            del messages
            return FakeMessage(
                tool_calls=[{"name": "workspace_read", "args": {"path": "a.py"}}]
            )

    async def run(finalize: bool):
        events = []

        async def record_event(event_type, payload):
            events.append((event_type, payload))

        graph = build_agent_graph(
            ToolCallingModel(), channel=None, record_event=record_event, finalize=finalize
        )
        await graph.ainvoke(
            {
                "messages": [{"role": "user", "content": "读文件"}],
                "run_id": "00000000-0000-0000-0000-000000000001",
                "workspace_id": None,
            }
        )
        completed = [
            payload for event_type, payload in events if event_type == "run.completed"
        ]
        started = [
            payload
            for event_type, payload in events
            if event_type == "assistant.part.started"
        ]
        return completed, started

    finalized, started_events = await run(finalize=True)
    assert "parts" in finalized[0]
    assert finalized[0]["parts"][0]["type"] == "markdown"
    assert "工作区" in finalized[0]["parts"][0]["content"]
    assert started_events[0]["type"] == "markdown"

    legacy, legacy_started = await run(finalize=False)
    assert "content" in legacy[0]
    assert "parts" not in legacy[0]
    assert legacy_started == []


async def test_graph_collects_artifacts_from_workspace_write():
    from agent_workbench.agent.graph import build_agent_graph
    from agent_workbench.workspace_tools.protocol import ToolResult

    class WriteModel:
        def __init__(self):
            self.calls = 0

        async def ainvoke(self, messages):
            del messages
            self.calls += 1
            if self.calls == 1:
                return FakeMessage(
                    tool_calls=[
                        {
                            "name": "workspace_write",
                            "args": {"path": "docs/out.md", "content": "# hi"},
                        }
                    ]
                )
            return FakeMessage(content="已写入文件")

    class OkChannel:
        async def request(self, request):
            return ToolResult(
                request_id=request.request_id,
                success=True,
                status="succeeded",
                data={"path": request.path, "operation": "create", "size": 4},
            )

    async def record_event(event_type, payload):
        del event_type, payload

    graph = build_agent_graph(WriteModel(), channel=OkChannel(), record_event=record_event)
    result = await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "写一个文件"}],
            "run_id": "00000000-0000-0000-0000-000000000001",
            "workspace_id": "00000000-0000-0000-0000-000000000002",
        }
    )

    assert result["artifacts"] == [
        {"artifactId": "docs/out.md", "name": "out.md", "size": 4}
    ]


async def test_runner_run_completed_stores_parts_on_task():
    from agent_workbench.agent.runner import AgentRunner, RunTask

    runner = AgentRunner(model=FakeModel())
    task = RunTask(
        run_id=uuid4(), user_id=uuid4(), conversation_id=uuid4(), workspace_id=None
    )
    await runner._event(
        task, "run.completed", {"parts": [{"type": "markdown", "content": "答"}]}
    )
    assert task.parts == [{"type": "markdown", "content": "答"}]
    assert task.assistant_content == "答"
    assert task.status == "succeeded"


async def test_child_run_completed_keeps_string_report():
    from agent_workbench.agent.collaboration import normalize_report
    from agent_workbench.agent.runner import AgentRunner

    report_json = (
        '{"summary": "完成", "findings": [], "recommendations": [],'
        ' "artifacts": [], "confidence": 0.9, "needs_follow_up": false}'
    )

    class ReportModel:
        async def ainvoke(self, messages):
            del messages
            return FakeMessage(content=report_json)

    runner = AgentRunner(model=ReportModel())
    task = await runner.start("执行子任务")
    await runner.wait(task.run_id)

    assert task.assistant_content == report_json
    report = normalize_report(task.assistant_content)
    assert report.summary == "完成"
    assert report.confidence == 0.9


async def test_runner_forwards_finalize_flag_to_graph(monkeypatch):
    from agent_workbench.agent import runner as runner_module

    captured = []
    real_build = runner_module.build_agent_graph

    def spy(*args, **kwargs):
        captured.append(kwargs.get("finalize"))
        return real_build(*args, **kwargs)

    monkeypatch.setattr(runner_module, "build_agent_graph", spy)
    runner = runner_module.AgentRunner(model=ChatOnlyModel(), finalize=True)
    await runner.start("你好")
    assert captured == [True]


async def test_record_event_persists_parts_message(monkeypatch):
    from agent_workbench.agent import service as service_module

    run = SimpleNamespace(
        id=uuid4(),
        parent_run_id=None,
        user_id=uuid4(),
        conversation_id=uuid4(),
        status="running",
        error_message=None,
        finished_at=None,
        input_tokens=0,
        output_tokens=0,
    )

    class FakeSession:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def get(self, _model, key):
            return run if key == run.id else None

        def add(self, _obj):
            pass

        async def flush(self):
            pass

        async def commit(self):
            pass

    captured = {}

    async def fake_repo_record_event(db, run_id, event_type, payload, **kwargs):
        del db, run_id, payload, kwargs
        captured["event"] = event_type

    async def fake_create_message(db, **kwargs):
        del db
        captured["message_kwargs"] = kwargs
        return SimpleNamespace(**kwargs)

    monkeypatch.setattr(service_module, "SessionLocal", lambda: FakeSession())
    monkeypatch.setattr(service_module, "record_event", fake_repo_record_event)
    monkeypatch.setattr(
        "agent_workbench.repositories.create_message", fake_create_message
    )

    repo = service_module.DatabaseRunRepository(run.id)
    await repo.record_event(
        run.id, "run.completed", {"parts": [{"type": "markdown", "content": "你好"}]}
    )

    assert run.result_summary == "你好"
    assert run.status == "succeeded"
    assert captured["event"] == "run.completed"
    assert captured["message_kwargs"]["parts"] == [
        {"type": "markdown", "content": "你好"}
    ]
    assert captured["message_kwargs"]["role"] == "assistant"


async def test_record_event_wraps_string_content_for_parent_message(monkeypatch):
    from agent_workbench.agent import service as service_module

    run = SimpleNamespace(
        id=uuid4(),
        parent_run_id=None,
        user_id=uuid4(),
        conversation_id=uuid4(),
        status="running",
        error_message=None,
        finished_at=None,
        input_tokens=0,
        output_tokens=0,
    )

    class FakeSession:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def get(self, _model, key):
            return run if key == run.id else None

        def add(self, _obj):
            pass

        async def flush(self):
            pass

        async def commit(self):
            pass

    captured = {}

    async def fake_repo_record_event(db, run_id, event_type, payload, **kwargs):
        del db, run_id, payload, kwargs

    async def fake_create_message(db, **kwargs):
        del db
        captured["message_kwargs"] = kwargs
        return SimpleNamespace(**kwargs)

    monkeypatch.setattr(service_module, "SessionLocal", lambda: FakeSession())
    monkeypatch.setattr(service_module, "record_event", fake_repo_record_event)
    monkeypatch.setattr(
        "agent_workbench.repositories.create_message", fake_create_message
    )

    repo = service_module.DatabaseRunRepository(run.id)
    await repo.record_event(run.id, "run.completed", {"content": "字符串回答"})

    assert run.result_summary == "字符串回答"
    assert captured["message_kwargs"]["parts"] == [
        {"type": "markdown", "content": "字符串回答"}
    ]


async def test_single_mode_launch_finalizes_graph(monkeypatch):
    from agent_workbench.agent.service import RunManager
    from agent_workbench.config import Settings

    manager = RunManager(Settings())
    captured = {}

    class StubRunner:
        async def launch(self, content, **kwargs):
            del content, kwargs
            return SimpleNamespace(status="succeeded")

        async def wait(self, run_id):
            del run_id

    async def fake_build(run_id, **kwargs):
        del run_id
        captured.update(kwargs)
        return StubRunner()

    monkeypatch.setattr(manager, "_build_runner", fake_build)
    await manager.start(
        run_id=uuid4(),
        user_id=uuid4(),
        conversation_id=uuid4(),
        workspace_id=None,
        content="你好",
        execution_mode="single",
    )
    assert captured.get("finalize") is True


async def test_child_run_builds_non_finalizing_runner(monkeypatch):
    from agent_workbench.agent.service import RunManager
    from agent_workbench.config import Settings

    manager = RunManager(Settings())
    captured = {}
    report_json = (
        '{"summary": "完成", "findings": [], "recommendations": [],'
        ' "artifacts": [], "confidence": 0.9, "needs_follow_up": false}'
    )

    class StubRunner:
        async def launch(self, content, **kwargs):
            del content, kwargs
            return SimpleNamespace(
                status="succeeded", assistant_content=report_json, error_message=None
            )

        async def wait(self, run_id):
            del run_id

    async def fake_build(run_id, **kwargs):
        del run_id
        captured.update(kwargs)
        return StubRunner()

    class FakeSession:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        def add(self, _obj):
            pass

        async def flush(self):
            pass

        async def commit(self):
            pass

    monkeypatch.setattr(manager, "_build_runner", fake_build)
    monkeypatch.setattr(
        "agent_workbench.agent.service.SessionLocal", lambda: FakeSession()
    )
    result = await manager._run_child_agent(
        child_id=uuid4(),
        spec=SimpleNamespace(role="explorer", instruction="检查结构"),
        user_id=uuid4(),
        conversation_id=uuid4(),
        workspace_id=None,
        model_config=None,
        connectors=(),
        parent_permission="default",
        task_id=None,
        parent_run_id=uuid4(),
    )
    assert captured.get("finalize", False) is False
    assert result["summary"] == "完成"


async def test_finalize_path_falls_back_to_text_envelope_on_schema_overflow():
    from langchain_core.messages import AIMessage

    from agent_workbench.agent.graph import build_agent_graph

    overflow = "```" + "a" * 40 + "\ncode\n```"

    class OverflowStreamModel:
        async def astream(self, messages):
            del messages
            yield AIMessage(content=overflow)

    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(
        OverflowStreamModel(), channel=None, record_event=record_event, finalize=True
    )
    result = await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "x"}],
            "run_id": "00000000-0000-0000-0000-000000000003",
            "workspace_id": None,
        }
    )

    run_completed = [
        payload for event_type, payload in events if event_type == "run.completed"
    ]
    assert result["status"] == "succeeded"
    assert run_completed, "schema overflow must not lose the run after streaming"
    assert run_completed[0]["parts"] == [{"type": "markdown", "content": overflow}]


async def test_finalize_path_chunks_oversized_content_instead_of_failing():
    from langchain_core.messages import AIMessage

    from agent_workbench.agent.graph import build_agent_graph

    overflow = "x" * 100_001

    class OversizedStreamModel:
        async def astream(self, messages):
            del messages
            yield AIMessage(content=overflow)

    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(
        OversizedStreamModel(), channel=None, record_event=record_event, finalize=True
    )
    result = await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "x"}],
            "run_id": "00000000-0000-0000-0000-000000000004",
            "workspace_id": None,
        }
    )

    run_completed = [
        payload for event_type, payload in events if event_type == "run.completed"
    ]
    assert result["status"] == "succeeded"
    parts = run_completed[0]["parts"]
    assert [p["type"] for p in parts] == ["markdown", "markdown"]
    assert "".join(p["content"] for p in parts) == overflow


async def test_finalize_path_converts_chart_marker_to_chart_part():
    from langchain_core.messages import AIMessage

    from agent_workbench.agent.graph import build_agent_graph

    content = (
        "结论\n```chart\n"
        '{"chartType": "bar", "categories": ["a"], '
        '"series": [{"name": "s", "values": [1]}]}'
        "\n```"
    )

    class MarkerStreamModel:
        async def astream(self, messages):
            del messages
            yield AIMessage(content=content)

    events = []

    async def record_event(event_type, payload):
        events.append((event_type, payload))

    graph = build_agent_graph(
        MarkerStreamModel(), channel=None, record_event=record_event, finalize=True
    )
    result = await graph.ainvoke(
        {
            "messages": [{"role": "user", "content": "画个图"}],
            "run_id": "00000000-0000-0000-0000-000000000005",
            "workspace_id": None,
        }
    )

    run_completed = [
        payload for event_type, payload in events if event_type == "run.completed"
    ]
    assert result["status"] == "succeeded"
    types = [p["type"] for p in run_completed[0]["parts"]]
    assert types == ["markdown", "chart"]
    assert run_completed[0]["parts"][1]["chartType"] == "bar"
    assert run_completed[0]["parts"][1]["series"][0]["values"] == [1]
