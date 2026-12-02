from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from langchain_core.messages import AIMessageChunk
from langchain_openai import ChatOpenAI


@dataclass(frozen=True)
class ModelConfig:
    base_url: str
    api_key: str
    model_name: str
    context_window_tokens: int


WORKSPACE_TOOL_DEFINITIONS = [
    {
        "type": "function",
        "function": {
            "name": "workspace_list",
            "description": "列出工作区内指定相对目录的资源和子目录。",
            "parameters": {
                "type": "object",
                "properties": {"path": {"type": "string", "description": "相对路径，根目录使用 ."}},
                "required": ["path"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "workspace_read",
            "description": "读取工作区内的文本资源。",
            "parameters": {
                "type": "object",
                "properties": {"path": {"type": "string", "description": "工作区内的相对路径"}},
                "required": ["path"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "workspace_write",
            "description": "创建或覆盖工作区内的文本资源，需要用户确认。",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "content": {"type": "string"},
                    "expected_hash": {"type": "string"},
                },
                "required": ["path", "content"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "workspace_edit",
            "description": "按完整文本替换工作区内的资源，需要用户确认并校验 hash。",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "patch": {"type": "string", "description": "修改后的完整资源内容"},
                    "expected_hash": {"type": "string"},
                },
                "required": ["path", "patch", "expected_hash"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "workspace_exec",
            "description": "在工作区沙箱中执行 shell 命令（构建、测试、安装依赖、git 等）。cwd 必须是工作区内的相对路径，命令不支持交互式输入。可写路径只有工作区和 $TMPDIR；临时脚本、下载中间文件和缓存必须写入 $TMPDIR 或工作区，禁止直接写 /tmp 或其他工作区外绝对路径。命令失败后先根据 stderr 和退出码修正，再重试，不能原样重复失败命令。",
            "parameters": {
                "type": "object",
                "properties": {
                    "command": {"type": "string", "description": "要执行的 shell 命令"},
                    "cwd": {"type": "string", "description": "工作区内相对路径，根目录使用 ."},
                    "timeout_ms": {
                        "type": "integer",
                        "description": "超时毫秒数，默认 30000，最大 300000",
                    },
                },
                "required": ["command"],
                "additionalProperties": False,
            },
        },
    },
]


def build_chat_model(
    config: ModelConfig | None,
    external_tools: Sequence[Any] = (),
    workspace_tools: Sequence[dict[str, Any]] | None = None,
):
    if config is None:
        raise RuntimeError("尚未配置模型，请先在设置中配置模型")
    return _build_model(config).bind_tools(
        [*(workspace_tools if workspace_tools is not None else WORKSPACE_TOOL_DEFINITIONS), *external_tools]
    )


def build_summary_model(config: ModelConfig | None):
    if config is None:
        raise RuntimeError("尚未配置模型，请先在设置中配置模型")
    return _build_model(config)


class ReasoningChatOpenAI(ChatOpenAI):
    """OpenAI-compatible client that keeps ``reasoning_content`` on both directions."""

    def _get_request_payload(self, input_: Any, *, stop: list[str] | None = None, **kwargs: Any) -> dict:
        payload = super()._get_request_payload(input_, stop=stop, **kwargs)
        for source, target in zip(self._convert_input(input_).to_messages(), payload.get("messages", [])):
            if target.get("role") != "assistant":
                continue
            reasoning = source.additional_kwargs.get("reasoning_content")
            if isinstance(reasoning, str):
                target["reasoning_content"] = reasoning
        return payload

    def _create_chat_result(self, response: Any, generation_info: dict | None = None):
        result = super()._create_chat_result(response, generation_info)
        reasoning = _message_reasoning(response)
        if reasoning:
            result.generations[0].message.additional_kwargs["reasoning_content"] = reasoning
        return result

    def _convert_chunk_to_generation_chunk(
        self,
        chunk: dict,
        default_chunk_class: type,
        base_generation_info: dict | None,
    ):
        generation = super()._convert_chunk_to_generation_chunk(
            chunk, default_chunk_class, base_generation_info
        )
        if generation is None or not isinstance(generation.message, AIMessageChunk):
            return generation
        reasoning = _chunk_reasoning(chunk)
        if reasoning:
            generation.message.additional_kwargs["reasoning_content"] = reasoning
        return generation


def _message_reasoning(response: Any) -> str | None:
    if isinstance(response, dict):
        choices = response.get("choices") or []
        message = choices[0].get("message") if choices else None
        reasoning = message.get("reasoning_content") if isinstance(message, dict) else None
    else:
        choices = getattr(response, "choices", None) or []
        reasoning = getattr(choices[0].message, "reasoning_content", None) if choices else None
    return reasoning if isinstance(reasoning, str) and reasoning else None


def _chunk_reasoning(chunk: dict) -> str | None:
    choices = chunk.get("choices") or chunk.get("chunk", {}).get("choices") or []
    if not choices:
        return None
    delta = choices[0].get("delta") or {}
    reasoning = delta.get("reasoning_content")
    return reasoning if isinstance(reasoning, str) and reasoning else None


def _build_model(config: ModelConfig):
    return ReasoningChatOpenAI(
        api_key=config.api_key,
        base_url=config.base_url,
        model=config.model_name,
        timeout=120,
        max_retries=1,
    )
