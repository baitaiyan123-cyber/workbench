import asyncio

from agent_observability.memory import extract_memory_candidates, normalize_candidate, MemoryCandidate


def test_memory_candidate_is_normalized():
    candidate = normalize_candidate(MemoryCandidate("  喜欢   咖啡  "))
    assert candidate is not None
    assert candidate.content == "喜欢 咖啡"


def test_explicit_memory_fallback_extracts_only_remember_requests():
    result = asyncio.run(extract_memory_candidates(None, "我喜欢咖啡，请记住这一点", "好的"))
    assert len(result) == 1
    assert asyncio.run(extract_memory_candidates(None, "今天聊聊天气", "好的")) == []
