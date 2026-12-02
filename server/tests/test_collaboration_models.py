from pathlib import Path
from uuid import uuid4

import pytest


def test_collaboration_tables_and_parent_child_columns_exist():
    from agent_workbench.models import AgentEvent, AgentReport, AgentRun, AgentProfile, Base, DelegationTask

    expected = {"agent_profiles", "delegation_tasks", "agent_reports"}
    assert expected <= {table.name for table in Base.metadata.tables.values()}
    assert {table.schema for table in Base.metadata.tables.values()} == {"agent_workbench"}

    run_columns = AgentRun.__table__.c
    assert run_columns.parent_run_id.nullable is True
    assert run_columns.agent_profile_id.nullable is True
    assert run_columns.depth.default.arg == 0
    assert run_columns.role.default.arg == "parent"
    assert any(column.name == "child_run_id" for column in DelegationTask.__table__.columns)
    assert any(column.name == "findings" for column in AgentReport.__table__.columns)
    assert any(column.name == "parent_run_id" for column in AgentEvent.__table__.columns)


def test_builtin_profiles_have_read_only_and_implementer_roles():
    from agent_workbench.models import AgentProfile

    assert AgentProfile.__table__.c.role.nullable is False
    assert AgentProfile.__table__.c.permission_mode.nullable is False
    assert AgentProfile.__table__.c.allowed_tools.nullable is False


def test_collaboration_request_contracts_validate_mode_and_report_confidence():
    from agent_workbench.schemas import AgentReportResponse, RunCreateRequest

    payload = RunCreateRequest(content="inspect", execution_mode="auto")
    assert payload.execution_mode == "auto"
    assert AgentReportResponse(
        child_run_id=uuid4(),
        summary="ok",
        findings=[],
        recommendations=[],
        artifacts=[],
        confidence=0.75,
        needs_follow_up=False,
    ).confidence == 0.75

    with pytest.raises(ValueError):
        AgentReportResponse(
            child_run_id=uuid4(),
            summary="bad",
            findings=[],
            recommendations=[],
            artifacts=[],
            confidence=1.1,
            needs_follow_up=False,
        )


def test_collaboration_migration_is_chained_after_context_compression():
    migration = Path(__file__).parents[1] / "migrations/versions/005_multi_agent_collaboration.py"
    content = migration.read_text()

    assert 'revision = "005_multi_agent_collaboration"' in content
    assert 'down_revision = "004_context_compression"' in content
    assert '"agent_profiles"' in content
    assert '"delegation_tasks"' in content
    assert '"agent_reports"' in content
