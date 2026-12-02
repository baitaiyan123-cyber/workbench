#!/usr/bin/env bash
set -euo pipefail

docker exec agent-postgres pg_isready -U agent -d agent_observability
docker exec agent-postgres psql -U agent -d agent_observability -c "SELECT current_database(), current_user;"
docker exec agent-postgres psql -U agent -d agent_observability -c "SELECT schema_name FROM information_schema.schemata WHERE schema_name IN ('agent_workbench', 'file_agent') ORDER BY schema_name;"
docker exec agent-postgres psql -U agent -d agent_observability -c "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema IN ('public', 'agent_workbench', 'file_agent') ORDER BY table_schema, table_name;"
