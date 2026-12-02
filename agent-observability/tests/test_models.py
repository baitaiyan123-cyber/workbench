from agent_observability.models import (
    AuthSession,
    Conversation,
    ConversationSummary,
    Memory,
    MemoryJob,
    Message,
    User,
)


def test_memory_model_graph_has_expected_tables_and_relationships():
    assert {User.__tablename__, AuthSession.__tablename__, Conversation.__tablename__, Message.__tablename__, ConversationSummary.__tablename__, Memory.__tablename__, MemoryJob.__tablename__} == {
        "users", "auth_sessions", "conversations", "messages", "conversation_summaries", "memories", "memory_jobs"
    }
    assert "user_id" in Memory.__table__.c
    assert "conversation_id" in Message.__table__.c
    assert "embedding" in Memory.__table__.c
