from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator


class AuthCredentials(BaseModel):
    email: str
    password: str = Field(min_length=8, max_length=128)

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        value = value.strip().lower()
        if "@" not in value or "." not in value.rsplit("@", 1)[-1]:
            raise ValueError("请输入有效的邮箱地址")
        return value


class RegisterRequest(AuthCredentials):
    confirm_password: str = Field(min_length=8, max_length=128)


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    email: str


class AgentInputDTO(BaseModel):
    query: str = Field(min_length=1, max_length=2000)
    conversation_id: UUID | None = None


class ConversationResponse(BaseModel):
    id: UUID
    title: str | None


class MemoryResponse(BaseModel):
    id: UUID
    content: str
    category: str
    status: str
