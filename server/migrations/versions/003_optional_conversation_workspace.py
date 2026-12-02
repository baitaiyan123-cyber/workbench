"""allow conversations without a workspace"""

from alembic import op


revision = "003_optional_conversation_ws"
down_revision = "002_agent_workbench_namespace"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column(
        "conversations",
        "workspace_id",
        schema="agent_workbench",
        nullable=True,
    )


def downgrade() -> None:
    op.alter_column(
        "conversations",
        "workspace_id",
        schema="agent_workbench",
        nullable=False,
    )
