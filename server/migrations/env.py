import asyncio
from logging.config import fileConfig

from alembic import context
from sqlalchemy import pool, text
from sqlalchemy.ext.asyncio import async_engine_from_config

from agent_workbench.config import load_settings
from agent_workbench.models import Base


config = context.config
settings = load_settings()
config.set_main_option("sqlalchemy.url", settings.database_url)

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata

MIGRATION_VERSION_SCHEMA = "public"
MIGRATION_VERSION_TABLE = "agent_workbench_alembic_version"


def _adopt_legacy_version_table(connection) -> None:
    """Move the old version table out of the schema that migration 002 renames."""
    legacy_table = connection.execute(
        text("SELECT to_regclass('file_agent.alembic_version')")
    ).scalar()
    current_table = connection.execute(
        text(f"SELECT to_regclass('public.{MIGRATION_VERSION_TABLE}')")
    ).scalar()

    if legacy_table and current_table:
        raise RuntimeError(
            "both legacy and current Alembic version tables exist; resolve the "
            "migration state before upgrading"
        )
    if legacy_table:
        connection.execute(
            text(
                'ALTER TABLE "file_agent"."alembic_version" '
                f'RENAME TO "{MIGRATION_VERSION_TABLE}"'
            )
        )
        connection.execute(
            text(
                f'ALTER TABLE "file_agent"."{MIGRATION_VERSION_TABLE}" '
                'RENAME CONSTRAINT "alembic_version_pkc" '
                f'TO "{MIGRATION_VERSION_TABLE}_pkc"'
            )
        )
        connection.execute(
            text(
                f'ALTER TABLE "file_agent"."{MIGRATION_VERSION_TABLE}" '
                'SET SCHEMA "public"'
            )
        )


def run_migrations_offline() -> None:
    context.configure(
        url=settings.database_url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        include_schemas=True,
        version_table=MIGRATION_VERSION_TABLE,
        version_table_schema=MIGRATION_VERSION_SCHEMA,
    )
    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection) -> None:
    _adopt_legacy_version_table(connection)
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        include_schemas=True,
        version_table=MIGRATION_VERSION_TABLE,
        version_table_schema=MIGRATION_VERSION_SCHEMA,
    )
    context.run_migrations()


async def run_async_migrations() -> None:
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    async with connectable.begin() as connection:
        await connection.run_sync(do_run_migrations)
    await connectable.dispose()


def run_migrations_online() -> None:
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()

