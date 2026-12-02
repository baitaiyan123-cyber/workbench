from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

_REDACT_PATTERN = re.compile(
    r"(?i)\b(api[_-]?key|token|password|cookie|authorization)(\s*[:=]\s*)((?:bearer\s+)?[^\s,;]+)"
)


@dataclass(frozen=True)
class ToolFailure:
    error_code: str
    user_message: str
    technical_message: str
    retryable: bool


def redact_text(text: str) -> str:
    return _REDACT_PATTERN.sub(r"\1\2[REDACTED]", text)


def _exception_chain(exc: BaseException) -> list[BaseException]:
    chain: list[BaseException] = []
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        chain.append(current)
        current = current.__cause__ or current.__context__
    return chain


def _haystack(exc: BaseException) -> str:
    parts: list[str] = []
    for item in _exception_chain(exc):
        parts.append(type(item).__name__)
        parts.append(str(item))
    return " ".join(parts).lower()


def classify_tool_error(
    exc: BaseException,
    *,
    connector_name: str | None = None,
    tool_name: str | None = None,
) -> ToolFailure:
    haystack = _haystack(exc)
    technical = redact_text(str(exc) or type(exc).__name__)
    context = " · ".join(part for part in (connector_name, tool_name) if part)
    if context:
        technical = f"{context}: {technical}"

    if "mcpstorageerror" in haystack:
        return ToolFailure(
            error_code="STORAGE_UNAVAILABLE",
            user_message="对象存储不可用，请检查 MinIO 服务",
            technical_message=technical,
            retryable=True,
        )
    if "sseerror" in haystack or "server-sent event exceeded" in haystack or "byte limit" in haystack:
        return ToolFailure(
            error_code="MCP_SSE_EVENT_TOO_LARGE",
            user_message="返回数据过大，超过当前连接器限制",
            technical_message=technical,
            retryable=False,
        )
    if "401" in haystack or "403" in haystack or "unauthorized" in haystack or "forbidden" in haystack:
        return ToolFailure(
            error_code="MCP_AUTH_FAILED",
            user_message="连接器鉴权失败",
            technical_message=technical,
            retryable=False,
        )
    if "tool not found" in haystack or "unknown tool" in haystack:
        return ToolFailure(
            error_code="MCP_TOOL_NOT_FOUND",
            user_message="工具不存在",
            technical_message=technical,
            retryable=False,
        )
    if "timeout" in haystack or "timed out" in haystack or "timeouterror" in haystack:
        return ToolFailure(
            error_code="MCP_TIMEOUT",
            user_message="调用超时，请稍后重试",
            technical_message=technical,
            retryable=True,
        )
    if "connect" in haystack or "connection" in haystack or "unreachable" in haystack:
        return ToolFailure(
            error_code="MCP_CONNECTION_FAILED",
            user_message="连接器连接失败",
            technical_message=technical,
            retryable=True,
        )
    if "mcp 结果不存在" in haystack:
        return ToolFailure(
            error_code="MCP_RESULT_NOT_FOUND",
            user_message="MCP 结果不存在，请基于已有结果继续回答",
            technical_message=technical,
            retryable=True,
        )
    if "json" in haystack or "decode" in haystack or "parse" in haystack:
        return ToolFailure(
            error_code="MCP_RESULT_INVALID",
            user_message="返回结果无法解析",
            technical_message=technical,
            retryable=False,
        )
    return ToolFailure(
        error_code="MCP_PROTOCOL_ERROR",
        user_message="工具调用协议错误",
        technical_message=technical,
        retryable=False,
    )


def _normalize(value: Any) -> Any:
    if isinstance(value, Mapping):
        return {key: _normalize(item) for key, item in sorted(value.items(), key=lambda pair: str(pair[0]))}
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        return [_normalize(item) for item in value]
    return value


def fingerprint(tool_name: str, arguments: Mapping[str, Any]) -> str:
    payload = json.dumps(
        _normalize(arguments),
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(f"{tool_name}:{payload}".encode()).hexdigest()
