# Agent Observability

A comprehensive observability solution for AI agents built with LangChain and LangGraph, featuring OpenTelemetry tracing, Prometheus metrics, and Grafana dashboards.

## Overview

This project demonstrates a production-oriented observability foundation for AI agents, providing:

- **Distributed Tracing**: Track agent execution flows across LLM calls, tool invocations, and API requests
- **Metrics Collection**: Monitor token usage, latency, errors, and throughput
- **Real-time Monitoring**: Visualize performance and health through Grafana dashboards
- **Operational foundation**: Built with FastAPI and designed to be extended for deployment
- **User accounts and memory**: Email registration/login, user-isolated conversations, raw messages, summaries, and long-term memories

## Features

### 🔍 **Comprehensive Tracing**
- HTTP request tracing with middleware
- LLM call instrumentation (OpenAI GPT-4)
- Tool execution tracking (weather lookup)
- Error recording and exception handling

### 📊 **Rich Metrics**
- **Token Usage**: Input/output token consumption tracking
- **Latency Monitoring**: HTTP requests, LLM calls, and external API latency
- **Error Tracking**: Categorized error counting by component
- **Request Throughput**: HTTP request rates and status codes

### 🎯 **Agent Intelligence**
- Simple routing logic for weather queries
- Fixed demo weather responses without external weather API dependency
- LangGraph workflow management
- Structured state management

### 🚀 **Production Stack**
- FastAPI web framework
- Prometheus metrics collection
- Grafana visualization
- Docker Compose orchestration

## Architecture

```
┌─────────────┐    ┌──────────────┐    ┌─────────────┐
│   FastAPI   │    │  LangGraph   │    │ OpenTelemetry│
│   Server    │───▶│   Agent      │───▶│   Tracing   │
│             │    │              │    │             │
└─────────────┘    └──────────────┘    └─────────────┘
       │                   │                   │
       ▼                   ▼                   ▼
┌─────────────┐    ┌──────────────┐    ┌─────────────┐
│ Prometheus  │    │   OpenAI     │    │   Weather   │
│  Metrics    │    │    API       │    │     API     │
└─────────────┘    └──────────────┘    └─────────────┘
       │
       ▼
┌─────────────┐
│   Grafana   │
│ Dashboards  │
└─────────────┘
```

## Quick Start

### Prerequisites

- Python 3.12+
- Docker & Docker Compose
- OpenAI API key

### 1. Clone and Setup

```bash
git clone <repository-url>
cd agent_observability
```

### 2. Install Dependencies

Using uv (recommended):
```bash
uv sync
```

Or using pip:
```bash
pip install -e .
```

### 3. Environment Configuration

Create a `.env` file:
```bash
OPENAI_API_KEY=your_openai_api_key_here
OPENAI_BASE_URL=http://127.0.0.1:8080/v1
OPENAI_MODEL=GPT-5.6-Luna
# /models 不返回上下文窗口时使用此值
MODEL_CONTEXT_WINDOW_TOKENS=128000
CONTEXT_COMPRESSION_THRESHOLD=0.60
MODEL_OUTPUT_TOKEN_RESERVE=4096
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
DATABASE_URL=postgresql+asyncpg://agent:agent@127.0.0.1:5432/agent_observability
AUTH_COOKIE_NAME=agent_session
SESSION_TTL_DAYS=7
SESSION_SECURE=false
EMBEDDING_BASE_URL=
EMBEDDING_API_KEY=
EMBEDDING_MODEL=
EMBEDDING_DIMENSIONS=
```

### 4. Start Monitoring Stack

```bash
docker compose up -d
```

This starts:
- **Prometheus**: http://localhost:9090
- **Grafana**: http://localhost:3000 (admin/admin)
- **Tempo**: http://localhost:3200
- **OpenTelemetry Collector**: OTLP HTTP on http://localhost:4318
- **PostgreSQL/pgvector**: PostgreSQL on localhost:5432

Grafana provisions the Prometheus and Tempo datasources automatically. Prometheus scrapes the API metrics endpoint at `http://host.docker.internal:8000/metrics`. The API sends traces to the Collector at `http://127.0.0.1:4318`.

### 5. Run the Agent API

```bash
uv run alembic upgrade head
uv run uvicorn agent_observability.app:fastapi_app --host 0.0.0.0 --port 8000
```

The API will be available at http://localhost:8000. Open the page to register/login, then send messages. Open Grafana Explore and choose the `Tempo` datasource to inspect traces.

The application queries the configured model through the OpenAI-compatible `/models` endpoint at startup. If the provider does not expose a context window, `MODEL_CONTEXT_WINDOW_TOKENS` is used. When the estimated prompt plus the reserved output tokens reaches `CONTEXT_COMPRESSION_THRESHOLD`, the current request synchronously creates a conversation summary before continuing. Raw messages remain stored in PostgreSQL; subsequent prompts use the summary and messages after the summary coverage point.

## API Endpoints

### Core Endpoints

- `GET /` - Agent chat web interface
- `GET /health` - Health check
- `POST /agent-call` - Main agent endpoint
- `POST /agent-call/stream` - SSE streaming agent endpoint
- `GET /metrics` - Prometheus metrics
- `POST /auth/register` - Email registration
- `POST /auth/login` - Login and HttpOnly session cookie
- `POST /auth/logout` - Revoke current session
- `GET /auth/me` - Current logged-in user
- `GET /runtime/model` - Current model context window and metadata source
- `GET /conversations` - Current user's conversations
- `GET /conversations/{id}/messages` - Current user's raw messages
- `GET /memories` - Current user's active long-term memories
- `DELETE /memories/{id}` - Archive a user's memory

### Test Endpoints

- `GET /external-api-call` - Simulated API call (1-5s latency)
- `GET /external-api-high-latency` - High latency simulation (30-50s)

### Agent Usage Example

先在 Web 页面完成注册或登录。`/agent-call` 依赖 HttpOnly Cookie，不接受前端传入的 `user_id` 作为权限依据。

Response:
```json
{
  "query": "What is the weather in Paris?",
  "response": "The weather in Paris is 20°C, windspeed 5 km/h."
}
```

## Monitoring & Observability

### Metrics Available

| Metric | Type | Description |
|--------|------|-------------|
| `llm_tokens_in` | Counter | Input tokens consumed |
| `llm_tokens_out` | Counter | Output tokens generated |
| `llm_errors` | Counter | LLM and tool execution errors |
| `llm_latency_seconds` | Histogram | LLM call latency |
| `external_api_latency_seconds` | Histogram | External API call latency |
| `http_requests_total` | Counter | Total HTTP requests |
| `http_request_latency_seconds` | Histogram | HTTP request latency |
| `agent_memory_extraction_total` | Counter | Memory extraction jobs |
| `agent_memory_recall_total` | Counter | Memory recall operations |

### Grafana Dashboards

Access Grafana at http://localhost:3000 with credentials `admin/admin`.

The Prometheus and Tempo datasources are provisioned automatically. Metrics and traces are stored in Docker volumes so they survive container recreation.

![Grafana Dashboard](static/grafana.png)

**Key Metrics to Monitor:**
- Request rate and latency percentiles
- Token usage trends and costs
- Error rates by component
- External API performance

### Trace Analysis

Traces are sent through the OpenTelemetry Collector to Grafana Tempo when `OTEL_EXPORTER_OTLP_ENDPOINT` is configured. Without that variable, the application falls back to console export. This demo currently records complete user queries, LLM prompts/responses, and tool results in spans by explicit configuration.

## Development

### Project Structure

```
src/agent_observability/
├── __init__.py          # Package initialization
├── main.py             # CLI entry point
├── app.py              # FastAPI application and middleware
├── agent.py            # LangGraph agent implementation
└── trace.py            # OpenTelemetry configuration
```

### Key Components

- **`app.py`**: FastAPI application with observability middleware
- **`agent.py`**: LangGraph-based agent with weather tool
- **`trace.py`**: OpenTelemetry setup and metric definitions
- **`models.py` / `repositories.py`**: User, conversation, raw message, summary, memory, and durable job storage
- **`memory.py` / `jobs.py`**: Extraction, embedding, recall, and retryable background processing
- **`main.py`**: Application entry point

### Adding New Tools

1. Create your tool function in `agent.py`
2. Add tracing with `trace.tracer.start_as_current_span()`
3. Record relevant metrics and attributes
4. Update the agent routing logic

Example:
```python
async def my_tool(input_data: str) -> str:
    with trace.tracer.start_as_current_span("tool.my_tool") as span:
        # Your tool logic here
        span.set_attribute("tool.input", input_data)
        return result
```

### Custom Metrics

Add new metrics in `trace.py`:
```python
my_metric = meter.create_counter(
    "my_metric_name",
    description="Description of my metric"
)
```

## Configuration

### Environment Variables

- `OPENAI_API_KEY`: Required for LLM functionality
- `OPENAI_BASE_URL`: OpenAI-compatible API endpoint
- `OPENAI_MODEL`, `MODEL_CONTEXT_WINDOW_TOKENS`, `CONTEXT_COMPRESSION_THRESHOLD`, `MODEL_OUTPUT_TOKEN_RESERVE`: Conversation context and compression settings
- `OTEL_EXPORTER_OTLP_ENDPOINT`: OTLP HTTP Collector endpoint, normally `http://127.0.0.1:4318`
- `DATABASE_URL`: PostgreSQL async connection URL
- `AUTH_COOKIE_NAME`, `SESSION_TTL_DAYS`, `SESSION_SECURE`: Server-side session settings
- `EMBEDDING_BASE_URL`, `EMBEDDING_API_KEY`, `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`: Embedding settings; `EMBEDDING_BASE_URL` is the complete endpoint and the application will not append a path
- `MEMORY_TOP_K`, `MEMORY_SIMILARITY_THRESHOLD`: Memory recall settings

### Prometheus Configuration

The Prometheus configuration is in `prometheus.yml`. The default setup scrapes `http://host.docker.internal:8000/metrics` every 5 seconds.

### Docker Compose

The monitoring stack includes:
- Prometheus (port 9090)
- Grafana (port 3000)
- Tempo (port 3200)
- OpenTelemetry Collector OTLP HTTP receiver (port 4318)
- Network configuration for cross-container communication
- Persistent Prometheus, Grafana, and Tempo volumes
- Automatic Prometheus and Tempo datasource provisioning

## Production Considerations

### Scaling

- Use object storage for Tempo in production instead of the local filesystem backend
- Keep the OpenTelemetry Collector between services and trace storage for batching, retries, and routing
- Implement proper authentication and rate limiting
- Configure resource limits for containers
- Use persistent volumes for Prometheus and Grafana data
- Redact or disable complete prompt and response span attributes when handling sensitive data

### Security

- Secure Grafana with proper authentication
- Use secrets management for API keys
- Implement proper CORS policies
- Add request validation and sanitization

### Monitoring

- Set up alerting rules in Prometheus
- Create comprehensive Grafana dashboards
- Monitor token costs and usage limits
- Track error rates and performance regressions

## Contributing

1. Fork the repository
2. Create a feature branch
3. Add tests for new functionality
4. Ensure all metrics and traces are properly instrumented
5. Submit a pull request

## License

No license file is currently included in this repository.

## Acknowledgments

- [OpenTelemetry](https://opentelemetry.io/) for observability standards
- [LangChain](https://langchain.com/) and [LangGraph](https://langchain-ai.github.io/langgraph/) for agent frameworks
- [FastAPI](https://fastapi.tiangolo.com/) for the web framework
- [Prometheus](https://prometheus.io/) and [Grafana](https://grafana.com/) for monitoring stack
