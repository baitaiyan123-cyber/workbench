#!/usr/bin/env bash
set -euo pipefail

project_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_dir/server"

uv run alembic upgrade head
exec uv run uvicorn agent_workbench.app:app --host "${HOST:-127.0.0.1}" --port "${PORT:-8090}"
