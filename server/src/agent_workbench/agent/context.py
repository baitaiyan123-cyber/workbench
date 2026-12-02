from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from agent_workbench.agent.content_schema import parts_to_plain_text
from agent_workbench.agent.prompts import SYSTEM_PROMPT
from agent_workbench.config import Settings
from agent_workbench.repositories import (
    get_conversation_summary,
    list_messages,
    upsert_conversation_summary,
)


logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ConversationContext:
    messages: list[dict[str, Any]]
    estimated_input_tokens: int
    context_window_tokens: int
    compressed: bool = False
    summary_input_tokens: int = 0
    summary_output_tokens: int = 0
    compression_count: int = 0


def estimated_text_tokens(content: str) -> int:
    return max(1, (len(content) + 3) // 4)


def estimate_context_tokens(
    system_prompt: str,
    memory_context: str,
    context_messages: list[dict[str, str]],
    current_query: str,
    skill_prompt: str = "",
) -> int:
    content_tokens = estimated_text_tokens(system_prompt)
    content_tokens += estimated_text_tokens(memory_context) if memory_context else 0
    content_tokens += estimated_text_tokens(skill_prompt) if skill_prompt else 0
    content_tokens += sum(
        estimated_text_tokens(str(item.get("content", "")))
        for item in context_messages
    )
    content_tokens += estimated_text_tokens(current_query)
    return content_tokens + (len(context_messages) + 2) * 4


def should_compress_context(
    input_tokens: int,
    output_reserve_tokens: int,
    context_window_tokens: int,
    threshold: float,
) -> bool:
    return input_tokens + output_reserve_tokens >= context_window_tokens * threshold


def messages_after_summary(messages: list[Any], summary: Any) -> list[Any]:
    if summary is None or summary.covered_until_message_id is None:
        return list(messages)
    for index, message in enumerate(messages):
        if message.id == summary.covered_until_message_id:
            return messages[index + 1 :]
    return list(messages)


def build_context_messages(
    summary: Any,
    messages: list[Any],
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
        {"role": message.role, "content": parts_to_plain_text(message.parts)}
        for message in recent_messages
    )
    return context


def build_agent_messages(
    context_messages: list[dict[str, str]],
    current_query: str,
    skill_prompt: str = "",
) -> list[dict[str, str]]:
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        *([{"role": "system", "content": skill_prompt}] if skill_prompt else []),
        *context_messages,
        {"role": "user", "content": current_query},
    ]


def split_messages_for_compression(
    messages: list[Any], recent_token_budget: int
) -> tuple[list[Any], list[Any]]:
    if not messages:
        return [], []
    if recent_token_budget <= 0:
        return list(messages), []

    recent: list[Any] = []
    used_tokens = 0
    for message in reversed(messages):
        message_tokens = estimated_text_tokens(parts_to_plain_text(message.parts))
        if used_tokens + message_tokens > recent_token_budget:
            break
        recent.append(message)
        used_tokens += message_tokens
    recent.reverse()
    return messages[: len(messages) - len(recent)], recent


def _extract_content(raw: Any) -> str:
    content = raw.get("content", "") if isinstance(raw, dict) else getattr(raw, "content", raw)
    if isinstance(content, list):
        return "".join(
            str(item.get("text", item)) if isinstance(item, dict) else str(item)
            for item in content
        )
    return str(content)


def _extract_usage(raw: Any) -> tuple[int, int]:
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
    messages: list[Any],
    previous_summary: str | None,
    llm: Any,
) -> tuple[str, int, int]:
    serialized = "\n".join(
        f"{message.role}: {parts_to_plain_text(message.parts)}" for message in messages
    )
    if llm is None:
        return "\n".join(
            [line for line in [previous_summary or "", serialized] if line]
        ), 0, 0

    response = await llm.ainvoke(
        [
            {
                "role": "system",
                "content": "用中文总结会话，保留用户目标、已确认事实、关键工具结果和未完成事项；不把推测写成事实。",
            },
            {
                "role": "user",
                "content": "\n".join(
                    [line for line in [previous_summary or "", serialized] if line]
                ),
            },
        ]
    )
    input_tokens, output_tokens = _extract_usage(response)
    return _extract_content(response), input_tokens, output_tokens


async def prepare_conversation_context(
    db: AsyncSession,
    *,
    user_id: Any,
    conversation_id: Any,
    current_message_id: Any,
    current_query: str,
    settings: Settings,
    summary_model: Any,
    memory_context: str = "",
    compression_count: int = 0,
    context_window_tokens: int | None = None,
    skill_prompt: str = "",
) -> ConversationContext:
    all_messages = await list_messages(db, conversation_id)
    summary = await get_conversation_summary(db, user_id, conversation_id)
    context_messages = build_context_messages(summary, all_messages, current_message_id)
    context_window = context_window_tokens or settings.model_context_window_tokens
    estimated_input_tokens = estimate_context_tokens(
        SYSTEM_PROMPT,
        memory_context,
        context_messages,
        current_query,
        skill_prompt=skill_prompt,
    )
    output_reserve = min(settings.model_output_token_reserve, max(1, context_window // 4))
    if not should_compress_context(
        estimated_input_tokens,
        output_reserve,
        context_window,
        settings.context_compression_threshold,
    ):
        return ConversationContext(
            build_agent_messages(context_messages, current_query, skill_prompt),
            estimated_input_tokens,
            context_window,
            compression_count=compression_count,
        )

    filtered_messages = [
        message for message in all_messages if message.id != current_message_id
    ]
    unsummarized_messages = messages_after_summary(filtered_messages, summary)
    target_context_tokens = max(
        1,
        int(context_window * settings.context_compression_threshold) - output_reserve,
    )
    fixed_context_tokens = estimate_context_tokens(
        SYSTEM_PROMPT,
        memory_context,
        [],
        current_query,
        skill_prompt=skill_prompt,
    )
    recent_budget = max(
        0,
        target_context_tokens - fixed_context_tokens - target_context_tokens // 2,
    )
    messages_to_summarize, _recent_messages = split_messages_for_compression(
        unsummarized_messages,
        recent_budget,
    )
    if not messages_to_summarize:
        return ConversationContext(
            build_agent_messages(context_messages, current_query, skill_prompt),
            estimated_input_tokens,
            context_window,
            compression_count=compression_count,
        )

    try:
        summary_content, summary_input_tokens, summary_output_tokens = (
            await build_conversation_summary_with_usage(
                messages_to_summarize,
                summary.content if summary else None,
                summary_model,
            )
        )
        await upsert_conversation_summary(
            db,
            user_id=user_id,
            conversation_id=conversation_id,
            content=summary_content,
            covered_until_message_id=messages_to_summarize[-1].id,
        )
        await db.commit()
    except Exception:
        await db.rollback()
        logger.exception("conversation context compression failed")
        return ConversationContext(
            build_agent_messages(context_messages, current_query, skill_prompt),
            estimated_input_tokens,
            context_window,
            compression_count=compression_count,
        )

    summary = await get_conversation_summary(db, user_id, conversation_id)
    context_messages = build_context_messages(summary, all_messages, current_message_id)
    estimated_input_tokens = estimate_context_tokens(
        SYSTEM_PROMPT,
        memory_context,
        context_messages,
        current_query,
        skill_prompt=skill_prompt,
    )
    return ConversationContext(
        build_agent_messages(context_messages, current_query, skill_prompt),
        estimated_input_tokens,
        context_window,
        compressed=True,
        summary_input_tokens=summary_input_tokens,
        summary_output_tokens=summary_output_tokens,
        compression_count=compression_count + 1,
    )
