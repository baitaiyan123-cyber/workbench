from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from agent_workbench.agent.model import ModelConfig
from agent_workbench.agent.service import RunManager
from agent_workbench.config import Settings
from agent_workbench.schemas import RunCreateRequest


def test_run_create_request_accepts_connectors_and_defaults_empty():
    payload = RunCreateRequest.model_validate(
        {
            "content": "实现登录页",
            "connectors": [{"name": " 搜索 ", "url": " http://127.0.0.1:3000/mcp "}],
        }
    )

    assert [(c.name, c.url) for c in payload.connectors] == [
        ("搜索", "http://127.0.0.1:3000/mcp")
    ]

    assert RunCreateRequest(content="你好").connectors == []

    with pytest.raises(ValidationError):
        RunCreateRequest(
            content="你好",
            connectors=[
                {"name": f"c{i}", "url": "http://127.0.0.1:3000/mcp"} for i in range(21)
            ],
        )

    with pytest.raises(ValidationError):
        RunCreateRequest(
            content="你好",
            connectors=[{"name": "   ", "url": "http://127.0.0.1:3000/mcp"}],
        )

    with pytest.raises(ValidationError):
        RunCreateRequest(
            content="你好",
            connectors=[{"name": "搜索", "url": "   "}],
        )


def test_run_create_request_defaults_permission_mode():
    assert RunCreateRequest(content="你好").permission_mode == "default"
    assert RunCreateRequest(content="你好", permission_mode="full").permission_mode == "full"

    with pytest.raises(ValidationError):
        RunCreateRequest(content="你好", permission_mode="admin")


def test_run_create_request_accepts_typed_connector_targets():
    payload = RunCreateRequest.model_validate(
        {
            "content": "使用连接器",
            "connectors": [
                {
                    "id": "remote-1",
                    "name": "搜索",
                    "source": "remote",
                    "transport": "sse",
                    "url": "https://example.com/mcp",
                }
            ],
        }
    )

    connector = payload.connectors[0]
    assert connector.id == "remote-1"
    assert connector.transport == "sse"


@pytest.mark.parametrize(
    "connector",
    [
        {"name": "搜索", "source": "remote", "transport": "sse", "url": "https://example.com/mcp"},
        {"id": "remote-1", "name": "远程", "source": "remote", "transport": "sse"},
    ],
)
def test_typed_connector_target_rejects_incomplete_fields(connector):
    with pytest.raises(ValidationError):
        RunCreateRequest(content="你好", connectors=[connector])


def _model_config() -> ModelConfig:
    return ModelConfig(
        base_url="http://127.0.0.1:9999/v1",
        api_key="test-key",
        model_name="test-model",
        context_window_tokens=100_000,
    )


class FakeRunner:
    created: dict = {}

    def __init__(
        self, *, model, repositories, channel, external_tools,
        result_store=None, max_external_tool_rounds=8, max_workspace_tool_rounds=32,
        permission_mode="default", allowed_workspace_tools=None, event_sink=None,
        finalize=False,
    ):
        FakeRunner.created["external_tools"] = external_tools
        FakeRunner.created["result_store"] = result_store
        FakeRunner.created["max_external_tool_rounds"] = max_external_tool_rounds
        FakeRunner.created["max_workspace_tool_rounds"] = max_workspace_tool_rounds
        FakeRunner.created["permission_mode"] = permission_mode
        FakeRunner.created["allowed_workspace_tools"] = allowed_workspace_tools
        FakeRunner.created["event_sink"] = event_sink

    async def launch(self, content, **kwargs):
        return SimpleNamespace(run_id=kwargs.get("run_id"), status="running")


@pytest.mark.asyncio
async def test_runtime_manager_only_exposes_tools_from_running_connectors(monkeypatch):
    runtime = SimpleNamespace(
        tools=AsyncMock(
            side_effect=[
                {"search": object()},
                {},
            ]
        )
    )
    FakeRunner.created = {}

    monkeypatch.setattr("agent_workbench.agent.service.AgentRunner", FakeRunner)
    monkeypatch.setattr("agent_workbench.agent.service.build_chat_model", lambda *args, **kwargs: object())

    manager = RunManager(Settings(zhipu_api_key=""), connector_runtime=runtime)
    payload = RunCreateRequest(
        content="使用连接器",
        connectors=[
            {
                "id": "running-1",
                "name": "搜索",
                "source": "remote",
                "transport": "sse",
                "url": "https://example.com/mcp",
            },
            {
                "id": "closed-1",
                "name": "关闭的连接器",
                "source": "remote",
                "transport": "sse",
                "url": "https://example.com/closed",
            },
        ],
    )

    await manager.start(
        run_id=uuid4(),
        user_id=uuid4(),
        conversation_id=uuid4(),
        workspace_id=None,
        content=payload.content,
        model_config=_model_config(),
        connectors=payload.connectors,
        execution_mode="single",
    )

    assert runtime.tools.await_count == 2
    assert set(FakeRunner.created["external_tools"]) == {"search", "mcp_result_read"}
    spec = FakeRunner.created["external_tools"]["search"]
    assert (spec.source, spec.tool_name, spec.connector_name, spec.connector_id) == (
        "mcp", "search", "搜索", "running-1"
    )
    assert FakeRunner.created["result_store"] is manager.mcp_result_store


@pytest.mark.asyncio
async def test_start_builds_connector_tools(monkeypatch):
    built_tools = {"web_search": {"type": "function", "function": {"name": "web_search"}}}
    build_mock = AsyncMock(return_value=built_tools)
    monkeypatch.setattr(
        "agent_workbench.agent.service.build_connector_tools", build_mock
    )
    FakeRunner.created = {}
    monkeypatch.setattr("agent_workbench.agent.service.AgentRunner", FakeRunner)

    manager = RunManager(Settings(zhipu_api_key=""))
    run_id = uuid4()
    await manager.start(
        run_id=run_id,
        user_id=uuid4(),
        conversation_id=uuid4(),
        workspace_id=None,
        content="你好",
        model_config=_model_config(),
        connectors=[("a", "http://x/mcp")],
        execution_mode="single",
    )

    assert build_mock.await_args.args == ([("a", "http://x/mcp")],)
    assert build_mock.await_args.kwargs == {"base": {}}
    spec = FakeRunner.created["external_tools"]["web_search"]
    assert spec.source == "mcp"
    assert spec.tool_name == "web_search"
    assert spec.tool == built_tools["web_search"]
    assert FakeRunner.created["external_tools"]["mcp_result_read"].tool.name == "mcp_result_read"
    assert FakeRunner.created["result_store"] is manager.mcp_result_store


@pytest.mark.asyncio
async def test_web_search_tools_are_loaded_for_any_content(monkeypatch):
    class FakeTool:
        name = "web_search"

    runtime = SimpleNamespace(tools=AsyncMock(return_value={"analyze_design": object()}))
    FakeRunner.created = {}
    monkeypatch.setattr("agent_workbench.agent.service.AgentRunner", FakeRunner)
    monkeypatch.setattr("agent_workbench.agent.service.build_chat_model", lambda *args, **kwargs: object())

    manager = RunManager(Settings(zhipu_api_key=""), connector_runtime=runtime)
    get_tools = AsyncMock(return_value={"web_search": FakeTool()})
    monkeypatch.setattr(manager.web_search_mcp, "get_tools", get_tools)

    await manager.start(
        run_id=uuid4(),
        user_id=uuid4(),
        conversation_id=uuid4(),
        workspace_id=None,
        content="帮我分析当前项目的登录流程",
        model_config=_model_config(),
        connectors=[SimpleNamespace(id="mcp-1", name="lanhu-mcp", transport="streamable-http")],
        execution_mode="single",
    )

    assert get_tools.await_count == 1
    assert set(FakeRunner.created["external_tools"]) == {"web_search", "analyze_design", "mcp_result_read"}
    assert FakeRunner.created["external_tools"]["web_search"].source == "builtin-web-search"
    assert FakeRunner.created["external_tools"]["analyze_design"].source == "mcp"


@pytest.mark.asyncio
async def test_web_search_tools_are_loaded_for_realtime_query(monkeypatch):
    class FakeTool:
        def __init__(self, name):
            self.name = name

    runtime = SimpleNamespace(tools=AsyncMock(return_value={}))
    FakeRunner.created = {}
    monkeypatch.setattr("agent_workbench.agent.service.AgentRunner", FakeRunner)
    monkeypatch.setattr("agent_workbench.agent.service.build_chat_model", lambda *args, **kwargs: object())

    manager = RunManager(Settings(zhipu_api_key=""), connector_runtime=runtime)
    get_tools = AsyncMock(return_value={"web_search": FakeTool("web_search")})
    monkeypatch.setattr(manager.web_search_mcp, "get_tools", get_tools)

    await manager.start(
        run_id=uuid4(),
        user_id=uuid4(),
        conversation_id=uuid4(),
        workspace_id=None,
        content="帮我查询今天的 AI 行业新闻",
        model_config=_model_config(),
        connectors=[],
        permission_mode="full",
        execution_mode="single",
    )

    assert get_tools.await_count == 1
    assert FakeRunner.created["external_tools"]["web_search"].source == "builtin-web-search"
    assert FakeRunner.created["max_external_tool_rounds"] == manager.settings.max_external_tool_rounds
    assert FakeRunner.created["max_workspace_tool_rounds"] == manager.settings.max_workspace_tool_rounds
    assert FakeRunner.created["permission_mode"] == "full"


@pytest.mark.asyncio
async def test_researcher_without_workspace_gets_search_tools_but_no_workspace_tools(monkeypatch):
    class FakeTool:
        name = "web_search"

    class CapturingRunner:
        created: dict = {}

        def __init__(self, **kwargs):
            self.created = kwargs
            type(self).created = kwargs

    manager = RunManager(Settings(zhipu_api_key=""))
    get_tools = AsyncMock(return_value={"web_search": FakeTool()})
    monkeypatch.setattr(manager.web_search_mcp, "get_tools", get_tools)
    monkeypatch.setattr("agent_workbench.agent.service.AgentRunner", CapturingRunner)
    monkeypatch.setattr("agent_workbench.agent.service.build_chat_model", lambda *args, **kwargs: object())

    await manager._build_runner(
        uuid4(),
        model_config=_model_config(),
        connectors=(),
        permission_mode="default",
        role="researcher",
        workspace_id=None,
    )

    assert get_tools.await_count == 1
    assert CapturingRunner.created["allowed_workspace_tools"] == set()
    assert CapturingRunner.created["external_tools"]["web_search"].source == "builtin-web-search"


@pytest.mark.asyncio
async def test_report_synthesis_runner_disables_all_tools(monkeypatch):
    class CapturingRunner:
        created: dict = {}

        def __init__(self, **kwargs):
            type(self).created = kwargs

    manager = RunManager(Settings(zhipu_api_key=""))
    get_tools = AsyncMock(return_value={"web_search": object()})
    monkeypatch.setattr(manager.web_search_mcp, "get_tools", get_tools)
    monkeypatch.setattr("agent_workbench.agent.service.AgentRunner", CapturingRunner)
    model_kwargs = {}
    monkeypatch.setattr(
        "agent_workbench.agent.service.build_chat_model",
        lambda *args, **kwargs: model_kwargs.update(kwargs) or object(),
    )

    await manager._build_runner(
        uuid4(),
        model_config=_model_config(),
        connectors=(),
        permission_mode="default",
        role="parent",
        workspace_id=uuid4(),
        tools_enabled=False,
    )

    assert get_tools.await_count == 0
    assert CapturingRunner.created["external_tools"] == {}
    assert CapturingRunner.created["allowed_workspace_tools"] == set()
    assert model_kwargs["workspace_tools"] == []
