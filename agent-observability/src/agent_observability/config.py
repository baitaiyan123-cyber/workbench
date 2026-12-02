from dataclasses import dataclass
import os


@dataclass(frozen=True)
class Settings:
    database_url: str
    openai_api_key: str | None
    openai_base_url: str
    openai_model: str
    model_context_window_tokens: int
    context_compression_threshold: float
    model_output_token_reserve: int
    auth_cookie_name: str
    session_ttl_days: int
    session_secure: bool
    embedding_base_url: str | None
    embedding_api_key: str | None
    embedding_model: str | None
    embedding_dimensions: int | None
    memory_top_k: int
    memory_similarity_threshold: float


def load_settings() -> Settings:
    embedding_dimensions = os.getenv("EMBEDDING_DIMENSIONS")
    compression_threshold = float(os.getenv("CONTEXT_COMPRESSION_THRESHOLD", "0.60"))
    if not 0 < compression_threshold < 1:
        raise ValueError("CONTEXT_COMPRESSION_THRESHOLD must be between 0 and 1")

    return Settings(
        database_url=os.getenv(
            "DATABASE_URL",
            "postgresql+asyncpg://agent:agent@127.0.0.1:5432/agent_observability",
        ),
        openai_api_key=os.getenv("OPENAI_API_KEY") or None,
        openai_base_url=os.getenv("OPENAI_BASE_URL", "http://127.0.0.1:8080/v1"),
        openai_model=os.getenv("OPENAI_MODEL", "GPT-5.6-Luna"),
        model_context_window_tokens=int(
            os.getenv("MODEL_CONTEXT_WINDOW_TOKENS", "128000")
        ),
        context_compression_threshold=compression_threshold,
        model_output_token_reserve=int(
            os.getenv("MODEL_OUTPUT_TOKEN_RESERVE", "4096")
        ),
        auth_cookie_name=os.getenv("AUTH_COOKIE_NAME", "agent_session"),
        session_ttl_days=int(os.getenv("SESSION_TTL_DAYS", "7")),
        session_secure=os.getenv("SESSION_SECURE", "false").lower() == "true",
        embedding_base_url=os.getenv("EMBEDDING_BASE_URL") or None,
        embedding_api_key=os.getenv("EMBEDDING_API_KEY") or None,
        embedding_model=os.getenv("EMBEDDING_MODEL") or None,
        embedding_dimensions=(
            int(embedding_dimensions) if embedding_dimensions else None
        ),
        memory_top_k=int(os.getenv("MEMORY_TOP_K", "5")),
        memory_similarity_threshold=float(
            os.getenv("MEMORY_SIMILARITY_THRESHOLD", "0.75")
        ),
    )
