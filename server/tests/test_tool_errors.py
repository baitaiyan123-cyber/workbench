import pytest

from agent_workbench.agent.tool_errors import classify_tool_error, fingerprint, redact_text


class SSEError(Exception):
    pass


def test_sse_error_in_exception_chain_is_too_large():
    inner = SSEError("Server-sent event exceeded the 1048576 byte limit.")
    try:
        raise RuntimeError("tool invoke failed") from inner
    except RuntimeError as exc:
        failure = classify_tool_error(exc, connector_name="lanhu-mcp", tool_name="analyze_design")
    assert failure.error_code == "MCP_SSE_EVENT_TOO_LARGE"
    assert failure.retryable is False
    assert "返回数据过大" in failure.user_message


def test_timeout_auth_not_found_connection_and_unknown():
    assert classify_tool_error(TimeoutError("timed out")).error_code == "MCP_TIMEOUT"
    assert classify_tool_error(TimeoutError("timed out")).retryable is True
    assert classify_tool_error(RuntimeError("401 Unauthorized")).error_code == "MCP_AUTH_FAILED"
    assert classify_tool_error(RuntimeError("tool not found")).error_code == "MCP_TOOL_NOT_FOUND"
    assert classify_tool_error(RuntimeError("connection refused")).error_code == "MCP_CONNECTION_FAILED"
    assert classify_tool_error(RuntimeError("weird")).error_code == "MCP_PROTOCOL_ERROR"


def test_missing_mcp_result_is_classified_separately_and_can_continue():
    failure = classify_tool_error(KeyError("MCP 结果不存在"), tool_name="mcp_result_read")

    assert failure.error_code == "MCP_RESULT_NOT_FOUND"
    assert failure.user_message == "MCP 结果不存在，请基于已有结果继续回答"
    assert failure.retryable is True


def test_redact_text_removes_credentials():
    text = "Authorization: Bearer abc123\napi_key=secret\ntoken=xyz cookie=sid"
    redacted = redact_text(text)
    assert "abc123" not in redacted and "secret" not in redacted and "xyz" not in redacted
    assert "[REDACTED]" in redacted


def test_fingerprint_normalizes_argument_order_but_distinguishes_values():
    first = fingerprint("analyze_design", {"b": 2, "a": {"y": 1, "x": 2}})
    second = fingerprint("analyze_design", {"a": {"x": 2, "y": 1}, "b": 2})
    other = fingerprint("analyze_design", {"a": 1, "b": 2})
    assert first == second
    assert first != other


def test_classifies_storage_errors_as_storage_unavailable():
    from agent_workbench.agent.mcp_results import McpStorageError

    failure = classify_tool_error(McpStorageError("connection refused"))

    assert failure.error_code == "STORAGE_UNAVAILABLE"
    assert "对象存储" in failure.user_message
    assert failure.retryable is True


def test_storage_classification_wins_over_connection_matching():
    from agent_workbench.agent.mcp_results import McpStorageError

    failure = classify_tool_error(McpStorageError("connect call failed; connection refused"))

    assert failure.error_code != "MCP_CONNECTION_FAILED"


def test_ensure_bucket_raises_friendly_error_when_minio_unreachable():
    from agent_workbench.agent.mcp_results import McpResultStore

    store = McpResultStore(
        endpoint="127.0.0.1:1",
        access_key="x",
        secret_key="x",
        bucket="mcp-results-dead-endpoint",
        secure=False,
    )

    with pytest.raises(RuntimeError, match="docker compose up -d"):
        store.ensure_bucket()
