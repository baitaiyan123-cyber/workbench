def test_summary_coverage_message_can_be_null_or_reference_a_message():
    from agent_workbench.models import ConversationSummary

    column = ConversationSummary.__table__.c.covered_until_message_id

    assert column.nullable is True
    assert column.foreign_keys
    assert next(iter(column.foreign_keys)).ondelete == "SET NULL"


def test_summary_defaults_to_version_one():
    from agent_workbench.models import ConversationSummary

    assert ConversationSummary.__table__.c.version.default.arg == 1
