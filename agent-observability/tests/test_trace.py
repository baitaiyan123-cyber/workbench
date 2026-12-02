from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.trace.export import ConsoleSpanExporter

from agent_observability import trace


def test_trace_exporter_uses_otlp_when_endpoint_is_configured(monkeypatch):
    monkeypatch.setenv(
        "OTEL_EXPORTER_OTLP_ENDPOINT",
        "http://127.0.0.1:4318",
    )

    exporter = trace.create_span_exporter()

    assert isinstance(exporter, OTLPSpanExporter)


def test_trace_exporter_falls_back_to_console_without_endpoint(monkeypatch):
    monkeypatch.delenv("OTEL_EXPORTER_OTLP_ENDPOINT", raising=False)
    monkeypatch.delenv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", raising=False)

    exporter = trace.create_span_exporter()

    assert isinstance(exporter, ConsoleSpanExporter)
