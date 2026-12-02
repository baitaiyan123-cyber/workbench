import asyncio
from uuid import uuid4

from agent_observability.models import Message
from agent_observability.summarization import should_summarize


def test_summary_is_triggered_by_message_count_and_is_idempotent():
    messages = [Message(id=uuid4(), role="user", content="问题") for _ in range(12)]
    assert asyncio.run(should_summarize(messages, None))
    summary = type("Summary", (), {"covered_until_message_id": messages[-1].id})()
    assert not asyncio.run(should_summarize(messages, summary))
