from __future__ import annotations

import asyncio
import logging
from typing import Any
from urllib.parse import urlencode

from fastmcp import Client
from langchain.mcp import MCPAdapter

from agent_workbench.config import Settings


logger = logging.getLogger(__name__)


class WebSearchMcp:
    """Lazily discover Zhipu's web-search MCP tools.

    Discovery failures are intentionally non-fatal. Local workspace tools and
    normal chat remain available when the remote MCP endpoint is unavailable.
    """

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._tools: dict[str, Any] | None = None
        self._lock = asyncio.Lock()

    async def get_tools(self) -> dict[str, Any]:
        if not self.settings.zhipu_api_key:
            return {}
        if self._tools is not None:
            return self._tools

        async with self._lock:
            if self._tools is not None:
                return self._tools
            try:
                async with MCPAdapter(self._client()) as adapter:
                    tools = await adapter.list_tools()
                self._tools = {tool.name: tool for tool in tools}
            except Exception:
                logger.exception("Zhipu web-search MCP discovery failed")
                return {}
        return self._tools

    def _client(self) -> Client:
        url = self.settings.zhipu_web_search_mcp_url
        separator = "&" if "?" in url else "?"
        authenticated_url = f"{url}{separator}{urlencode({'Authorization': self.settings.zhipu_api_key})}"
        return Client(authenticated_url, mode="legacy")
