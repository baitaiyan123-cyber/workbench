from datetime import datetime
from uuid import UUID

from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator

from agent_workbench.agent.content_schema import MessagePart


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=256)


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=256)


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    email: EmailStr


class AuthResponse(BaseModel):
    user: UserResponse
    session_token: str


class WorkspaceCreateRequest(BaseModel):
    workspace_id: UUID | None = None
    display_name: str = Field(min_length=1, max_length=200)
    local_root_alias: str = Field(min_length=1, max_length=200)
    root_fingerprint: str = Field(min_length=8, max_length=128)


class WorkspaceResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    display_name: str
    local_root_alias: str
    root_fingerprint: str
    status: str
    last_used_at: datetime


class ConversationCreateRequest(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    workspace_id: UUID | None = None


class ConversationUpdateRequest(BaseModel):
    title: str = Field(min_length=1, max_length=200)

    @field_validator("title")
    @classmethod
    def normalize_title(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("标题不能为空")
        return normalized


class ModelConfigRequest(BaseModel):
    base_url: str = Field(min_length=1, max_length=500)
    api_key: str = Field(min_length=1, max_length=500)
    model_name: str = Field(min_length=1, max_length=200)
    context_window_tokens: int = Field(default=128_000, gt=0, le=10_000_000)

    @field_validator("base_url")
    @classmethod
    def normalize_base_url(cls, value: str) -> str:
        normalized = value.strip().rstrip("/")
        if not normalized.startswith(("http://", "https://")):
            raise ValueError("接口地址必须以 http:// 或 https:// 开头")
        return normalized

    @field_validator("api_key", "model_name")
    @classmethod
    def normalize_required_text(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("不能为空")
        return normalized


class SkillPromptRequest(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    content: str = Field(min_length=1, max_length=200_000)

    @field_validator("name", "content")
    @classmethod
    def normalize_skill_text(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("不能为空")
        return normalized


class ConnectorPromptRequest(BaseModel):
    id: str = Field(min_length=1, max_length=100)
    name: str = Field(min_length=1, max_length=200)
    source: Literal["remote", "package"]
    transport: Literal["streamable-http", "sse", "stdio"]
    url: str | None = Field(default=None, max_length=2000)

    @model_validator(mode="before")
    @classmethod
    def support_legacy_url_connector(cls, value):
        if isinstance(value, dict) and "id" not in value and "source" not in value and "transport" not in value:
            value = {
                **value,
                "id": f"legacy-{value.get('name', '')}",
                "source": "remote",
                "transport": "streamable-http",
            }
        return value

    @model_validator(mode="after")
    def validate_target(self) -> "ConnectorPromptRequest":
        if self.source == "remote" and self.transport in {"streamable-http", "sse"} and not self.url:
            raise ValueError("远程连接器缺少 URL")
        return self

    @field_validator("id", "name")
    @classmethod
    def normalize_connector_text(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("不能为空")
        return normalized

    @field_validator("url")
    @classmethod
    def normalize_connector_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        if not normalized:
            raise ValueError("不能为空")
        return normalized


class RunCreateRequest(BaseModel):
    content: str = Field(min_length=1, max_length=100_000)
    model: ModelConfigRequest | None = None
    skills: list[SkillPromptRequest] = Field(default_factory=list, max_length=20)
    connectors: list[ConnectorPromptRequest] = Field(default_factory=list, max_length=20)
    permission_mode: Literal["default", "full"] = "default"
    execution_mode: Literal["single", "auto"] = "auto"


class ConversationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    workspace_id: UUID | None
    title: str | None
    status: str
    last_run_id: UUID | None
    created_at: datetime
    updated_at: datetime
    last_input_tokens: int = 0
    last_output_tokens: int = 0
    context_window_tokens: int = 0
    context_usage_ratio: float = 0
    compression_count: int = 0


class MessageResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    run_id: UUID | None
    role: str
    parts: list[MessagePart]
    status: str
    input_tokens: int | None
    output_tokens: int | None
    created_at: datetime


class RunResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    conversation_id: UUID
    status: str
    model_name: str | None
    error_message: str | None
    input_tokens: int | None
    output_tokens: int | None
    finished_at: datetime | None
    created_at: datetime
    parent_run_id: UUID | None = None
    role: str = "parent"
    depth: int = 0


class CollaborationProgressResponse(BaseModel):
    stage: str = ""
    status: str = ""
    title: str = ""
    summary: str = ""
    tool: str | None = None
    duration_ms: int | None = None


class DelegationTaskResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    parent_run_id: UUID
    child_run_id: UUID | None
    title: str
    instruction: str
    role: str
    status: str
    priority: int
    depends_on: list[str]
    error_message: str | None
    created_at: datetime
    started_at: datetime | None
    completed_at: datetime | None
    latest_progress: CollaborationProgressResponse | None = None
    recent_progress: list[CollaborationProgressResponse] = Field(default_factory=list)
    tool_count: int = Field(default=0, ge=0)


class AgentReportResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    child_run_id: UUID
    summary: str
    findings: list[dict]
    recommendations: list[str]
    artifacts: list[dict]
    confidence: float = Field(ge=0, le=1)
    needs_follow_up: bool
    created_at: datetime | None = None


class CollaborationPlanResponse(BaseModel):
    parent_run_id: UUID
    status: str
    tasks: list[DelegationTaskResponse]
    reports: list[AgentReportResponse]


class CollaborationDecisionRequest(BaseModel):
    accepted: bool


class EventResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    sequence: int
    event_type: str
    payload_json: dict
    created_at: datetime


class TimelineProgressItem(BaseModel):
    stage: str = ""
    status: str = ""
    title: str = ""
    summary: str = ""
    tool: str | None = None
    request_id: str | None = None
    step_id: str | None = None
    result_id: str | None = None
    result_chars: int | None = None
    command: str | None = None
    exit_code: int | None = None
    output: str | None = None


class TimelineRunResponse(BaseModel):
    run_id: UUID
    parent_run_id: UUID | None = None
    role: str = "parent"
    depth: int = 0
    status: str
    parts: list[MessagePart]
    progress: list[TimelineProgressItem]
    reasoning: dict[str, str]
    duration_ms: int | None = None
    collaboration: CollaborationPlanResponse | None = None


class ConversationTimelineResponse(BaseModel):
    runs: list[TimelineRunResponse]

