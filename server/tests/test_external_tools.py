from types import SimpleNamespace

from agent_workbench.agent.external_tools import (
    add_connector_tools,
    add_result_reader,
    build_web_search_tools,
    wrap_mcp_tools,
)
from agent_workbench.agent.mcp_results import McpResultStore


class FakeTool:
    def __init__(self, name):
        self.name = name

    def model_copy(self, update):
        return SimpleNamespace(name=update["name"], origin=self.name)


def test_web_search_and_connector_descriptors_keep_metadata():
    built = build_web_search_tools({"web_search": FakeTool("web_search")})
    assert built["web_search"].source == "builtin-web-search"
    merged = add_connector_tools(
        built, connector_id="mcp-1", connector_name="lanhu-mcp",
        transport="streamable-http", tools={"analyze_design": FakeTool("analyze_design")},
    )
    spec = merged["analyze_design"]
    assert (spec.source, spec.tool_name, spec.connector_name, spec.connector_id) == (
        "mcp", "analyze_design", "lanhu-mcp", "mcp-1"
    )
    assert spec.registered_name == "analyze_design"


def test_collision_renames_registered_name_but_keeps_original_tool_name():
    base = build_web_search_tools({"web_search": FakeTool("web_search")})
    merged = add_connector_tools(
        base, connector_id="mcp-1", connector_name="lanhu-mcp",
        transport="streamable-http", tools={"web_search": FakeTool("web_search")},
    )
    registered = next(name for name in merged if name != "web_search")
    assert registered == "lanhu-mcp_web_search"
    assert merged[registered].tool_name == "web_search"
    assert merged[registered].tool.name == registered


def test_result_reader_and_legacy_wrapper_sources(minio_store: McpResultStore):
    merged = add_result_reader({}, minio_store)
    assert merged["mcp_result_read"].source == "mcp-result-reader"
    legacy = wrap_mcp_tools({"search": FakeTool("search")}, connector_name="legacy")
    assert legacy["search"].source == "mcp"
    assert legacy["search"].tool_name == "search"
