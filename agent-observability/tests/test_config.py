from agent_observability.config import load_settings


def test_database_and_auth_defaults(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("AUTH_COOKIE_NAME", raising=False)

    settings = load_settings()

    assert settings.database_url.startswith("postgresql+asyncpg://")
    assert settings.auth_cookie_name == "agent_session"
    assert settings.session_ttl_days == 7
