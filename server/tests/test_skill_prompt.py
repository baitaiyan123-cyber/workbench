from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from pydantic import ValidationError

from agent_workbench.agent.context import (
    build_agent_messages,
    estimate_context_tokens,
    prepare_conversation_context,
)
from agent_workbench.api.conversations import format_skill_prompt
from agent_workbench.agent.prompts import SYSTEM_PROMPT
from agent_workbench.config import Settings
from agent_workbench.schemas import RunCreateRequest, SkillPromptRequest


SKILL = SkillPromptRequest(name="编程大神", content="# 编程大神\n\n先读项目约定，再改代码。")


def make_settings() -> Settings:
    return Settings(
        model_context_window_tokens=100_000,
        context_compression_threshold=0.9,
        model_output_token_reserve=1000,
    )


def test_system_prompt_defines_workbench_identity_response():
    expected = "我是 WorkBench AI 助手。我可以帮你处理各种任务——研究资料、撰写文档、分析数据、编写代码，以及操作本地文件和工具等。有什么我可以帮你的吗？"

    assert expected in SYSTEM_PROMPT


def test_system_prompt_limits_web_search_to_realtime_needs():
    expected = "联网搜索工具会始终可用；仅当回答确实需要实时信息、公开网页或用户明确要求联网时才调用，普通问答、代码分析和本地文件任务不要主动搜索。"

    assert expected in SYSTEM_PROMPT


def test_run_request_accepts_multiple_skill_prompts():
    payload = RunCreateRequest(
        content="实现登录页",
        skills=[
            {"name": "编程大神", "content": "先读项目约定，再改代码。"},
            {"name": "写作助手", "content": "输出简体中文。"},
        ],
    )

    assert payload.skills is not None
    assert [skill.name for skill in payload.skills] == ["编程大神", "写作助手"]


def test_run_request_rejects_blank_skill_content():
    with pytest.raises(ValidationError):
        RunCreateRequest(
            content="实现登录页",
            skills=[{"name": "编程大神", "content": "   "}],
        )


def test_skill_prompt_is_empty_when_missing():
    assert format_skill_prompt(None) == ""
    assert format_skill_prompt([]) == ""


def test_skill_prompt_wraps_skill_content():
    prompt = format_skill_prompt([SKILL])

    assert "当前会话已启用技能" in prompt
    assert "编程大神" in prompt
    assert "先读项目约定，再改代码。" in prompt


def test_skill_prompt_includes_every_enabled_skill():
    prompt = format_skill_prompt([
        SKILL,
        SkillPromptRequest(name="写作助手", content="输出简体中文。"),
    ])

    assert "编程大神" in prompt
    assert "写作助手" in prompt
    assert "输出简体中文。" in prompt


def test_build_agent_messages_inserts_skill_after_system_prompt():
    messages = build_agent_messages(
        [{"role": "user", "content": "历史"}],
        "继续",
        skill_prompt=format_skill_prompt([SKILL]),
    )

    assert messages[0]["role"] == "system"
    assert messages[1]["role"] == "system"
    assert "编程大神" in messages[1]["content"]
    assert messages[-2] == {"role": "user", "content": "历史"}
    assert messages[-1] == {"role": "user", "content": "继续"}


def test_estimate_context_tokens_counts_skill_prompt():
    base = estimate_context_tokens("系统", "", [], "问题")
    with_skill = estimate_context_tokens("系统", "", [], "问题", skill_prompt="x" * 400)

    assert with_skill > base


@pytest.mark.asyncio
async def test_prepare_context_injects_skill_prompt():
    message = SimpleNamespace(
        id=uuid4(),
        role="user",
        parts=[{"type": "markdown", "content": "开始"}],
    )
    db = SimpleNamespace(commit=AsyncMock(), rollback=AsyncMock())

    with (
        patch(
            "agent_workbench.agent.context.list_messages",
            new=AsyncMock(return_value=[message]),
        ),
        patch(
            "agent_workbench.agent.context.get_conversation_summary",
            new=AsyncMock(return_value=None),
        ),
    ):
        result = await prepare_conversation_context(
            db,
            user_id=uuid4(),
            conversation_id=uuid4(),
            current_message_id=message.id,
            current_query="继续",
            settings=make_settings(),
            summary_model=None,
            skill_prompt=format_skill_prompt([SKILL]),
        )

    assert result.messages[1]["role"] == "system"
    assert "先读项目约定" in result.messages[1]["content"]
    assert result.messages[-1] == {"role": "user", "content": "继续"}


def test_system_prompt_spells_out_structured_marker_contract():
    for fragment in (
        "```chart",
        "```table",
        "```image",
        "chartType",
        "columns",
        "保留围栏语言",
        "不得添加 type 字段",
    ):
        assert fragment in SYSTEM_PROMPT, f"prompt missing marker contract: {fragment}"
