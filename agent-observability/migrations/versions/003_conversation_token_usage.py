from alembic import op
import sqlalchemy as sa


revision = "003_conversation_token_usage"
down_revision = "002_fix_embedding_dimension"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "conversations",
        sa.Column("input_tokens_total", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column(
        "conversations",
        sa.Column("output_tokens_total", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column(
        "conversations",
        sa.Column("last_input_tokens", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column(
        "conversations",
        sa.Column("last_output_tokens", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column(
        "conversations",
        sa.Column("context_window_tokens", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column(
        "conversations",
        sa.Column("context_usage_ratio", sa.Float(), nullable=False, server_default="0"),
    )
    op.add_column(
        "conversations",
        sa.Column("compression_count", sa.Integer(), nullable=False, server_default="0"),
    )


def downgrade() -> None:
    for column in (
        "compression_count",
        "context_usage_ratio",
        "context_window_tokens",
        "last_output_tokens",
        "last_input_tokens",
        "output_tokens_total",
        "input_tokens_total",
    ):
        op.drop_column("conversations", column)
