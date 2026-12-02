import uuid

import pytest

from agent_workbench.agent.mcp_results import McpResultStore
from agent_workbench.config import Settings


@pytest.fixture(scope="session")
def minio_store() -> McpResultStore:
    settings = Settings()
    store = McpResultStore(
        endpoint=settings.minio_endpoint,
        access_key=settings.minio_access_key,
        secret_key=settings.minio_secret_key,
        bucket=f"mcp-results-test-{uuid.uuid4().hex}",
        secure=settings.minio_secure,
    )
    store.ensure_bucket()
    yield store
    store.drop_bucket()
