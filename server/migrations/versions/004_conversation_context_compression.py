"""add conversation context compression persistence"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "004_context_compression"
down_revision = "003_optional_conversation_ws"
branch_labels = None
depends_on = None

SCHEMA = "agent_workbench"
UUID = postgresql.UUID(as_uuid=True)
NOW = sa.text("now()")


def upgrade() -> None:
    for name, column in (
        ("input_tokens_total", sa.Integer()),
        ("output_tokens_total", sa.Integer()),
        ("last_input_tokens", sa.Integer()),
        ("last_output_tokens", sa.Integer()),
        ("context_window_tokens", sa.Integer()),
        ("context_usage_ratio", sa.Float()),
        ("compression_count", sa.Integer()),
    ):
        op.add_column(
            "conversations",
            sa.Column(name, column, nullable=False, server_default="0"),
            schema=SCHEMA,
        )

    op.create_table(
        "conversation_summaries",
        sa.Column("id", UUID, primary_key=True),
        sa.Column(
            "user_id",
            UUID,
            sa.ForeignKey(f"{SCHEMA}.users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "conversation_id",
            UUID,
            sa.ForeignKey(f"{SCHEMA}.conversations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column(
            "covered_until_message_id",
            UUID,
            sa.ForeignKey(f"{SCHEMA}.messages.id", ondelete="SET NULL"),
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=NOW, nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=NOW, nullable=False),
        sa.UniqueConstraint(
            "conversation_id",
            name="uq_agent_workbench_conversation_summaries_conversation_id",
        ),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_table("conversation_summaries", schema=SCHEMA)
    for name in (
        "compression_count",
        "context_usage_ratio",
        "context_window_tokens",
        "last_output_tokens",
        "last_input_tokens",
        "output_tokens_total",
        "input_tokens_total",
    ):
        op.drop_column("conversations", name, schema=SCHEMA)
