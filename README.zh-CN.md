# Agent Workbench

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

[English](./README.md) | 简体中文

开源桌面 Agent 工作台：**Electron** 客户端 + **Python（FastAPI）** 服务端。桌面端负责本地工作区与授权交互；服务端负责 Agent 编排、模型调用、会话持久化与实时事件推送。

```text
Desktop (Electron) ⇄ HTTP / SSE / WS ⇄ Server (FastAPI) ⇄ PostgreSQL · MinIO
                                              ↕                    ↑
                                         模型 API          agent-observability
                                                          （共享基础设施 compose）
```

## 界面预览

### 对话

![对话界面](./assets/screenshots/chat.png)

### 技能管理

![技能管理](./assets/screenshots/skills.png)

### 连接器管理

![连接器管理](./assets/screenshots/connectors.png)

## 功能特性

- [x] 本地工作区能力分级（`workspace.list` / `read` / `write` / `edit`）
- [x] 写入 / 编辑需桌面端确认；写前 SHA-256 冲突校验 + 原子替换
- [x] 会话上下文压缩（LangChain 摘要，原始消息保留）
- [x] MCP 大结果存入 MinIO（S3 兼容），不落本地磁盘
- [x] 结构化流式 Markdown、实时占位与 HTML 预览窗口
- [x] 多智能体协作轨迹与工具进度可视化
- [x] 模型在应用设置页配置（不在 `.env`）

## 项目结构

| 路径 | 职责 |
| --- | --- |
| `desktop/` | Electron + React 客户端（Vite、Vitest） |
| `server/` | Python FastAPI 服务（uv、Alembic、LangGraph） |
| `agent-observability/` | 共享基础设施 compose（PostgreSQL、MinIO、观测栈） |
| `scripts/` | 本地启动 / 数据库检查脚本 |

基础设施（PostgreSQL、MinIO，以及可选的观测栈）位于本仓库的 [`agent-observability/`](./agent-observability) 目录，由其 Docker Compose 统一管理。

## 快速开始

### 前置依赖

- Docker + Docker Compose
- [uv](https://docs.astral.sh/uv/)
- Node.js LTS + [pnpm](https://pnpm.io/)

### 1. 启动基础设施

在仓库根目录：

```bash
cd agent-observability
docker compose up -d
```

[`agent-observability/docker-compose.yml`](./agent-observability/docker-compose.yml) 中定义的服务：

| 服务 | 容器名 | 宿主机端口 | 用途 |
| --- | --- | --- | --- |
| `postgres` | `agent-postgres` | `5432` | 数据库 `agent_observability`（账号/密码：`agent` / `agent`） |
| `minio` | `agent-minio` | `9000` API / `9001` 控制台 | MCP 结果对象存储（`minioadmin` / `minioadmin`，仅限本地） |
| `prometheus` | `prometheus` | `9090` | 指标采集 |
| `grafana` | `grafana` | `3000` | 看板（admin / admin） |
| `tempo` | `tempo` | `3200` | 链路追踪 |
| `otel-collector` | `otel-collector` | `4318` | OTLP 接收 |

workbench **必需的只有 PostgreSQL + MinIO**；观测栈可选。

常用命令（在 `agent-observability/` 目录下执行）：

```bash
# 只启动 workbench 依赖的服务
docker compose up -d postgres minio

# 只启动 MinIO
docker compose up -d minio

# 状态 / 日志 / 停止
docker compose ps
docker compose logs -f postgres minio
docker compose down
```

> **端口冲突：** 若本机还有旧的 MinIO 容器（如 `workbench-minio-1`）占用 `9000`/`9001`，先移除：
>
> ```bash
> docker stop workbench-minio-1 && docker rm workbench-minio-1
> ```

### 2. 配置并启动服务端

```bash
cd server
cp .env.example .env
# 默认已指向共享基础设施，例如
# DATABASE_URL=postgresql+asyncpg://agent:agent@127.0.0.1:5432/agent_observability
uv sync
uv run alembic upgrade head
uv run uvicorn agent_workbench.app:app --host 127.0.0.1 --port 8090
```

也可在仓库根目录执行 `./scripts/start-server.sh`。

健康检查：`curl http://127.0.0.1:8090/health`

> **说明：** 模型**不在** `.env` 配置。请在桌面端「设置」中配置模型（必须，否则无法发起运行）。可选：填写 `ZHIPU_API_KEY` 启用智谱联网检索 MCP。

> **MinIO：** MinIO 不可达时服务端启动即失败。启动服务前先保持 `agent-observability` 中的 MinIO 运行。

### 3. 启动桌面端

```bash
cd desktop
pnpm install
pnpm build
pnpm start
```

也可在仓库根目录执行 `./scripts/start-desktop.sh`。

注册或登录后选择本地目录作为工作区。登录令牌由 Electron 主进程保存，服务连接自动建立并重试——界面无需填写服务地址。

### 4. 验证

- `curl http://127.0.0.1:8090/health` 返回正常
- 登录后桌面端显示已连接
- 新建会话并发送消息，能看到流式事件返回

## 配置参考

复制 `server/.env.example` → `server/.env`。关键变量：

| 变量 | 用途 | 本地默认值 |
| --- | --- | --- |
| `DATABASE_URL` | 异步 SQLAlchemy 连接串 | `127.0.0.1:5432` / `agent_observability`（共享栈） |
| `DATABASE_SCHEMA` | 新表所在独立 schema | `agent_workbench` |
| `MINIO_ENDPOINT` / `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` / `MINIO_BUCKET` / `MINIO_SECURE` | MCP 结果对象存储 | `127.0.0.1:9000`、`minioadmin`、`mcp-results`、`false` |
| `MODEL_CONTEXT_WINDOW_TOKENS` | 上下文窗口估算 | `128000` |
| `CONTEXT_COMPRESSION_THRESHOLD` | 触发摘要压缩的比例 | `0.60` |
| `MODEL_OUTPUT_TOKEN_RESERVE` | 预留输出 Token | `4096` |
| `MCP_DEFAULT_SSE_EVENT_SIZE_BYTES` / `MCP_MAX_SSE_EVENT_SIZE_BYTES` / `MCP_SSE_EVENT_SIZE_OVERRIDES` | SSE 单事件大小上限 | `8MiB` / `32MiB` / `{}` |
| `MAX_EXTERNAL_TOOL_ROUNDS` / `MAX_WORKSPACE_TOOL_ROUNDS` | 外部 / 工作区工具轮次上限 | `40` / `32` |
| `ZHIPU_API_KEY` | 可选：智谱联网检索 MCP | 空 |

数据库迁移位于 `server/migrations`（Alembic）。新表只建在 `agent_workbench` schema，不修改既有 `public` 表。

## 运行边界与安全

- Electron **主进程**持有真实目录路径；渲染进程与 Python 服务只使用 workspace id、目录别名和相对文件路径。
- `workspace.list` / `workspace.read` 自动执行；`workspace.write` / `workspace.edit` 必须桌面端确认后才落盘。
- 写入前校验文件 SHA-256，冲突拒绝；写入使用临时文件 + 原子替换。
- 生产环境应在反向代理后终结 HTTP / SSE / WebSocket 为 HTTPS / WSS，并限制来源与认证令牌。
- 基础设施 compose 中的账号（`agent` / `minioadmin`）**仅限本地开发**。

## 开发与测试

```bash
# 桌面端单元测试
cd desktop && pnpm test -- --run

# 服务端本地检查
./scripts/check-existing-database.sh
curl -s http://127.0.0.1:8090/health
```

当前没有托管 CI；以上述命令为准。

## License

本项目基于 MIT 协议开源 —— 详见 [LICENSE](./LICENSE) 文件。
