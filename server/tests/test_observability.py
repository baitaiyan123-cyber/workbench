def test_trace_attributes_do_not_include_absolute_root_or_secret():
    from agent_workbench.observability import safe_tool_attributes

    attributes = safe_tool_attributes(
        workspace_id="workspace_1",
        relative_path="src/main.py",
        operation="fs.read",
        absolute_root="/Users/test/project",
        api_key="secret",
    )

    assert attributes == {
        "workspace.id": "workspace_1",
        "workspace.relative_path": "src/main.py",
        "workspace.operation": "fs.read",
    }
