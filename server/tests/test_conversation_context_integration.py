from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest

from agent_workbench.agent.context import prepare_conversation_context
from agent_workbench.config import Settings


def make_settings() -> Settings:
    return Settings(
        model_context_window_tokens=100,
        context_compression_threshold=0.60,
        model_output_token_reserve=10,
    )


def make_messages(count: int):
    return [
        SimpleNamespace(
            id=uuid4(),
            role="user" if index % 2 == 0 else "assistant",
            parts=[{"type": "markdown", "content": f"历史消息 {index} " * 4}],
        )
        for index in range(count)
    ]


@pytest.mark.asyncio
async def test_prepare_context_compresses_old_messages_and_keeps_current_query():
    messages = make_messages(8)
    current_message = messages[-1]
    summary_model = AsyncMock(
        ainvoke=AsyncMock(
            return_value=SimpleNamespace(
                content="用户要创建网站",
                usage_metadata={"input_tokens": 20, "output_tokens": 8},
            )
        )
    )
    updated_summary = SimpleNamespace(
        content="用户要创建网站",
        covered_until_message_id=messages[3].id,
    )
    db = SimpleNamespace(commit=AsyncMock(), rollback=AsyncMock())

    with (
        patch("agent_workbench.agent.context.list_messages", new=AsyncMock(return_value=messages)),
        patch(
            "agent_workbench.agent.context.get_conversation_summary",
            new=AsyncMock(side_effect=[None, updated_summary]),
        ),
        patch("agent_workbench.agent.context.upsert_conversation_summary", new=AsyncMock()) as upsert,
    ):
        result = await prepare_conversation_context(
            db,
            user_id=uuid4(),
            conversation_id=uuid4(),
            current_message_id=current_message.id,
            current_query="可以",
            settings=make_settings(),
            summary_model=summary_model,
        )

    assert result.compressed is True
    assert result.messages[0]["role"] == "system"
    assert any(item["content"] == "会话摘要：用户要创建网站" for item in result.messages)
    assert result.messages[-1] == {"role": "user", "content": "可以"}
    assert result.summary_input_tokens == 20
    assert result.summary_output_tokens == 8
    upsert.assert_awaited_once()
    db.commit.assert_awaited_once()


@pytest.mark.asyncio
async def test_prepare_context_uses_override_context_window():
    messages = make_messages(2)
    current_message = messages[-1]
    db = SimpleNamespace(commit=AsyncMock(), rollback=AsyncMock())

    with (
        patch("agent_workbench.agent.context.list_messages", new=AsyncMock(return_value=messages)),
        patch("agent_workbench.agent.context.get_conversation_summary", new=AsyncMock(return_value=None)),
    ):
        result = await prepare_conversation_context(
            db,
            user_id=uuid4(),
            conversation_id=uuid4(),
            current_message_id=current_message.id,
            current_query="继续",
            settings=make_settings(),
            summary_model=None,
            context_window_tokens=4_000,
        )

    assert result.context_window_tokens == 4_000


@pytest.mark.asyncio
async def test_prepare_context_falls_back_when_summary_model_fails():
    messages = make_messages(8)
    db = SimpleNamespace(commit=AsyncMock(), rollback=AsyncMock())
    summary_model = AsyncMock()
    summary_model.ainvoke.side_effect = RuntimeError("summary unavailable")

    with (
        patch("agent_workbench.agent.context.list_messages", new=AsyncMock(return_value=messages)),
        patch(
            "agent_workbench.agent.context.get_conversation_summary",
            new=AsyncMock(return_value=None),
        ),
        patch("agent_workbench.agent.context.upsert_conversation_summary", new=AsyncMock()) as upsert,
    ):
        result = await prepare_conversation_context(
            db,
            user_id=uuid4(),
            conversation_id=uuid4(),
            current_message_id=messages[-1].id,
            current_query="继续",
            settings=make_settings(),
            summary_model=summary_model,
        )

    assert result.compressed is False
    assert result.messages[-1] == {"role": "user", "content": "继续"}
    db.rollback.assert_awaited_once()
    upsert.assert_not_awaited()
