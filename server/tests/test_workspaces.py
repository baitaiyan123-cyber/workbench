from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pydantic import ValidationError


class FakeSession:
    def __init__(self, conversation):
        self.conversation = conversation
        self.added = []
        self.flush = AsyncMock()

    def add(self, value):
        self.added.append(value)

    async def execute(self, _statement):
        return SimpleNamespace(scalar_one_or_none=lambda: self.conversation)


def test_workspace_payload_has_no_absolute_path_field():
    from agent_workbench.schemas import WorkspaceCreateRequest

    payload = WorkspaceCreateRequest(
        display_name="项目",
        local_root_alias="项目目录",
        root_fingerprint="sha256:abcdef12",
    )

    assert not hasattr(payload, "absolute_path")


def test_workspace_display_name_is_required():
    from agent_workbench.schemas import WorkspaceCreateRequest

    with pytest.raises(ValidationError):
        WorkspaceCreateRequest(
            local_root_alias="项目目录",
            root_fingerprint="sha256:abcdef12",
        )


def test_conversation_rename_payload_normalizes_title():
    from agent_workbench.schemas import ConversationUpdateRequest

    payload = ConversationUpdateRequest(title="  新的标题  ")

    assert payload.title == "新的标题"


def test_conversation_rename_payload_rejects_blank_title():
    from agent_workbench.schemas import ConversationUpdateRequest

    with pytest.raises(ValidationError):
        ConversationUpdateRequest(title="   ")


@pytest.mark.asyncio
async def test_rename_conversation_updates_title():
    from agent_workbench.repositories import rename_conversation

    conversation = SimpleNamespace(title="旧标题")
    db = SimpleNamespace(flush=AsyncMock())

    await rename_conversation(db, conversation, "  新标题  ")

    assert conversation.title == "新标题"
    db.flush.assert_awaited_once()


def test_conversation_payload_accepts_no_workspace():
    from agent_workbench.schemas import ConversationCreateRequest

    payload = ConversationCreateRequest(title="通用对话", workspace_id=None)

    assert payload.workspace_id is None


def test_first_message_title_is_normalized_and_limited():
    from agent_workbench.repositories import title_from_first_message

    assert title_from_first_message("  修复\n\t聊天   滚动条问题  ") == "修复 聊天 滚动条问题"
    assert len(title_from_first_message("a" * 60)) == 40


@pytest.mark.asyncio
async def test_first_user_message_names_new_conversation_only_once():
    from agent_workbench.repositories import create_message

    user_id = uuid4()
    conversation = SimpleNamespace(id=uuid4(), user_id=user_id, title="新会话")
    db = FakeSession(conversation)

    first = await create_message(
        db,
        user_id=user_id,
        conversation_id=conversation.id,
        role="user",
        parts=[{"type": "markdown", "content": "实现会话列表标题"}],
    )
    assert conversation.title == "实现会话列表标题"
    assert first.parts == [{"type": "markdown", "content": "实现会话列表标题"}]

    await create_message(
        db,
        user_id=user_id,
        conversation_id=conversation.id,
        role="user",
        parts=[{"type": "markdown", "content": "后续消息不应覆盖标题"}],
    )
    assert conversation.title == "实现会话列表标题"

