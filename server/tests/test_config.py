import pytest
from pydantic import ValidationError


def test_settings_reject_invalid_sse_and_round_limits():
    from agent_workbench.config import Settings

    with pytest.raises(ValidationError):
        Settings(mcp_default_sse_event_size_bytes=0)
    with pytest.raises(ValidationError):
        Settings(mcp_default_sse_event_size_bytes=1024, mcp_max_sse_event_size_bytes=512)
    with pytest.raises(ValidationError):
        Settings(max_external_tool_rounds=0)
    with pytest.raises(ValidationError):
        Settings(max_workspace_tool_rounds=0)


def test_default_external_tool_round_limit_is_fifteen():
    from agent_workbench.config import Settings

    assert Settings().max_external_tool_rounds == 40


def test_default_database_uses_current_postgres_service(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)

    from agent_workbench.config import load_settings

    settings = load_settings()

    assert settings.database_url == "postgresql+asyncpg://agent:agent@127.0.0.1:5432/agent_observability"
    assert settings.database_schema == "agent_workbench"


def test_default_file_limits_are_bounded(monkeypatch):
    monkeypatch.delenv("MAX_READ_BYTES", raising=False)
    monkeypatch.delenv("MAX_WRITE_BYTES", raising=False)

    from agent_workbench.config import load_settings

    settings = load_settings()

    assert settings.max_read_bytes == 2 * 1024 * 1024
    assert settings.max_write_bytes == 2 * 1024 * 1024


def test_context_compression_defaults(monkeypatch):
    monkeypatch.delenv("MODEL_CONTEXT_WINDOW_TOKENS", raising=False)
    monkeypatch.delenv("CONTEXT_COMPRESSION_THRESHOLD", raising=False)
    monkeypatch.delenv("MODEL_OUTPUT_TOKEN_RESERVE", raising=False)

    from agent_workbench.config import load_settings

    settings = load_settings()

    assert settings.model_context_window_tokens == 128000
    assert settings.context_compression_threshold == 0.60
    assert settings.model_output_token_reserve == 4096


def test_context_compression_rejects_invalid_values(monkeypatch):
    monkeypatch.setenv("CONTEXT_COMPRESSION_THRESHOLD", "1")

    from agent_workbench.config import load_settings

    try:
        load_settings()
    except ValueError as error:
        assert "CONTEXT_COMPRESSION_THRESHOLD" in str(error)
    else:
        raise AssertionError("invalid compression threshold should fail")

