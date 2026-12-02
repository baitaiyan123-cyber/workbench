import json
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx

from agent_workbench.app import app
from agent_workbench.auth import get_current_user
from agent_workbench.db import get_db
from agent_workbench.models import AgentRun, Conversation, Message


class FakeResult:
    def __init__(self, scalar=None, items=None):
        self._scalar = scalar
        self._items = items or []

    def scalar_one_or_none(self):
        return self._scalar

    def scalars(self):
        return self._items


class FakeDb:
    def __init__(self):
        self.results = []
        self.added = []

    async def execute(self, _statement):
        return self.results.pop(0)

    def add(self, obj):
        self.added.append(obj)

    async def flush(self):
        now = datetime.now(UTC)
        for obj in self.added:
            if getattr(obj, "id", None) is None:
                obj.id = uuid4()
            if getattr(obj, "created_at", None) is None:
                obj.created_at = now
            if getattr(obj, "updated_at", None) is None:
                obj.updated_at = now

    async def commit(self):
        pass

    async def get(self, model, key):
        for obj in self.added:
            if isinstance(obj, model) and obj.id == key:
                return obj
        return None


class FakeSessionFactory:
    def __init__(self, db):
        self.db = db

    def __call__(self):
        return self

    async def __aenter__(self):
        return self.db

    async def __aexit__(self, *exc):
        return False


async def test_post_run_stores_user_message_as_markdown_part():
    user = SimpleNamespace(id=uuid4(), email="api@example.com")
    conversation = Conversation(
        id=uuid4(), user_id=user.id, workspace_id=None, title="新会话"
    )
    db = FakeDb()
    context = SimpleNamespace(
        messages=[],
        estimated_input_tokens=10,
        context_window_tokens=128_000,
        compressed=False,
        compression_count=0,
        summary_input_tokens=0,
        summary_output_tokens=0,
    )
    run_manager = SimpleNamespace(
        prepare_context=AsyncMock(return_value=context),
        start=AsyncMock(),
    )
    original_run_manager = getattr(app.state, "run_manager", None)
    original_session_factory = getattr(app.state, "session_factory", None)
    app.state.run_manager = run_manager
    app.state.session_factory = FakeSessionFactory(db)
    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_db] = lambda: db

    try:
        db.results = [
            FakeResult(scalar=conversation),
            FakeResult(scalar=conversation),
        ]
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            post_response = await client.post(
                f"/api/conversations/{conversation.id}/runs",
                json={
                    "content": "帮我分析这个项目",
                    "model": {
                        "base_url": "https://api.example.com/v1",
                        "api_key": "test-key",
                        "model_name": "test-model",
                    },
                },
            )
            assert post_response.status_code == 200, post_response.text

            db.results = [
                FakeResult(scalar=conversation),
                FakeResult(
                    items=[obj for obj in db.added if isinstance(obj, Message)]
                ),
            ]
            get_response = await client.get(
                f"/api/conversations/{conversation.id}/messages"
            )
            assert get_response.status_code == 200, get_response.text
    finally:
        app.dependency_overrides.clear()
        if original_run_manager is not None:
            app.state.run_manager = original_run_manager
        if original_session_factory is not None:
            app.state.session_factory = original_session_factory

    messages = get_response.json()
    user_messages = [item for item in messages if item["role"] == "user"]
    assert len(user_messages) == 1
    assert user_messages[0]["parts"] == [
        {"type": "markdown", "content": "帮我分析这个项目"}
    ]
    assert "content" not in user_messages[0]


def test_stream_encodes_part_events():
    from agent_workbench.api.stream import encode_event

    started = encode_event(1, "assistant.part.started", {"index": 0, "type": "markdown"})
    delta = encode_event(2, "assistant.part.delta", {"index": 0, "text": "你"})
    completed = encode_event(
        3,
        "assistant.part.completed",
        {"index": 0, "part": {"type": "markdown", "content": "你好"}},
    )

    assert "event: assistant.part.started" in started
    assert json.dumps({"index": 0, "type": "markdown"}, ensure_ascii=False) in started
    assert "event: assistant.part.delta" in delta
    assert json.dumps({"index": 0, "text": "你"}, ensure_ascii=False) in delta
    assert "event: assistant.part.completed" in completed
    assert (
        json.dumps(
            {"index": 0, "part": {"type": "markdown", "content": "你好"}},
            ensure_ascii=False,
        )
        in completed
    )
