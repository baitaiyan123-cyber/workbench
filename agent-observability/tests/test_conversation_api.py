from uuid import uuid4

from agent_observability.repositories import (
    create_conversation_for_user,
    delete_conversation_for_user,
)


def test_conversation_repository_exposes_owner_scoped_create_and_delete():
    assert callable(create_conversation_for_user)
    assert callable(delete_conversation_for_user)
