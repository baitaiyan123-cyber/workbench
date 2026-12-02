def test_database_schema_isolated_from_public_tables():
    from agent_workbench.db import DATABASE_SCHEMA

    assert DATABASE_SCHEMA == "agent_workbench"
    assert DATABASE_SCHEMA != "public"

