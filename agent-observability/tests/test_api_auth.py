from fastapi.testclient import TestClient

from agent_observability.app import fastapi_app


def test_protected_agent_endpoint_requires_login():
    with TestClient(fastapi_app) as client:
        response = client.post("/agent-call", json={"query": "你好"})
    assert response.status_code == 401
