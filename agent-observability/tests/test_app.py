import prometheus_client
from fastapi.testclient import TestClient

prometheus_client.start_http_server = lambda *args, **kwargs: None

from agent_observability.agent import WeatherServiceError
from agent_observability import app as app_module


def test_health_and_metrics_are_exposed(monkeypatch):
    build_count = 0

    async def fake_build_graph(llm, weather_client):
        nonlocal build_count
        build_count += 1
        return object()

    monkeypatch.setattr(app_module.agent, "create_llm", lambda: object())
    monkeypatch.setattr(app_module.agent, "build_graph", fake_build_graph)

    with TestClient(app_module.fastapi_app) as client:
        response = client.get("/")
        health = client.get("/health")
        metrics = client.get("/metrics")
        assets = client.get("/static/styles.css")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert "Agent Observability" in response.text
    assert health.status_code == 200
    assert health.json() == {"message": "Hello World"}
    assert metrics.status_code == 200
    assert metrics.headers["content-type"].startswith("text/plain")
    assert "http_requests_total" in metrics.text
    assert assets.status_code == 200
    assert "--color" in assets.text
    assert build_count == 1


def test_invalid_agent_request_is_counted(monkeypatch):
    monkeypatch.setattr(app_module.agent, "create_llm", lambda: object())

    async def fake_build_graph(llm, weather_client):
        return None

    monkeypatch.setattr(app_module.agent, "build_graph", fake_build_graph)

    with TestClient(app_module.fastapi_app) as client:
        response = client.post("/agent-call", json={})
        metrics = client.get("/metrics")

    assert response.status_code == 422
    assert 'route="/agent-call"' in metrics.text


def test_weather_failure_returns_502(monkeypatch):
    class FailingGraph:
        async def ainvoke(self, state):
            raise WeatherServiceError("weather provider failed")

    monkeypatch.setattr(app_module.agent, "create_llm", lambda: object())

    async def fake_build_graph(llm, weather_client):
        return FailingGraph()

    monkeypatch.setattr(app_module.agent, "build_graph", fake_build_graph)

    with TestClient(app_module.fastapi_app) as client:
        register = client.post(
            "/auth/register",
            json={
                "email": "weather-failure@example.com",
                "password": "correct-password",
                "confirm_password": "correct-password",
            },
        )
        assert register.status_code in (201, 409)
        response = client.post(
            "/agent-call",
            json={"query": "Weather in Paris"},
        )

    assert response.status_code == 502
