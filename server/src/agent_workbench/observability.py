from __future__ import annotations

from time import perf_counter
from typing import Iterator

from opentelemetry import trace


tracer = trace.get_tracer("agent-workbench")


def safe_tool_attributes(
    *,
    workspace_id: str,
    relative_path: str,
    operation: str,
    absolute_root: str | None = None,
    api_key: str | None = None,
) -> dict[str, str]:
    del absolute_root, api_key
    return {
        "workspace.id": workspace_id,
        "workspace.relative_path": relative_path,
        "workspace.operation": operation,
    }


def tool_span(name: str, attributes: dict[str, str]) -> Iterator[object]:
    return tracer.start_as_current_span(name, attributes=attributes)


def elapsed_ms(started_at: float) -> float:
    return round((perf_counter() - started_at) * 1000, 2)
