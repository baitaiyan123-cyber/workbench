from enum import StrEnum
from typing import Any
from uuid import UUID

from pydantic import BaseModel, Field


WORKSPACE_TOOLS = frozenset(
    {"workspace.list", "workspace.read", "workspace.write", "workspace.edit", "workspace.exec"}
)
WRITE_TOOLS = frozenset({"workspace.write", "workspace.edit"})
EXEC_TOOLS = frozenset({"workspace.exec"})
TOOL_ALIASES = {
    "fs.list": "workspace.list",
    "fs.read": "workspace.read",
    "fs.write": "workspace.write",
    "fs.edit": "workspace.edit",
    "fs.exec": "workspace.exec",
}


def normalize_tool_name(name: str) -> str:
    canonical = name.replace("_", ".")
    normalized = TOOL_ALIASES.get(canonical, canonical)
    if normalized not in WORKSPACE_TOOLS:
        raise ValueError(f"未知工作区工具：{name}")
    return normalized


class ToolStatus(StrEnum):
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    REJECTED = "rejected"
    CONFLICT = "conflict"
    CANCELLED = "cancelled"
    WAITING_FOR_CLIENT = "waiting_for_client"


class ToolRequest(BaseModel):
    type: str = "tool.request"
    request_id: str = Field(min_length=1, max_length=128)
    run_id: UUID
    workspace_id: UUID
    tool: str
    path: str
    arguments: dict[str, Any] = Field(default_factory=dict)
    expected_hash: str | None = None
    patch: str | None = None
    command: str | None = None
    cwd: str | None = None
    timeout_ms: int | None = None
    requires_approval: bool = False


class ToolResult(BaseModel):
    type: str = "tool.result"
    request_id: str
    success: bool
    status: ToolStatus
    data: dict[str, Any] = Field(default_factory=dict)
    error_code: str | None = None
    error_message: str | None = None

