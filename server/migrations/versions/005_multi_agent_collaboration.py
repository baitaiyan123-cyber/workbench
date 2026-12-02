"""add multi-agent collaboration persistence"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "005_multi_agent_collaboration"
down_revision = "004_context_compression"
branch_labels = None
depends_on = None

SCHEMA = "agent_workbench"
UUID = postgresql.UUID(as_uuid=True)
JSONB = postgresql.JSONB
NOW = sa.text("now()")

PROFILES = (
    ("explorer", "Explorer", "只读浏览项目并定位相关文件", "explorer", "default", ["workspace.list", "workspace.read"]),
    ("reviewer", "Reviewer", "只读检查缺陷、风险和测试缺口", "reviewer", "default", ["workspace.list", "workspace.read"]),
    ("researcher", "Researcher", "使用已选择的 MCP 连接器搜集资料", "researcher", "default", ["workspace.list", "workspace.read"]),
    ("implementer", "Implementer", "根据主 Agent 计划执行修改", "implementer", "full", ["workspace.list", "workspace.read", "workspace.write", "workspace.edit"]),
)


def upgrade() -> None:
    op.add_column("agent_runs", sa.Column("parent_run_id", UUID, nullable=True), schema=SCHEMA)
    op.add_column("agent_runs", sa.Column("agent_profile_id", sa.String(64), nullable=True), schema=SCHEMA)
    op.add_column("agent_runs", sa.Column("role", sa.String(32), nullable=False, server_default="parent"), schema=SCHEMA)
    op.add_column("agent_runs", sa.Column("depth", sa.Integer(), nullable=False, server_default="0"), schema=SCHEMA)
    op.add_column("agent_runs", sa.Column("prompt", sa.Text(), nullable=True), schema=SCHEMA)
    op.add_column("agent_runs", sa.Column("result_summary", sa.Text(), nullable=True), schema=SCHEMA)
    op.create_foreign_key(
        "fk_agent_workbench_runs_parent_run",
        "agent_runs",
        "agent_runs",
        ["parent_run_id"],
        ["id"],
        source_schema=SCHEMA,
        referent_schema=SCHEMA,
        ondelete="CASCADE",
    )

    op.create_table(
        "agent_profiles",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("description", sa.String(500), nullable=False, server_default=""),
        sa.Column("role", sa.String(32), nullable=False),
        sa.Column("system_prompt", sa.Text(), nullable=False, server_default=""),
        sa.Column("model_id", sa.String(200)),
        sa.Column("permission_mode", sa.String(32), nullable=False, server_default="default"),
        sa.Column("allowed_tools", JSONB, nullable=False, server_default="[]"),
        sa.Column("is_builtin", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        schema=SCHEMA,
    )

    op.create_foreign_key(
        "fk_agent_workbench_runs_profile",
        "agent_runs",
        "agent_profiles",
        ["agent_profile_id"],
        ["id"],
        source_schema=SCHEMA,
        referent_schema=SCHEMA,
        ondelete="SET NULL",
    )

    op.create_table(
        "delegation_tasks",
        sa.Column("id", UUID, primary_key=True),
        sa.Column("parent_run_id", UUID, nullable=False),
        sa.Column("child_run_id", UUID, nullable=True),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("instruction", sa.Text(), nullable=False),
        sa.Column("role", sa.String(32), nullable=False),
        sa.Column("status", sa.String(40), nullable=False, server_default="pending"),
        sa.Column("priority", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("depends_on", JSONB, nullable=False, server_default="[]"),
        sa.Column("started_at", sa.DateTime(timezone=True)),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.Column("error_message", sa.Text()),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=NOW, nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=NOW, nullable=False),
        sa.ForeignKeyConstraint(["parent_run_id"], [f"{SCHEMA}.agent_runs.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["child_run_id"], [f"{SCHEMA}.agent_runs.id"], ondelete="SET NULL"),
        schema=SCHEMA,
    )
    op.create_index("ix_agent_workbench_delegation_tasks_parent_priority", "delegation_tasks", ["parent_run_id", "priority"], schema=SCHEMA)

    op.create_table(
        "agent_reports",
        sa.Column("id", UUID, primary_key=True),
        sa.Column("child_run_id", UUID, nullable=False),
        sa.Column("summary", sa.Text(), nullable=False),
        sa.Column("findings", JSONB, nullable=False, server_default="[]"),
        sa.Column("recommendations", JSONB, nullable=False, server_default="[]"),
        sa.Column("artifacts", JSONB, nullable=False, server_default="[]"),
        sa.Column("confidence", sa.Float(), nullable=False, server_default="0"),
        sa.Column("needs_follow_up", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=NOW, nullable=False),
        sa.ForeignKeyConstraint(["child_run_id"], [f"{SCHEMA}.agent_runs.id"], ondelete="CASCADE"),
        sa.UniqueConstraint("child_run_id", name="uq_agent_workbench_reports_child_run_id"),
        schema=SCHEMA,
    )
    op.create_index("ix_agent_workbench_reports_child_created", "agent_reports", ["child_run_id", "created_at"], schema=SCHEMA)

    op.add_column("agent_events", sa.Column("parent_run_id", UUID, nullable=True), schema=SCHEMA)
    op.add_column("agent_events", sa.Column("child_run_id", UUID, nullable=True), schema=SCHEMA)
    op.create_foreign_key("fk_agent_workbench_events_parent_run", "agent_events", "agent_runs", ["parent_run_id"], ["id"], source_schema=SCHEMA, referent_schema=SCHEMA, ondelete="CASCADE")
    op.create_foreign_key("fk_agent_workbench_events_child_run", "agent_events", "agent_runs", ["child_run_id"], ["id"], source_schema=SCHEMA, referent_schema=SCHEMA, ondelete="CASCADE")

    profiles = sa.table(
        "agent_profiles",
        sa.column("id", sa.String),
        sa.column("name", sa.String),
        sa.column("description", sa.String),
        sa.column("role", sa.String),
        sa.column("permission_mode", sa.String),
        sa.column("allowed_tools", JSONB),
        schema=SCHEMA,
    )
    op.bulk_insert(
        profiles,
        [
            {"id": id_, "name": name, "description": description, "role": role, "permission_mode": permission, "allowed_tools": tools}
            for id_, name, description, role, permission, tools in PROFILES
        ],
    )


def downgrade() -> None:
    op.drop_constraint("fk_agent_workbench_events_child_run", "agent_events", schema=SCHEMA, type_="foreignkey")
    op.drop_constraint("fk_agent_workbench_events_parent_run", "agent_events", schema=SCHEMA, type_="foreignkey")
    op.drop_column("agent_events", "child_run_id", schema=SCHEMA)
    op.drop_column("agent_events", "parent_run_id", schema=SCHEMA)
    op.drop_index("ix_agent_workbench_reports_child_created", table_name="agent_reports", schema=SCHEMA)
    op.drop_table("agent_reports", schema=SCHEMA)
    op.drop_index("ix_agent_workbench_delegation_tasks_parent_priority", table_name="delegation_tasks", schema=SCHEMA)
    op.drop_table("delegation_tasks", schema=SCHEMA)
    op.drop_constraint("fk_agent_workbench_runs_profile", "agent_runs", schema=SCHEMA, type_="foreignkey")
    op.drop_table("agent_profiles", schema=SCHEMA)
    op.drop_constraint("fk_agent_workbench_runs_parent_run", "agent_runs", schema=SCHEMA, type_="foreignkey")
    for name in ("result_summary", "prompt", "depth", "role", "agent_profile_id", "parent_run_id"):
        op.drop_column("agent_runs", name, schema=SCHEMA)
