"""replace message content string with structured parts"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "006_structured_message_parts"
down_revision = "005_multi_agent_collaboration"
branch_labels = None
depends_on = None

SCHEMA = "agent_workbench"
JSONB = postgresql.JSONB


def upgrade() -> None:
    op.execute(f'DELETE FROM "{SCHEMA}"."agent_events"')
    op.execute(f'DELETE FROM "{SCHEMA}"."messages"')
    op.drop_column("messages", "content", schema=SCHEMA)
    op.add_column(
        "messages",
        sa.Column("parts", JSONB(), nullable=False),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_column("messages", "parts", schema=SCHEMA)
    op.add_column(
        "messages",
        sa.Column("content", sa.Text(), nullable=False),
        schema=SCHEMA,
    )
