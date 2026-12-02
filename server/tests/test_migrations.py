from pathlib import Path


def test_core_migration_only_targets_file_agent_schema():
    migration = Path(__file__).parents[1] / "migrations/versions/001_file_agent_core.py"
    content = migration.read_text()

    assert 'SCHEMA = "file_agent"' in content
    assert 'CREATE SCHEMA IF NOT EXISTS "{SCHEMA}"' in content
    assert 'DROP SCHEMA IF EXISTS "{SCHEMA}" CASCADE' in content
    assert 'ALTER TABLE public' not in content
    assert 'DROP TABLE public' not in content


def test_namespace_migration_has_expected_revision_chain():
    migration = Path(__file__).parents[1] / "migrations/versions/002_agent_workbench_namespace.py"
    content = migration.read_text()

    assert 'revision = "002_agent_workbench_namespace"' in content
    assert 'down_revision = "001_file_agent_core"' in content
    assert 'ALTER SCHEMA "file_agent" RENAME TO "agent_workbench"' in content
    assert '"workspace_changes"' in content
    assert "DROP SCHEMA" not in content


def test_optional_workspace_migration_is_chained_after_namespace_migration():
    migration = Path(__file__).parents[1] / "migrations/versions/003_optional_conversation_workspace.py"
    content = migration.read_text()

    assert 'revision = "003_optional_conversation_ws"' in content
    assert 'down_revision = "002_agent_workbench_namespace"' in content
    assert '"workspace_id"' in content
    assert "nullable=True" in content


def test_primary_docs_use_generic_product_identity():
    root = Path(__file__).parents[2]
    for relative in ("README.md", "server/readme.md", "docker-compose.yml"):
        content = (root / relative).read_text()
        assert "agent-file-workbench" not in content
        assert "file_agent" not in content

    assert "agent-workbench" in (root / "README.md").read_text()



def test_migration_006_structured_message_parts():
    migration = Path(__file__).parents[1] / "migrations/versions/006_structured_message_parts.py"
    content = migration.read_text()

    assert 'revision = "006_structured_message_parts"' in content
    assert 'down_revision = "005_multi_agent_collaboration"' in content
    assert 'DELETE FROM "agent_workbench"."messages"' in content or 'DELETE FROM "{SCHEMA}"."messages"' in content or 'DELETE FROM agent_workbench.messages' in content or ('DELETE FROM' in content and '"messages"' in content)
    assert "agent_events" in content and "DELETE" in content
    assert "drop_column" in content and '"content"' in content
    assert "add_column" in content and '"messages"' in content and '"parts"' in content and "nullable=False" in content
