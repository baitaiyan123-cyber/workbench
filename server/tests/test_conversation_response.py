from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

from agent_workbench.schemas import ConversationResponse


def test_conversation_response_exposes_persisted_context_usage():
    now = datetime.now(UTC)
    conversation = SimpleNamespace(
        id=uuid4(),
        workspace_id=None,
        title="会话",
        status="active",
        last_run_id=None,
        created_at=now,
        updated_at=now,
        last_input_tokens=10000,
        last_output_tokens=200,
        context_window_tokens=100000,
        context_usage_ratio=0.1,
        compression_count=1,
    )

    response = ConversationResponse.model_validate(conversation)

    assert response.last_input_tokens == 10000
    assert response.last_output_tokens == 200
    assert response.context_window_tokens == 100000
    assert response.context_usage_ratio == 0.1
    assert response.compression_count == 1


def test_message_response_exposes_parts_not_content():
    from agent_workbench.schemas import MessageResponse

    now = datetime.now(UTC)
    message = SimpleNamespace(
        id=uuid4(),
        run_id=None,
        role="assistant",
        parts=[{"type": "markdown", "content": "你好"}],
        status="completed",
        input_tokens=None,
        output_tokens=None,
        created_at=now,
    )

    response = MessageResponse.model_validate(message)
    dumped = response.model_dump()

    assert dumped["parts"] == [{"type": "markdown", "content": "你好"}]
    assert "content" not in dumped
