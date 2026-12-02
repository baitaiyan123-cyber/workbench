from dataclasses import dataclass
import json
from typing import Any
from uuid import UUID

import httpx
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from agent_observability.config import Settings
from agent_observability.models import Memory
from agent_observability.repositories import create_memory, list_active_memories


@dataclass(frozen=True)
class MemoryCandidate:
    content: str
    category: str = "preference"
    confidence: float = 1.0


class MemoryExtractionItem(BaseModel):
    content: str
    category: str = "preference"
    confidence: float = Field(default=1.0, ge=0, le=1)


class MemoryExtractionResult(BaseModel):
    memories: list[MemoryExtractionItem] = Field(default_factory=list)


def _content(raw: Any) -> str:
    if isinstance(raw, str):
        return raw.strip()
    if isinstance(raw, dict):
        return str(raw.get("content", "")).strip()
    return str(getattr(raw, "content", "")).strip()


def normalize_candidate(candidate: MemoryCandidate) -> MemoryCandidate | None:
    content = " ".join(candidate.content.split())
    if not content or len(content) > 1000 or candidate.confidence < 0.7:
        return None
    return MemoryCandidate(content=content, category=candidate.category or "other", confidence=candidate.confidence)


def embedding_endpoint(base_url: str) -> str:
    return base_url.rstrip("/")


async def extract_memory_candidates(llm: Any, user_message: str, assistant_message: str) -> list[MemoryCandidate]:
    """Use a dedicated structured-output model when configured.

    The explicit-memory fallback keeps local development deterministic while
    still requiring the user to ask the assistant to remember something.
    """
    if llm is None:
        lowered = user_message.lower()
        if "请记住" in user_message or "记住" in user_message or "remember" in lowered:
            candidate = normalize_candidate(MemoryCandidate(user_message))
            return [candidate] if candidate else []
        return []

    structured = llm.with_structured_output(MemoryExtractionResult)
    result = await structured.ainvoke([
        {"role": "system", "content": "判断用户消息是否包含应长期保存的稳定事实、偏好或约束。只返回明确表达，不保存临时问题。"},
        {"role": "user", "content": json.dumps({"user": user_message, "assistant": assistant_message}, ensure_ascii=False)},
    ])
    raw_items = result.get("memories", []) if isinstance(result, dict) else getattr(result, "memories", [])
    candidates = []
    for item in raw_items:
        category = getattr(item, "category", None) or (item.get("category", "preference") if isinstance(item, dict) else "preference")
        confidence = getattr(item, "confidence", None) or (item.get("confidence", 1.0) if isinstance(item, dict) else 1.0)
        candidate = normalize_candidate(MemoryCandidate(_content(item), category, float(confidence)))
        if candidate:
            candidates.append(candidate)
    return candidates


async def embed_text(
    text_value: str,
    settings: Settings,
    text_type: str = "document",
) -> list[float] | None:
    if not settings.embedding_base_url or not settings.embedding_api_key or not settings.embedding_model:
        return None
    endpoint = embedding_endpoint(settings.embedding_base_url)
    is_openai_compatible = "/compatible-mode/" in endpoint
    if is_openai_compatible:
        payload = {
            "model": settings.embedding_model,
            "input": text_value,
            **({"dimensions": settings.embedding_dimensions} if settings.embedding_dimensions else {}),
        }
    else:
        payload = {
            "model": settings.embedding_model,
            "input": {"texts": [text_value]},
            "parameters": {
                "dimension": settings.embedding_dimensions or 1024,
                "output_type": "dense",
                "text_type": text_type,
            },
        }
    async with httpx.AsyncClient(timeout=30) as client:
        response = await client.post(
            endpoint,
            headers={"Authorization": f"Bearer {settings.embedding_api_key}"},
            json=payload,
        )
        response.raise_for_status()
        result = response.json()
        if is_openai_compatible:
            return result["data"][0]["embedding"]
        return result["output"]["embeddings"][0]["embedding"]


def vector_literal(values: list[float]) -> str:
    return "[" + ",".join(format(float(value), ".8g") for value in values) + "]"


async def persist_candidates(db: AsyncSession, user_id: UUID, conversation_id: UUID, candidates: list[MemoryCandidate], settings: Settings) -> list[Memory]:
    existing = await list_active_memories(db, user_id, limit=200)
    saved = []
    for candidate in candidates:
        if any(item.content.casefold() == candidate.content.casefold() for item in existing):
            continue
        vector = await embed_text(candidate.content, settings, text_type="document")
        saved.append(await create_memory(db, user_id, candidate.content, candidate.category, conversation_id, vector_literal(vector) if vector else None, {"confidence": candidate.confidence}))
    return saved


async def recall_memories(db: AsyncSession, user_id: UUID, query: str, settings: Settings) -> list[Memory]:
    vector = await embed_text(query, settings, text_type="query")
    if vector is None:
        return await list_active_memories(db, user_id, settings.memory_top_k)
    if settings.embedding_dimensions is None:
        return await list_active_memories(db, user_id, settings.memory_top_k)
    result = await db.execute(
        text("""
            SELECT id, user_id, source_conversation_id, content, category, status, embedding, metadata,
                   created_at, updated_at
            FROM memories
            WHERE user_id = :user_id AND status = 'active' AND embedding IS NOT NULL
              AND 1 - (embedding <=> CAST(:embedding AS vector)) >= :threshold
            ORDER BY embedding <=> CAST(:embedding AS vector)
            LIMIT :limit
        """),
        {
            "user_id": user_id,
            "embedding": vector_literal(vector),
            "threshold": settings.memory_similarity_threshold,
            "limit": settings.memory_top_k,
        },
    )
    rows = result.mappings().all()
    return [
        Memory(
            id=row["id"],
            user_id=row["user_id"],
            source_conversation_id=row["source_conversation_id"],
            content=row["content"],
            category=row["category"],
            status=row["status"],
            embedding=row["embedding"],
            metadata_json=row["metadata"] or {},
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )
        for row in rows
    ]
