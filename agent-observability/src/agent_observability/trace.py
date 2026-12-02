import atexit
import logging
import os

from opentelemetry import trace, metrics
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.exporter.prometheus import PrometheusMetricReader
from opentelemetry.sdk.trace.export import BatchSpanProcessor, ConsoleSpanExporter


# --- Setup Logging ---
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
logger = logging.getLogger("llm_agent")

# --- Setup Tracing ---
resource = Resource.create({"service.name": "llm-agent"})
provider = TracerProvider(resource=resource)


def create_span_exporter():
    if os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT") or os.getenv(
        "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"
    ):
        return OTLPSpanExporter()
    return ConsoleSpanExporter()


processor = BatchSpanProcessor(create_span_exporter())
provider.add_span_processor(processor)
trace.set_tracer_provider(provider)
tracer = trace.get_tracer("llm_agent_tracer")
atexit.register(provider.shutdown)

# --- Setup Metrics (Prometheus) ---
reader = PrometheusMetricReader()
meter_provider = MeterProvider(resource=resource, metric_readers=[reader])
metrics.set_meter_provider(meter_provider)
meter = metrics.get_meter("llm_agent_meter")

# Define metrics
tokens_in_counter = meter.create_counter(
    "llm_tokens_in", description="Number of input tokens"
)
tokens_out_counter = meter.create_counter(
    "llm_tokens_out", description="Number of output tokens"
)
error_counter = meter.create_counter(
    "llm_errors", description="Number of errors during agent execution"
)

api_latency = meter.create_histogram(
    "external_api_latency_seconds",
    description="Latency of external API calls",
    unit="s",
)

request_counter = meter.create_counter(
    "http_requests_total",
    description="Total number of HTTP requests",
)

request_latency = meter.create_histogram(
    "http_request_latency_seconds",
    description="Latency of HTTP requests",
    unit="s",
)

llm_latency = meter.create_histogram(
    "llm_latency_seconds",
    description="Latency of LLM calls",
    unit="s",
)

memory_extraction_counter = meter.create_counter(
    "agent_memory_extraction_total",
    description="Number of memory extraction jobs",
)
memory_recall_counter = meter.create_counter(
    "agent_memory_recall_total",
    description="Number of memory recall operations",
)


__all__ = [
    "tracer",
    "request_latency",
    "tokens_in_counter",
    "tokens_out_counter",
    "error_counter",
    "api_latency",
    "request_counter",
    "llm_latency",
    "memory_extraction_counter",
    "memory_recall_counter",
]
