def test_all_core_tables_use_agent_workbench_schema():
    from agent_workbench.models import Base

    expected = {
        "users", "auth_sessions", "workspaces", "conversations", "messages",
        "conversation_summaries", "agent_runs", "tool_calls", "workspace_changes", "agent_events",
        "agent_profiles", "delegation_tasks", "agent_reports",
    }

    assert {table.name for table in Base.metadata.tables.values()} == expected
    assert {table.schema for table in Base.metadata.tables.values()} == {"agent_workbench"}


def test_tool_request_id_is_unique():
    from agent_workbench.models import ToolCall

    assert any(column.name == "request_id" for column in ToolCall.__table__.columns)
    assert any(
        constraint.name == "uq_agent_workbench_tool_calls_request_id"
        for constraint in ToolCall.__table__.constraints
    )


def test_conversation_workspace_is_optional():
    from agent_workbench.models import Conversation

    assert Conversation.__table__.c.workspace_id.nullable is True


def test_conversation_has_context_usage_fields():
    from agent_workbench.models import Conversation

    columns = Conversation.__table__.c

    assert columns.compression_count.default.arg == 0
    assert columns.context_window_tokens.default.arg == 0
    assert columns.context_usage_ratio.default.arg == 0


def test_summary_uses_one_row_per_conversation():
    from agent_workbench.models import ConversationSummary

    assert any(
        constraint.name == "uq_agent_workbench_conversation_summaries_conversation_id"
        for constraint in ConversationSummary.__table__.constraints
    )



def test_message_uses_structured_parts_column():
    from agent_workbench.models import Message

    column_names = {column.name for column in Message.__table__.columns}
    assert "parts" in column_names
    assert "content" not in column_names
    parts_column = Message.__table__.c.parts
    assert parts_column.nullable is False
