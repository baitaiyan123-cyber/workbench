from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+asyncpg://agent:agent@127.0.0.1:5432/agent_observability"
    database_schema: str = "agent_workbench"
    zhipu_api_key: str | None = None
    zhipu_web_search_mcp_url: str = "https://open.bigmodel.cn/api/mcp/web_search/sse"
    model_context_window_tokens: int = 128_000
    context_compression_threshold: float = 0.60
    model_output_token_reserve: int = 4_096
    auth_cookie_name: str = "agent_workbench_session"
    session_ttl_days: int = 7
    session_secure: bool = False
    ws_auth_ttl_seconds: int = 60
    max_read_bytes: int = 2 * 1024 * 1024
    max_write_bytes: int = 2 * 1024 * 1024
    otel_exporter_otlp_endpoint: str | None = None
    mcp_default_sse_event_size_bytes: int = 8_388_608
    mcp_max_sse_event_size_bytes: int = 33_554_432
    minio_endpoint: str = "127.0.0.1:9000"
    minio_access_key: str = "minioadmin"
    minio_secret_key: str = "minioadmin"
    minio_bucket: str = "mcp-results"
    minio_secure: bool = False
    mcp_sse_event_size_overrides: dict[str, int] = Field(default_factory=dict)
    max_external_tool_rounds: int = 40
    max_workspace_tool_rounds: int = 32

    @model_validator(mode="after")
    def validate_external_tool_limits(self) -> "Settings":
        if self.mcp_default_sse_event_size_bytes <= 0:
            raise ValueError("MCP_DEFAULT_SSE_EVENT_SIZE_BYTES must be positive")
        if self.mcp_max_sse_event_size_bytes < self.mcp_default_sse_event_size_bytes:
            raise ValueError("MCP_MAX_SSE_EVENT_SIZE_BYTES must be >= default")
        if self.max_external_tool_rounds <= 0:
            raise ValueError("MAX_EXTERNAL_TOOL_ROUNDS must be positive")
        if self.max_workspace_tool_rounds <= 0:
            raise ValueError("MAX_WORKSPACE_TOOL_ROUNDS must be positive")
        return self


def load_settings() -> Settings:
    settings = Settings()
    if settings.database_schema != "agent_workbench":
        raise ValueError("DATABASE_SCHEMA must be agent_workbench")
    if settings.max_read_bytes <= 0 or settings.max_write_bytes <= 0:
        raise ValueError("file size limits must be positive")
    if settings.model_context_window_tokens <= 0:
        raise ValueError("MODEL_CONTEXT_WINDOW_TOKENS must be positive")
    if settings.model_output_token_reserve <= 0:
        raise ValueError("MODEL_OUTPUT_TOKEN_RESERVE must be positive")
    if not 0 < settings.context_compression_threshold < 1:
        raise ValueError("CONTEXT_COMPRESSION_THRESHOLD must be between 0 and 1")
    return settings

