from types import SimpleNamespace
from uuid import uuid4

import pytest

from agent_observability.agent import parse_model_context_window
from agent_observability.models import Message
from agent_observability.summarization import (
    build_context_messages,
    estimate_context_tokens,
    split_messages_for_compression,
    should_compress_context,
)


def make_messages(count: int) -> list[Message]:
    return [Message(id=uuid4(), role="user", content=f"消息 {index}") for index in range(count)]


def test_model_context_window_reads_common_provider_fields():
    payload = {"data": [{"id": "GPT-5.6-Luna", "context_length": 131072}]}

    assert parse_model_context_window(payload, "GPT-5.6-Luna") == 131072


def test_context_compression_uses_reserved_output_tokens():
    assert should_compress_context(600, 100, 1000, 0.6)
    assert not should_compress_context(499, 100, 1000, 0.6)


def test_context_messages_use_summary_and_only_messages_after_covered_point():
    messages = make_messages(4)
    summary = SimpleNamespace(
        content="用户计划学习 Python",
        covered_until_message_id=messages[1].id,
    )

    context = build_context_messages(summary, messages)

    assert context[0] == {"role": "system", "content": "会话摘要：用户计划学习 Python"}
    assert [item["content"] for item in context[1:]] == ["消息 2", "消息 3"]


def test_split_messages_keeps_recent_tail_for_the_next_request():
    messages = make_messages(10)

    to_summarize, recent = split_messages_for_compression(messages, recent_token_budget=6)

    assert len(to_summarize) == 4
    assert [item.content for item in recent] == [
        "消息 4",
        "消息 5",
        "消息 6",
        "消息 7",
        "消息 8",
        "消息 9",
    ]


def test_split_messages_compresses_by_tokens_without_a_message_count_limit():
    messages = make_messages(8)

    to_summarize, recent = split_messages_for_compression(messages, recent_token_budget=4)

    assert to_summarize
    assert recent
    assert len(to_summarize) + len(recent) == len(messages)


def test_context_token_estimate_includes_summary_memory_and_current_query():
    estimate = estimate_context_tokens(
        system_prompt="系统提示",
        memory_context="用户喜欢咖啡",
        context_messages=[{"role": "user", "content": "历史问题"}],
        current_query="当前问题",
    )

    assert estimate > 0
