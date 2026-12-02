from typing import Any

from agent_observability.models import Message


def estimated_text_tokens(content: str) -> int:
    return max(1, (len(content) + 3) // 4)


def estimated_tokens(messages: list[Message]) -> int:
    return sum(estimated_text_tokens(message.content) for message in messages)


def estimate_context_tokens(
    system_prompt: str,
    memory_context: str,
    context_messages: list[dict[str, str]],
    current_query: str,
) -> int:
    content_tokens = estimated_text_tokens(system_prompt)
    content_tokens += estimated_text_tokens(memory_context) if memory_context else 0
    content_tokens += sum(estimated_text_tokens(item.get("content", "")) for item in context_messages)
    content_tokens += estimated_text_tokens(current_query)
    return content_tokens + (len(context_messages) + 2) * 4


def should_compress_context(
    input_tokens: int,
    output_reserve_tokens: int,
    context_window_tokens: int,
    threshold: float,
) -> bool:
    return input_tokens + output_reserve_tokens >= context_window_tokens * threshold


def messages_after_summary(messages: list[Message], summary: Any) -> list[Message]:
    if summary is None or summary.covered_until_message_id is None:
        return list(messages)
    for index, message in enumerate(messages):
        if message.id == summary.covered_until_message_id:
            return messages[index + 1:]
    return list(messages)


def build_context_messages(
    summary: Any,
    messages: list[Message],
    current_message_id: Any = None,
) -> list[dict[str, str]]:
    filtered_messages = [
        message for message in messages if message.id != current_message_id
    ]
    recent_messages = messages_after_summary(filtered_messages, summary)

    context: list[dict[str, str]] = []
    if summary is not None and summary.content:
        context.append({"role": "system", "content": f"会话摘要：{summary.content}"})
    context.extend(
        {"role": message.role, "content": message.content}
        for message in recent_messages
    )
    return context


def split_messages_for_compression(
    messages: list[Message], recent_token_budget: int
) -> tuple[list[Message], list[Message]]:
    if not messages:
        return [], []
    if recent_token_budget <= 0:
        return list(messages), []

    recent: list[Message] = []
    used_tokens = 0
    for message in reversed(messages):
        message_tokens = estimated_text_tokens(message.content)
        if used_tokens + message_tokens > recent_token_budget:
            break
        recent.append(message)
        used_tokens += message_tokens
    recent.reverse()
    return messages[: len(messages) - len(recent)], recent


async def should_summarize(messages: list[Message], existing_summary: Any, message_threshold: int = 12, token_threshold: int = 3000) -> bool:
    if not messages:
        return False
    if existing_summary is not None and existing_summary.covered_until_message_id == messages[-1].id:
        return False
    return len(messages) >= message_threshold or estimated_tokens(messages) >= token_threshold


async def build_conversation_summary(messages: list[Message], previous_summary: str | None, llm: Any = None) -> str:
    content, _, _ = await build_conversation_summary_with_usage(
        messages,
        previous_summary,
        llm,
    )
    return content


def _extract_summary_usage(raw: Any) -> tuple[int, int]:
    usage = getattr(raw, "usage_metadata", None)
    if not usage and isinstance(raw, dict):
        usage = raw.get("usage_metadata")
    if not usage:
        metadata = getattr(raw, "response_metadata", None)
        if not metadata and isinstance(raw, dict):
            metadata = raw.get("response_metadata")
        usage = (metadata or {}).get("token_usage", {})
    return (
        int(usage.get("input_tokens", usage.get("prompt_tokens", 0)) or 0),
        int(usage.get("output_tokens", usage.get("completion_tokens", 0)) or 0),
    )


async def build_conversation_summary_with_usage(
    messages: list[Message],
    previous_summary: str | None,
    llm: Any = None,
) -> tuple[str, int, int]:
    if llm is not None:
        result = await llm.ainvoke([
            {"role": "system", "content": "用中文总结会话，保留用户目标、已确认事实、未完成事项、关键工具结果；不把推断写成事实。"},
            {"role": "user", "content": (previous_summary or "") + "\n" + "\n".join(f"{m.role}: {m.content}" for m in messages)},
        ])
        return str(getattr(result, "content", result)), *_extract_summary_usage(result)
    lines = [f"{message.role}: {message.content}" for message in messages[-12:]]
    return "\n".join(lines), 0, 0
