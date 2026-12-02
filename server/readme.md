## 启动服务
uv run uvicorn agent_workbench.app:app --host 127.0.0.1 --port 8090

## 会话上下文压缩

服务会在每次 Agent run 前估算当前会话上下文。达到模型上下文窗口配置比例后，使用 LangChain 生成会话摘要，并将摘要与摘要覆盖点之后的近期消息传入 LangGraph。原始消息不会删除，摘要保存在 `agent_workbench.conversation_summaries`。

可在 `.env` 中调整：

```env
MODEL_CONTEXT_WINDOW_TOKENS=128000
CONTEXT_COMPRESSION_THRESHOLD=0.60
MODEL_OUTPUT_TOKEN_RESERVE=4096
```

摘要生成失败时会回退到未压缩历史，不会阻断当前会话。桌面端会显示当前上下文使用率、Token 数和压缩次数。

## 对象存储

MCP 工具的大结果存储在 MinIO（S3 兼容对象存储），不再落本地磁盘。启动服务前先在仓库根目录 `agent-observability/` 下执行 `docker compose up -d minio`；服务启动时会确保 bucket 存在，MinIO 不可用会直接报错终止启动。

可在 `.env` 中配置（默认值对应本地 docker 部署）：

```env
MINIO_ENDPOINT=127.0.0.1:9000
MINIO_ACCESS_KEY=minioadmin
MINIO_SECRET_KEY=minioadmin
MINIO_BUCKET=mcp-results
MINIO_SECURE=false
```

生产环境建议在 MinIO 控制台（`http://127.0.0.1:9001`，`agent-observability` compose 默认账号登录）为 bucket 配置对象生命周期过期规则，自动清理历史结果，避免存储无限增长。
