from types import SimpleNamespace

import pytest
from langchain_core.tools import StructuredTool

from agent_workbench.agent.connector_mcp import (
    RESERVED_TOOL_NAMES,
    build_connector_tools,
    discover_connector_tools,
    merge_connector_tools,
    sanitize_tool_prefix,
)


def make_tool(name: str) -> StructuredTool:
    def fn(query: str) -> str:
        return query

    return StructuredTool.from_function(func=fn, name=name, description=f"{name} tool")


def test_sanitize_tool_prefix_strips_invalid_chars():
    assert sanitize_tool_prefix("GitHub 助手") == "GitHub"
    assert sanitize_tool_prefix("搜索") == "connector"
    assert sanitize_tool_prefix("a" * 60) == "a" * 32


def test_merge_keeps_free_names():
    tool = make_tool("search")

    merged = merge_connector_tools({"existing": object()}, "GitHub 助手", {"search": tool})

    assert list(merged) == ["existing", "search"]
    assert merged["search"] is tool
    assert merged["search"].name == "search"


def test_merge_renames_colliding_names_with_prefix():
    first = make_tool("search")
    second = make_tool("search")

    merged = merge_connector_tools({}, "GitHub 助手", {"search": first})
    merged = merge_connector_tools(merged, "GitLab 助手", {"search": second})

    assert merged["search"] is first
    assert merged["GitLab_search"].name == "GitLab_search"


def test_merge_renames_reserved_workspace_names():
    tool = make_tool("workspace_list")

    merged = merge_connector_tools({}, "搜索", {"workspace_list": tool})

    assert "workspace_list" not in merged
    assert merged["connector_workspace_list"].name == "connector_workspace_list"
    assert set(merged).isdisjoint(RESERVED_TOOL_NAMES)


def test_merge_appends_numeric_suffix_when_prefix_also_collides():
    first = make_tool("search")
    second = make_tool("search")
    third = make_tool("search")

    merged = merge_connector_tools({}, "GitHub", {"search": first})
    merged = merge_connector_tools(merged, "GitHub", {"search": second})
    merged = merge_connector_tools(merged, "GitHub", {"search": third})

    assert merged["GitHub_search"].name == "GitHub_search"
    assert merged["GitHub_search_2"].name == "GitHub_search_2"


def test_merge_renames_tools_without_model_copy_via_structured_tool():
    def fn(query: str) -> str:
        return query

    class RigidTool:
        name = "search"
        description = "search tool"
        func = staticmethod(fn)
        args_schema = None

    merged = merge_connector_tools({"search": make_tool("search")}, "GitHub 助手", {"search": RigidTool()})

    renamed = merged["GitHub_search"]
    assert isinstance(renamed, StructuredTool)
    assert renamed.name == "GitHub_search"
    assert renamed.func is fn


@pytest.mark.asyncio
async def test_discover_returns_tools_and_fails_non_fatal(monkeypatch):
    fake_tools = [SimpleNamespace(name="search")]

    class FakeClient:
        def __init__(self, url):
            self.url = url

    class FakeAdapter:
        def __init__(self, client):
            self.client = client

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc_info):
            return None

        async def list_tools(self):
            return fake_tools

    monkeypatch.setattr("agent_workbench.agent.connector_mcp.Client", FakeClient)
    monkeypatch.setattr("agent_workbench.agent.connector_mcp.MCPAdapter", FakeAdapter)

    assert await discover_connector_tools("http://mcp.local/sse") == {"search": fake_tools[0]}

    class FailingAdapter(FakeAdapter):
        async def list_tools(self):
            raise RuntimeError("MCP unavailable")

    monkeypatch.setattr("agent_workbench.agent.connector_mcp.MCPAdapter", FailingAdapter)

    assert await discover_connector_tools("http://mcp.local/sse") == {}


@pytest.mark.asyncio
async def test_client_is_created_without_legacy_mode(monkeypatch):
    calls = []

    class FakeClient:
        def __init__(self, *args, **kwargs):
            calls.append((args, kwargs))

    class FakeAdapter:
        def __init__(self, client):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc_info):
            return None

        async def list_tools(self):
            return [SimpleNamespace(name="search")]

    monkeypatch.setattr("agent_workbench.agent.connector_mcp.Client", FakeClient)
    monkeypatch.setattr("agent_workbench.agent.connector_mcp.MCPAdapter", FakeAdapter)

    await discover_connector_tools("http://mcp.local/sse")

    assert calls == [(("http://mcp.local/sse",), {})]


@pytest.mark.asyncio
async def test_build_connector_tools_merges_in_order(monkeypatch):
    class FakeClient:
        def __init__(self, url):
            self.url = url

    class FakeAdapter:
        def __init__(self, client):
            self.client = client

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc_info):
            return None

        async def list_tools(self):
            if self.client.url == "http://down.local/sse":
                raise RuntimeError("MCP unavailable")
            return [SimpleNamespace(name="search")]

    monkeypatch.setattr("agent_workbench.agent.connector_mcp.Client", FakeClient)
    monkeypatch.setattr("agent_workbench.agent.connector_mcp.MCPAdapter", FakeAdapter)

    merged = await build_connector_tools(
        [("GitHub", "http://down.local/sse"), ("GitLab", "http://up.local/sse")],
        base={"existing": object()},
    )

    assert list(merged) == ["existing", "search"]
    assert merged["search"].name == "search"
