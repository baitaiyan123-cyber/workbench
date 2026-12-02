from types import SimpleNamespace

import pytest

from agent_workbench.agent.web_search_mcp import WebSearchMcp
from agent_workbench.config import Settings


@pytest.mark.asyncio
async def test_web_search_is_disabled_without_api_key(monkeypatch):
    class UnexpectedClient:
        def __init__(self, *args, **kwargs):
            raise AssertionError("MCP client should not be created")

    monkeypatch.setattr("agent_workbench.agent.web_search_mcp.Client", UnexpectedClient)

    tools = await WebSearchMcp(Settings()).get_tools()

    assert tools == {}


@pytest.mark.asyncio
async def test_web_search_tools_are_discovered_and_cached(monkeypatch):
    calls = []
    fake_tools = [SimpleNamespace(name="web_search")]

    class FakeClient:
        def __init__(self, url, mode):
            calls.append((url, mode))

    class FakeAdapter:
        def __init__(self, client):
            assert isinstance(client, FakeClient)

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc_info):
            return None

        async def list_tools(self):
            return fake_tools

    monkeypatch.setattr("agent_workbench.agent.web_search_mcp.Client", FakeClient)
    monkeypatch.setattr("agent_workbench.agent.web_search_mcp.MCPAdapter", FakeAdapter)

    manager = WebSearchMcp(Settings(zhipu_api_key="zhipu-test-key"))
    first = await manager.get_tools()
    second = await manager.get_tools()

    assert first == {"web_search": fake_tools[0]}
    assert second is first
    assert calls == [
        (
            "https://open.bigmodel.cn/api/mcp/web_search/sse?Authorization=zhipu-test-key",
            "legacy",
        )
    ]


@pytest.mark.asyncio
async def test_web_search_discovery_failure_does_not_break_and_retries(monkeypatch):
    attempts = 0

    class FakeClient:
        def __init__(self, url, mode):
            pass

    class FakeAdapter:
        def __init__(self, client):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc_info):
            return None

        async def list_tools(self):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise RuntimeError("MCP unavailable")
            return [SimpleNamespace(name="web_search")]

    monkeypatch.setattr("agent_workbench.agent.web_search_mcp.Client", FakeClient)
    monkeypatch.setattr("agent_workbench.agent.web_search_mcp.MCPAdapter", FakeAdapter)

    manager = WebSearchMcp(Settings(zhipu_api_key="zhipu-test-key"))

    assert await manager.get_tools() == {}
    assert list(await manager.get_tools()) == ["web_search"]
    assert attempts == 2
