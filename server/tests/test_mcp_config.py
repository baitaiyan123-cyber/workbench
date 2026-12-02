from agent_workbench.config import Settings


def test_zhipu_web_search_mcp_settings_are_configurable():
    settings = Settings(zhipu_api_key="zhipu-test-key")

    assert settings.zhipu_api_key == "zhipu-test-key"
    assert settings.zhipu_web_search_mcp_url == "https://open.bigmodel.cn/api/mcp/web_search/sse"
