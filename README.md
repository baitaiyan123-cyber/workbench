# Agent Workbench

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

English | [简体中文](./README.zh-CN.md)

An open-source desktop agent workbench: an **Electron** client paired with a **Python (FastAPI)** server. The desktop app owns your local workspace and approval UX; the server orchestrates agent runs, model calls, conversation persistence, and live event streaming.

```text
Desktop (Electron) ⇄ HTTP / SSE / WS ⇄ Server (FastAPI) ⇄ PostgreSQL · MinIO
                                              ↕                    ↑
                                         Model APIs        agent-observability
                                                           (shared infra compose)
```

## Screenshots

### Chat

![Chat conversation](./assets/screenshots/chat.png)

### Skills management

![Skills management](./assets/screenshots/skills.png)

### Connectors management

![Connectors management](./assets/screenshots/connectors.png)

## Features

- [x] Local workspace with explicit capability scopes (`workspace.list` / `read` / `write` / `edit`)
- [x] Write/edit requires desktop-side confirmation; SHA-256 conflict check + atomic replace
- [x] Conversation context compression (LangChain summary, raw messages retained)
- [x] Large MCP tool results stored in MinIO (S3-compatible), not on local disk
- [x] Structured streaming Markdown with live placeholders and HTML preview window
- [x] Multi-agent collaboration traces and visible tool progress
- [x] Model configuration in the app settings UI (not in `.env`)

## Project layout

| Path | Role |
| --- | --- |
| `desktop/` | Electron + React client (Vite, Vitest) |
| `server/` | Python FastAPI service (uv, Alembic, LangGraph) |
| `agent-observability/` | Shared infra compose (PostgreSQL, MinIO, observability stack) |
| `scripts/` | Local start / database check helpers |

Infrastructure (PostgreSQL, MinIO, and the optional observability stack) lives under [`agent-observability/`](./agent-observability) in this repository and is managed by its Docker Compose.

## Quick start

### Prerequisites

- Docker + Docker Compose
- [uv](https://docs.astral.sh/uv/)
- Node.js LTS + [pnpm](https://pnpm.io/)

### 1. Start infrastructure

From the repository root:

```bash
cd agent-observability
docker compose up -d
```

Services defined in [`agent-observability/docker-compose.yml`](./agent-observability/docker-compose.yml):

| Service | Container | Host ports | Purpose |
| --- | --- | --- | --- |
| `postgres` | `agent-postgres` | `5432` | Database `agent_observability` (user/pass: `agent` / `agent`) |
| `minio` | `agent-minio` | `9000` API / `9001` console | MCP result object storage (`minioadmin` / `minioadmin`, local only) |
| `prometheus` | `prometheus` | `9090` | Metrics |
| `grafana` | `grafana` | `3000` | Dashboards (admin / admin) |
| `tempo` | `tempo` | `3200` | Tracing |
| `otel-collector` | `otel-collector` | `4318` | OTLP ingest |

Workbench only needs **PostgreSQL + MinIO**; the observability stack is optional.

Common commands (run inside `agent-observability/`):

```bash
# Only what workbench needs
docker compose up -d postgres minio

# Only MinIO
docker compose up -d minio

# Status / logs / stop
docker compose ps
docker compose logs -f postgres minio
docker compose down
```

> **Port conflict:** if an old MinIO container (e.g. `workbench-minio-1`) is still running on `9000`/`9001`, remove it first:
>
> ```bash
> docker stop workbench-minio-1 && docker rm workbench-minio-1
> ```

### 2. Configure and run the server

```bash
cd server
cp .env.example .env
# Defaults already target the shared stack, e.g.
# DATABASE_URL=postgresql+asyncpg://agent:agent@127.0.0.1:5432/agent_observability
uv sync
uv run alembic upgrade head
uv run uvicorn agent_workbench.app:app --host 127.0.0.1 --port 8090
```

Or from the repository root: `./scripts/start-server.sh`.

Health check: `curl http://127.0.0.1:8090/health`

> **Note:** The model is **not** configured in `.env`. Open the desktop app → settings and configure a model there (required before any run). Optional: set `ZHIPU_API_KEY` to enable the Zhipu web-search MCP.

> **MinIO:** the server fails fast at startup if MinIO is unreachable. Keep `agent-observability` MinIO running before starting the server.

### 3. Run the desktop client

```bash
cd desktop
pnpm install
pnpm build
pnpm start
```

Or from the repository root: `./scripts/start-desktop.sh`.

Register or sign in, then pick a local folder as your workspace. The auth token is stored by the Electron main process; the server connection is established and retried automatically — no manual server URL entry in the UI.

### 4. Verify

- `curl http://127.0.0.1:8090/health` returns OK
- Desktop shows an active connection after login
- Creating a conversation and sending a message streams events back

## Configuration reference

Copy `server/.env.example` → `server/.env`. Important keys:

| Variable | Purpose | Default (local) |
| --- | --- | --- |
| `DATABASE_URL` | Async SQLAlchemy URL | `127.0.0.1:5432` / `agent_observability` (shared stack) |
| `DATABASE_SCHEMA` | Dedicated schema for new tables | `agent_workbench` |
| `MINIO_ENDPOINT` / `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` / `MINIO_BUCKET` / `MINIO_SECURE` | MCP result object storage | `127.0.0.1:9000`, `minioadmin`, `mcp-results`, `false` |
| `MODEL_CONTEXT_WINDOW_TOKENS` | Context window estimate | `128000` |
| `CONTEXT_COMPRESSION_THRESHOLD` | Ratio that triggers summarization | `0.60` |
| `MODEL_OUTPUT_TOKEN_RESERVE` | Output tokens kept free | `4096` |
| `MCP_DEFAULT_SSE_EVENT_SIZE_BYTES` / `MCP_MAX_SSE_EVENT_SIZE_BYTES` / `MCP_SSE_EVENT_SIZE_OVERRIDES` | SSE event size caps | `8MiB` / `32MiB` / `{}` |
| `MAX_EXTERNAL_TOOL_ROUNDS` / `MAX_WORKSPACE_TOOL_ROUNDS` | Tool round budgets | `40` / `32` |
| `ZHIPU_API_KEY` | Optional Zhipu web-search MCP | empty |

Database migrations live under `server/migrations` (Alembic). New tables are created only in the `agent_workbench` schema; existing `public` tables are never modified.

## Security & runtime boundaries

- The Electron **main** process holds real directory paths. The renderer and Python server only see workspace ids, directory aliases, and relative file paths.
- `workspace.list` / `workspace.read` run automatically; `workspace.write` / `workspace.edit` require explicit desktop confirmation before touching disk.
- Writes verify file SHA-256 before replace; conflicts are rejected. Replaces are write-temp + atomic rename.
- For production, terminate HTTP, SSE, and WebSocket behind HTTPS/WSS; restrict origins and auth tokens at a reverse proxy.
- Infrastructure compose credentials (`agent` / `minioadmin`) are for **local development only**.

## Development & tests

```bash
# Desktop unit tests
cd desktop && pnpm test -- --run

# Server checks (local)
./scripts/check-existing-database.sh
curl -s http://127.0.0.1:8090/health
```

There is no hosted CI yet; treat the commands above as the source of truth.

## License

This project is licensed under the MIT License — see the [LICENSE](./LICENSE) file for details.
