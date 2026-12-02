from uuid import UUID

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from agent_observability.models import (
    Conversation,
    ConversationSummary,
    Memory,
    MemoryJob,
    Message,
    User,
)


async def get_user_by_email(db: AsyncSession, email: str) -> User | None:
    return (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()


async def create_user(db: AsyncSession, email: str, password_hash: str) -> User:
    user = User(email=email, password_hash=password_hash)
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


async def create_conversation(db: AsyncSession, user_id: UUID, title: str | None = None) -> Conversation:
    conversation = Conversation(user_id=user_id, title=title)
    db.add(conversation)
    await db.commit()
    await db.refresh(conversation)
    return conversation


async def create_conversation_for_user(db: AsyncSession, user_id: UUID, title: str | None = None) -> Conversation:
    return await create_conversation(db, user_id, title or "新会话")


def title_from_first_message(content: str) -> str:
    return " ".join(content.split())[:80] or "新会话"


async def delete_conversation_for_user(db: AsyncSession, conversation_id: UUID, user_id: UUID) -> bool:
    result = await db.execute(
        delete(Conversation).where(
            Conversation.id == conversation_id,
            Conversation.user_id == user_id,
        )
    )
    await db.commit()
    return result.rowcount > 0


async def get_conversation_for_user(db: AsyncSession, conversation_id: UUID, user_id: UUID) -> Conversation | None:
    return (await db.execute(select(Conversation).where(Conversation.id == conversation_id, Conversation.user_id == user_id))).scalar_one_or_none()


async def list_conversations(db: AsyncSession, user_id: UUID, limit: int = 20, offset: int = 0) -> list[Conversation]:
    result = await db.execute(
        select(Conversation).where(Conversation.user_id == user_id).order_by(Conversation.updated_at.desc()).limit(limit).offset(offset)
    )
    return list(result.scalars())


async def save_message(db: AsyncSession, user_id: UUID, conversation_id: UUID, role: str, content: str, metadata: dict | None = None) -> Message:
    conversation = await get_conversation_for_user(db, conversation_id, user_id)
    if conversation is None:
        raise ValueError("conversation not found")
    message = Message(user_id=user_id, conversation_id=conversation_id, role=role, content=content, metadata_json=metadata or {})
    if role == "user" and conversation.title in (None, "新会话"):
        conversation.title = title_from_first_message(content)
    conversation.updated_at = func.now()
    db.add(message)
    await db.commit()
    await db.refresh(message)
    return message


async def list_recent_messages(db: AsyncSession, user_id: UUID, conversation_id: UUID, limit: int = 20) -> list[Message]:
    result = await db.execute(
        select(Message).where(Message.user_id == user_id, Message.conversation_id == conversation_id).order_by(Message.created_at.desc()).limit(limit)
    )
    return list(reversed(result.scalars().all()))


async def list_all_messages(db: AsyncSession, user_id: UUID, conversation_id: UUID) -> list[Message]:
    result = await db.execute(
        select(Message)
        .where(Message.user_id == user_id, Message.conversation_id == conversation_id)
        .order_by(Message.created_at.asc())
    )
    return list(result.scalars().all())


async def get_summary(db: AsyncSession, user_id: UUID, conversation_id: UUID) -> ConversationSummary | None:
    return (
        await db.execute(
            select(ConversationSummary).where(
                ConversationSummary.user_id == user_id,
                ConversationSummary.conversation_id == conversation_id,
            )
        )
    ).scalar_one_or_none()


async def upsert_summary(db: AsyncSession, user_id: UUID, conversation_id: UUID, content: str, covered_until_message_id: UUID | None = None) -> ConversationSummary:
    summary = await get_summary(db, user_id, conversation_id)
    if summary is None:
        summary = ConversationSummary(user_id=user_id, conversation_id=conversation_id, content=content, covered_until_message_id=covered_until_message_id)
        db.add(summary)
    else:
        summary.content = content
        summary.version += 1
        summary.covered_until_message_id = covered_until_message_id
    await db.commit()
    await db.refresh(summary)
    return summary


async def list_active_memories(db: AsyncSession, user_id: UUID, limit: int = 50) -> list[Memory]:
    result = await db.execute(select(Memory).where(Memory.user_id == user_id, Memory.status == "active").order_by(Memory.updated_at.desc()).limit(limit))
    return list(result.scalars())


async def create_memory(db: AsyncSession, user_id: UUID, content: str, category: str = "preference", source_conversation_id: UUID | None = None, embedding: str | None = None, metadata: dict | None = None) -> Memory:
    memory = Memory(user_id=user_id, content=content, category=category, source_conversation_id=source_conversation_id, embedding=embedding, metadata_json=metadata or {})
    db.add(memory)
    await db.commit()
    await db.refresh(memory)
    return memory


async def enqueue_job(db: AsyncSession, user_id: UUID, conversation_id: UUID, job_type: str, idempotency_key: str) -> MemoryJob:
    existing = (await db.execute(select(MemoryJob).where(MemoryJob.idempotency_key == idempotency_key))).scalar_one_or_none()
    if existing is not None:
        return existing
    job = MemoryJob(user_id=user_id, conversation_id=conversation_id, job_type=job_type, idempotency_key=idempotency_key)
    db.add(job)
    await db.commit()
    await db.refresh(job)
    return job


async def record_conversation_usage(
    db: AsyncSession,
    conversation: Conversation,
    input_tokens: int,
    output_tokens: int,
    context_window_tokens: int,
    compressed: bool = False,
    additional_input_tokens: int = 0,
    additional_output_tokens: int = 0,
    last_input_tokens: int | None = None,
    last_output_tokens: int | None = None,
) -> Conversation:
    conversation.input_tokens_total += max(0, input_tokens) + max(0, additional_input_tokens)
    conversation.output_tokens_total += max(0, output_tokens) + max(0, additional_output_tokens)
    conversation.last_input_tokens = max(
        0,
        input_tokens if last_input_tokens is None else last_input_tokens,
    )
    conversation.last_output_tokens = max(
        0,
        output_tokens if last_output_tokens is None else last_output_tokens,
    )
    conversation.context_window_tokens = context_window_tokens
    conversation.context_usage_ratio = (
        min(1.0, input_tokens / context_window_tokens)
        if context_window_tokens > 0
        else 0
    )
    if compressed:
        conversation.compression_count += 1
    await db.commit()
    await db.refresh(conversation)
    return conversation
