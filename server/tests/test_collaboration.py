import pytest


def test_parse_plan_accepts_independent_read_only_tasks():
    from agent_workbench.agent.collaboration import parse_delegation_plan

    plan = parse_delegation_plan(
        {
            "split": True,
            "reason": "两个独立视角",
            "tasks": [
                {"title": "浏览代码", "role": "explorer", "instruction": "找相关文件", "priority": 1, "depends_on": []},
                {"title": "检查风险", "role": "reviewer", "instruction": "找潜在问题", "priority": 2, "depends_on": []},
            ],
        }
    )

    assert plan.split is True
    assert [task.role for task in plan.tasks] == ["explorer", "reviewer"]
    assert plan.runnable_tasks() == plan.tasks


@pytest.mark.parametrize(
    "payload, message",
    [
        ({"split": True, "tasks": [{"title": "x", "role": "unknown", "instruction": "x"}]}, "role"),
        ({"split": True, "tasks": [{"title": "", "role": "explorer", "instruction": "x"}]}, "title"),
        ({"split": True, "tasks": [{"title": "x", "role": "explorer", "instruction": ""}]}, "instruction"),
    ],
)
def test_parse_plan_rejects_invalid_task_fields(payload, message):
    from agent_workbench.agent.collaboration import parse_delegation_plan

    with pytest.raises(ValueError, match=message):
        parse_delegation_plan(payload)


def test_parse_plan_rejects_cycles_and_more_than_six_tasks():
    from agent_workbench.agent.collaboration import parse_delegation_plan

    with pytest.raises(ValueError, match="cycle"):
        parse_delegation_plan(
            {
                "split": True,
                "tasks": [
                    {"id": "a", "title": "a", "role": "explorer", "instruction": "a", "depends_on": ["b"]},
                    {"id": "b", "title": "b", "role": "reviewer", "instruction": "b", "depends_on": ["a"]},
                ],
            }
        )

    with pytest.raises(ValueError, match="six"):
        parse_delegation_plan(
            {"split": True, "tasks": [
                {"title": str(index), "role": "explorer", "instruction": "read"}
                for index in range(7)
            ]}
        )


def test_permission_is_never_higher_than_parent():
    from agent_workbench.agent.collaboration import effective_permission

    assert effective_permission("default", "implementer") == "default"
    assert effective_permission("full", "explorer") == "default"
    assert effective_permission("full", "implementer") == "full"


def test_report_normalization_and_digest_are_bounded():
    from agent_workbench.agent.collaboration import build_report_digest, normalize_report

    report = normalize_report(
        {
            "summary": "发现问题",
            "findings": [{"severity": "high", "title": "问题", "path": "a.py", "line": 3, "evidence": "x"}],
            "recommendations": ["补测试"],
            "artifacts": [],
            "confidence": 0.8,
            "needs_follow_up": True,
        }
    )
    assert report.confidence == 0.8
    assert "发现问题" in build_report_digest([report], max_chars=80)
    assert len(build_report_digest([report], max_chars=80)) <= 80


def test_report_normalization_hides_raw_tool_protocol():
    from agent_workbench.agent.collaboration import normalize_report

    report = normalize_report(
        {
            "summary": "<tool_call><function=browser_navigate><parameter=url>https://example.com</parameter></function></tool_call>",
            "confidence": 0.4,
        }
    )

    assert "<tool_call>" not in report.summary
    assert "browser_navigate" not in report.summary
    assert report.summary


def test_synthesis_messages_tell_model_no_tools_are_available():
    from agent_workbench.agent.collaboration import build_synthesis_messages

    prepared = [
        {"role": "system", "content": "base system"},
        {"role": "user", "content": "对比北京和上海"},
    ]
    content, messages = build_synthesis_messages("对比北京和上海", prepared, "报告A")

    assert content == "对比北京和上海"
    assert messages is not None
    assert len(messages) == 3
    injected = messages[1]
    assert injected["role"] == "system"
    assert "没有任何可用工具" in injected["content"]
    assert "报告A" in injected["content"]
    assert messages[-1] == prepared[-1]


def test_synthesis_messages_without_digest_keep_input_unchanged():
    from agent_workbench.agent.collaboration import build_synthesis_messages

    prepared = [{"role": "user", "content": "hi"}]
    content, messages = build_synthesis_messages("hi", prepared, "")
    assert content == "hi"
    assert messages is prepared


def test_synthesis_messages_append_digest_to_content_without_messages():
    from agent_workbench.agent.collaboration import build_synthesis_messages

    content, messages = build_synthesis_messages("问题", None, "报告B")
    assert messages is None
    assert "报告B" in content
    assert "没有任何可用工具" in content
