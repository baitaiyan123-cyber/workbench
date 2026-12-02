def test_package_exposes_version():
    from agent_workbench import __version__

    assert __version__ == "0.1.0"


def test_legacy_package_imports_new_package():
    from file_agent import __version__
    from file_agent.filesystem.protocol import normalize_tool_name

    assert __version__ == "0.1.0"
    assert normalize_tool_name("fs.read") == "workspace.read"

