from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal

from agent_workbench.agent.connector_mcp import (
    RESERVED_TOOL_NAMES,
    rename_tool,
    sanitize_tool_prefix,
)
from agent_workbench.agent.mcp_results import McpResultStore, create_mcp_result_read_tool


ToolSource = Literal["builtin-web-search", "mcp", "mcp-result-reader"]


@dataclass(frozen=True)
class ExternalTool:
    tool: Any
    source: ToolSource
    registered_name: str
    tool_name: str
    connector_id: str | None = None
    connector_name: str | None = None
    transport: str | None = None


def _tool_name(tool: Any, fallback: str) -> str:
    value = tool.get("name") if isinstance(tool, Mapping) else getattr(tool, "name", None)
    return value if isinstance(value, str) and value else fallback


def build_web_search_tools(tools: Mapping[str, Any]) -> dict[str, ExternalTool]:
    built: dict[str, ExternalTool] = {}
    for registered_name, tool in tools.items():
        built[registered_name] = ExternalTool(
            tool=tool,
            source="builtin-web-search",
            registered_name=registered_name,
            tool_name=_tool_name(tool, registered_name),
        )
    return built


def add_connector_tools(
    base: Mapping[str, ExternalTool],
    *,
    connector_id: str,
    connector_name: str,
    transport: str,
    tools: Mapping[str, Any],
) -> dict[str, ExternalTool]:
    merged: dict[str, ExternalTool] = dict(base)
    prefix = sanitize_tool_prefix(connector_name)

    def is_taken(candidate: str) -> bool:
        return candidate in merged or candidate in RESERVED_TOOL_NAMES

    for tool_name, tool in tools.items():
        registered_name = tool_name
        if is_taken(registered_name):
            registered_name = f"{prefix}_{tool_name}"
            suffix = 2
            while is_taken(registered_name):
                registered_name = f"{prefix}_{tool_name}_{suffix}"
                suffix += 1
        registered_tool = rename_tool(tool, registered_name) if registered_name != tool_name else tool
        merged[registered_name] = ExternalTool(
            tool=registered_tool,
            source="mcp",
            registered_name=registered_name,
            tool_name=tool_name,
            connector_id=connector_id,
            connector_name=connector_name,
            transport=transport,
        )
    return merged


def add_result_reader(base: Mapping[str, ExternalTool], store: McpResultStore) -> dict[str, ExternalTool]:
    merged = dict(base)
    merged["mcp_result_read"] = ExternalTool(
        tool=create_mcp_result_read_tool(store),
        source="mcp-result-reader",
        registered_name="mcp_result_read",
        tool_name="mcp_result_read",
    )
    return merged


def wrap_mcp_tools(
    tools: Mapping[str, Any],
    *,
    connector_name: str | None = None,
) -> dict[str, ExternalTool]:
    wrapped: dict[str, ExternalTool] = {}
    for registered_name, tool in tools.items():
        wrapped[registered_name] = ExternalTool(
            tool=tool,
            source="mcp",
            registered_name=registered_name,
            tool_name=_tool_name(tool, registered_name),
            connector_name=connector_name,
        )
    return wrapped
