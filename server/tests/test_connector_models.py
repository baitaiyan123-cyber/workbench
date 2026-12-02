import pytest
from pydantic import ValidationError

from agent_workbench.connectors.models import ConnectorRuntimeView, ConnectorTarget


def test_connector_target_accepts_remote_and_stdio_shapes():
    remote = ConnectorTarget(
        id="remote-1",
        name="搜索",
        source="remote",
        transport="streamable-http",
        url="https://example.com/mcp",
        bearer_token="token",
    )
    local = ConnectorTarget(
        id="local-1",
        name="本地",
        source="package",
        transport="stdio",
        command="node",
        args=["server.js"],
        cwd="/tmp/server",
        env={},
    )

    assert remote.url == "https://example.com/mcp"
    assert local.command == "node"


def test_connector_target_rejects_invalid_sse_limit():
    with pytest.raises(ValidationError):
        ConnectorTarget(id="c", name="c", source="remote", transport="streamable-http", url="https://x/mcp", max_sse_event_size_bytes=0)
    with pytest.raises(ValidationError):
        ConnectorTarget(id="c", name="c", source="remote", transport="streamable-http", url="https://x/mcp", max_sse_event_size_bytes=33_554_433)


def test_runtime_view_defaults_tool_count_to_zero():
    view = ConnectorRuntimeView(connector_id="local-1", status="closed")

    assert view.tool_count == 0
