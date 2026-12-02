from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, model_validator


class ConnectorTarget(BaseModel):
    id: str = Field(min_length=1, max_length=100)
    name: str = Field(min_length=1, max_length=200)
    source: Literal["remote", "package"]
    transport: Literal["streamable-http", "sse", "stdio"]
    url: str | None = Field(default=None, max_length=2000)
    bearer_token: str | None = None
    headers: dict[str, str] = Field(default_factory=dict)
    command: str | None = None
    args: list[str] = Field(default_factory=list)
    cwd: str | None = None
    env: dict[str, str] = Field(default_factory=dict)
    port_env: str | None = None
    path: str | None = None
    max_sse_event_size_bytes: int | None = Field(default=None, gt=0, le=33_554_432)

    @model_validator(mode="after")
    def validate_transport_fields(self) -> "ConnectorTarget":
        if self.transport in {"streamable-http", "sse"} and not self.url and self.source == "remote":
            raise ValueError("远程连接器缺少 URL")
        if self.transport == "stdio" and self.source == "package" and not self.command:
            raise ValueError("本地 stdio 连接器缺少启动命令")
        if self.source == "package" and self.transport == "streamable-http" and not self.port_env:
            raise ValueError("本地 HTTP 连接器缺少端口变量名")
        return self


class ConnectorRuntimeView(BaseModel):
    connector_id: str
    status: Literal["closed", "installing", "starting", "running", "stopping", "start-failed", "connection-failed"]
    pid: int | None = None
    port: int | None = None
    tool_count: int = 0
    started_at: datetime | None = None
    last_health_at: datetime | None = None
    last_error: str | None = None
