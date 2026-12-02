import pytest


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("fs.list", "workspace.list"),
        ("fs.read", "workspace.read"),
        ("fs.write", "workspace.write"),
        ("fs.edit", "workspace.edit"),
        ("workspace.read", "workspace.read"),
        ("workspace_read", "workspace.read"),
    ],
)
def test_normalize_tool_name(raw, expected):
    from agent_workbench.workspace_tools.protocol import normalize_tool_name

    assert normalize_tool_name(raw) == expected


def test_unknown_tool_is_rejected():
    from agent_workbench.workspace_tools.protocol import normalize_tool_name

    with pytest.raises(ValueError, match="未知工作区工具"):
        normalize_tool_name("browser.open")
