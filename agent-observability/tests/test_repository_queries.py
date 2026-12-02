import asyncio
from uuid import uuid4

from sqlalchemy.dialects import postgresql

from agent_observability.repositories import get_summary


class FakeResult:
    def scalar_one_or_none(self):
        return None


class FakeSession:
    statement = None

    async def execute(self, statement):
        self.statement = statement
        return FakeResult()


def test_get_summary_scopes_by_summary_owner_without_cartesian_join():
    session = FakeSession()
    asyncio.run(get_summary(session, uuid4(), uuid4()))

    sql = str(session.statement.compile(dialect=postgresql.dialect()))
    assert "conversation_summaries.user_id" in sql
    assert "FROM conversation_summaries, conversations" not in sql
