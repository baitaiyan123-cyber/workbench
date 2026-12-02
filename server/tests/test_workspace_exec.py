import pytest

from agent_workbench.agent.model import WORKSPACE_TOOL_DEFINITIONS
from agent_workbench.agent.prompts import SYSTEM_PROMPT
from agent_workbench.workspace_tools.protocol import (
    EXEC_TOOLS,
    WORKSPACE_TOOLS,
    WRITE_TOOLS,
    normalize_tool_name,
)


def _workspace_exec_description() -> str:
    definition = next(
        item["function"]
        for item in WORKSPACE_TOOL_DEFINITIONS
        if item["function"]["name"] == "workspace_exec"
    )
    return definition["description"]


def test_execution_instructions_describe_sandbox_temp_directory_and_retry_rule():
    instructions = f"{SYSTEM_PROMPT}\n{_workspace_exec_description()}"

    assert "$TMPDIR" in instructions
    assert "/tmp" in instructions
    assert "失败" in instructions
    assert "重试" in instructions
    assert "工作区" in instructions


def test_workspace_exec_description_requires_workspace_or_tmpdir_for_temp_files():
    description = _workspace_exec_description()

    assert "$TMPDIR" in description
    assert "/tmp" in description
    assert "临时" in description
from agent_workbench.workspace_tools.security import (
    validate_command,
    validate_relative_path,
    validate_timeout,
)


def test_workspace_exec_is_registered_but_not_a_write_tool():
    assert normalize_tool_name("workspace_exec") == "workspace.exec"
    assert "workspace.exec" in WORKSPACE_TOOLS
    assert "workspace.exec" in EXEC_TOOLS
    assert "workspace.exec" not in WRITE_TOOLS


def test_validate_command_rejects_empty_and_oversized_commands():
    with pytest.raises(ValueError):
        validate_command("   ")
    with pytest.raises(ValueError):
        validate_command("x" * 8193)

    assert validate_command("npm test") == "npm test"


def test_validate_timeout_defaults_and_clamps():
    assert validate_timeout(None) == 30000
    assert validate_timeout(5) == 1000
    assert validate_timeout(999999) == 300000
    assert validate_timeout(5000) == 5000


@pytest.mark.parametrize(
    "cwd",
    ["/tmp", "../outside", "a/../../outside", r"C:\Windows", "bad\x00path"],
)
def test_command_cwd_rejects_paths_outside_the_workspace(cwd):
    with pytest.raises(ValueError):
        validate_relative_path(cwd)
