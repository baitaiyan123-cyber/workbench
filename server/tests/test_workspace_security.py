import pytest


@pytest.mark.parametrize("path", ["/etc/passwd", "../secret.txt", "a/../../secret.txt"])
def test_server_rejects_non_workspace_relative_path(path):
    from agent_workbench.workspace_tools.security import validate_relative_path

    with pytest.raises(ValueError, match="非法工作区路径"):
        validate_relative_path(path)


def test_server_allows_workspace_root_for_listing():
    from agent_workbench.workspace_tools.security import validate_relative_path

    assert validate_relative_path(".") == "."

