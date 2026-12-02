from types import SimpleNamespace
from uuid import uuid4

from agent_workbench.agent.context import (
    build_conversation_summary_with_usage,
    build_context_messages,
    estimate_context_tokens,
    messages_after_summary,
    should_compress_context,
    split_messages_for_compression,
)


def make_messages(count: int):
    return [
        SimpleNamespace(
            id=uuid4(),
            role="user",
            parts=[{"type": "markdown", "content": f"消息 {index}"}],
        )
        for index in range(count)
    ]


def test_context_estimate_includes_prompt_summary_history_and_query():
    estimate = estimate_context_tokens(
        "系统提示词",
        "用户喜欢咖啡",
        [{"role": "user", "content": "历史问题"}],
        "当前问题",
    )

    assert estimate > 0


def test_should_compress_uses_output_reserve_and_threshold():
    assert should_compress_context(600, 100, 1000, 0.60)
    assert not should_compress_context(499, 100, 1000, 0.60)


def test_context_messages_use_summary_and_messages_after_coverage():
    messages = make_messages(4)
    summary = SimpleNamespace(
        content="用户计划学习 Python",
        covered_until_message_id=messages[1].id,
    )

    context = build_context_messages(summary, messages)

    assert context[0] == {"role": "system", "content": "会话摘要：用户计划学习 Python"}
    assert [item["content"] for item in context[1:]] == ["消息 2", "消息 3"]


def test_messages_after_summary_returns_all_messages_without_summary():
    messages = make_messages(3)

    assert messages_after_summary(messages, None) == messages


def test_split_messages_keeps_recent_tail_within_token_budget():
    messages = make_messages(10)

    to_summarize, recent = split_messages_for_compression(messages, recent_token_budget=6)

    assert len(to_summarize) == 4
    assert [item.parts[0]["content"] for item in recent] == [
        "消息 4",
        "消息 5",
        "消息 6",
        "消息 7",
        "消息 8",
        "消息 9",
    ]


def test_context_builds_from_message_parts():
    messages = [
        SimpleNamespace(
            id=uuid4(),
            role="user",
            parts=[{"type": "markdown", "content": "你好"}],
        ),
        SimpleNamespace(
            id=uuid4(),
            role="assistant",
            parts=[
                {"type": "code", "language": "python", "content": "print(1)"},
                {"type": "markdown", "content": "完成"},
            ],
        ),
    ]

    context = build_context_messages(None, messages)

    assert context == [
        {"role": "user", "content": "你好"},
        {"role": "assistant", "content": "print(1)\n完成"},
    ]


async def test_compression_serializes_parts_plain_text():
    messages = [
        SimpleNamespace(
            role="user", parts=[{"type": "markdown", "content": "目标：写周报"}]
        ),
        SimpleNamespace(
            role="assistant", parts=[{"type": "markdown", "content": "已完成"}]
        ),
    ]

    summary, input_tokens, output_tokens = (
        await build_conversation_summary_with_usage(messages, None, None)
    )

    assert "user: 目标：写周报" in summary
    assert "assistant: 已完成" in summary
    assert "markdown" not in summary
    assert input_tokens == 0
    assert output_tokens == 0
