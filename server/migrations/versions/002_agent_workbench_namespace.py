"""rename the persistence namespace to agent_workbench"""

from alembic import op
import sqlalchemy as sa


revision = "002_agent_workbench_namespace"
down_revision = "001_file_agent_core"
branch_labels = None
depends_on = None


CONSTRAINTS = (
    ("users", "uq_file_agent_users_email", "uq_agent_workbench_users_email"),
    (
        "auth_sessions",
        "uq_file_agent_auth_sessions_token_hash",
        "uq_agent_workbench_auth_sessions_token_hash",
    ),
    (
        "tool_calls",
        "uq_file_agent_tool_calls_request_id",
        "uq_agent_workbench_tool_calls_request_id",
    ),
    (
        "agent_events",
        "uq_file_agent_events_run_sequence",
        "uq_agent_workbench_events_run_sequence",
    ),
)


def _rename_constraints(old_names: bool) -> None:
    for table, old_name, new_name in CONSTRAINTS:
        source, target = (old_name, new_name) if old_names else (new_name, old_name)
        op.execute(
            sa.text(
                f'ALTER TABLE "agent_workbench"."{table}" '
                f'RENAME CONSTRAINT "{source}" TO "{target}"'
            )
        )


def upgrade() -> None:
    op.execute(sa.text('ALTER SCHEMA "file_agent" RENAME TO "agent_workbench"'))
    op.execute(
        sa.text(
            'ALTER TABLE "agent_workbench"."file_changes" '
            'RENAME TO "workspace_changes"'
        )
    )
    _rename_constraints(old_names=True)
    op.execute(
        sa.text(
            'ALTER INDEX IF EXISTS "agent_workbench"."ix_file_agent_file_changes_run_created" '
            'RENAME TO "ix_agent_workbench_workspace_changes_run_created"'
        )
    )


def downgrade() -> None:
    op.execute(
        sa.text(
            'ALTER INDEX IF EXISTS "agent_workbench"."ix_agent_workbench_workspace_changes_run_created" '
            'RENAME TO "ix_file_agent_file_changes_run_created"'
        )
    )
    _rename_constraints(old_names=False)
    op.execute(
        sa.text(
            'ALTER TABLE "agent_workbench"."workspace_changes" '
            'RENAME TO "file_changes"'
        )
    )
    op.execute(sa.text('ALTER SCHEMA "agent_workbench" RENAME TO "file_agent"'))
