# 使用说明
## python服务启动
```commandline
cp .env.example .env
docker compose up -d postgres
uv run alembic upgrade head
uv run uvicorn agent_observability.app:fastapi_app --host 0.0.0.0 --port 8000
```

会话上下文配置：

```dotenv
OPENAI_MODEL=GPT-5.6-Luna
MODEL_CONTEXT_WINDOW_TOKENS=128000
CONTEXT_COMPRESSION_THRESHOLD=0.60
MODEL_OUTPUT_TOKEN_RESERVE=4096
```

服务启动时会优先从模型服务的 `/models` 获取上下文窗口；中转站未返回该字段时使用 `MODEL_CONTEXT_WINDOW_TOKENS`。请求上下文达到 60% 后，会在当前请求内同步生成摘要，再继续回答当前问题。页面右侧会展示会话累计 Token、当前上下文 Token、模型上下文窗口和使用率。

打开 http://localhost:8000，在页面中注册并登录。PostgreSQL 使用本地 Docker 数据卷保存用户、会话、原始消息、摘要和长期记忆。

可观测性服务：Prometheus `http://localhost:9090`，Grafana `http://localhost:3000`（`admin/admin`），Tempo `http://localhost:3200`。
