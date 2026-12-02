from __future__ import annotations

import logging
import re
from collections.abc import Mapping, Sequence
from typing import Any

from fastmcp import Client
from langchain.mcp import MCPAdapter
from langchain_core.tools import StructuredTool

from agent_workbench.agent.model import WORKSPACE_TOOL_DEFINITIONS


logger = logging.getLogger(__name__)


RESERVED_TOOL_NAMES: frozenset[str] = frozenset(
    definition["function"]["name"] for definition in WORKSPACE_TOOL_DEFINITIONS
)


def sanitize_tool_prefix(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9_-]+", "_", name).strip("_")[:32] or "connector"


def rename_tool(tool: Any, name: str) -> Any:
    model_copy = getattr(tool, "model_copy", None)
    if callable(model_copy):
        return model_copy(update={"name": name})
    return StructuredTool.from_function(
        func=tool.func,
        name=name,
        description=tool.description,
        args_schema=tool.args_schema,
    )


def merge_connector_tools(
    base: Mapping[str, Any],
    connector_name: str,
    tools: Mapping[str, Any],
) -> dict[str, Any]:
    merged: dict[str, Any] = dict(base)
    prefix = sanitize_tool_prefix(connector_name)

    def is_taken(candidate: str) -> bool:
        return candidate in merged or candidate in RESERVED_TOOL_NAMES

    for original_name, tool in tools.items():
        candidate = original_name
        if is_taken(candidate):
            candidate = f"{prefix}_{original_name}"
            suffix = 2
            while is_taken(candidate):
                candidate = f"{prefix}_{original_name}_{suffix}"
                suffix += 1
        merged[candidate] = rename_tool(tool, candidate) if candidate != original_name else tool
    return merged


def merge_runtime_tools(
    base: Mapping[str, Any],
    connector_id: str,
    connector_name: str,
    tools: Mapping[str, Any],
) -> dict[str, Any]:
    """Merge tools discovered by the persistent runtime under a stable connector name."""
    del connector_id
    return merge_connector_tools(base, connector_name, tools)


async def discover_connector_tools(url: str) -> dict[str, Any]:
    try:
        async with MCPAdapter(Client(url)) as adapter:
            tools = await adapter.list_tools()
        return {tool.name: tool for tool in tools}
    except Exception:
        logger.exception("Connector MCP discovery failed for %s", url)
        return {}


async def build_connector_tools(
    connectors: Sequence[tuple[str, str]],
    *,
    base: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    merged: dict[str, Any] = dict(base) if base is not None else {}
    for name, url in connectors:
        tools = await discover_connector_tools(url)
        merged = merge_connector_tools(merged, name, tools)
    return merged
