from sqlalchemy import ForeignKey

from agent_observability.models import Conversation, Message
from agent_observability.repositories import title_from_first_message


def test_message_keeps_user_and_conversation_ownership_columns():
    assert isinstance(next(iter(Message.__table__.c.user_id.foreign_keys)), ForeignKey)
    assert isinstance(next(iter(Message.__table__.c.conversation_id.foreign_keys)), ForeignKey)
    assert "user_id" in Conversation.__table__.c


def test_first_user_message_becomes_conversation_title():
    assert title_from_first_message("  帮我规划一个三天的上海旅行  ") == "帮我规划一个三天的上海旅行"
    assert len(title_from_first_message("a" * 100)) == 80
