from pathlib import Path


ROOT = Path(__file__).parents[1]


def test_web_page_uses_simplified_chinese_auth_and_chat_copy():
    content = (ROOT / "static/index.html").read_text()
    behavior = (ROOT / "static/app.js").read_text()
    styles = (ROOT / "static/styles.css").read_text()
    assert 'lang="zh-CN"' in content
    for label in ("登录", "注册", "邮箱地址", "密码", "发送", "退出登录"):
        assert label in content
    assert "新建会话" in content
    assert "删除会话" in behavior
    assert "接口地址" not in content
    assert "指标地址" not in content
    assert "/conversations" in behavior
    assert ".messages" in styles
    assert "overflow-y: auto" in styles
    assert "min-height: 0" in styles
    assert "align-self: stretch" in styles
    assert ".runtime-rail" in styles
    assert content.count("class=\"metric-help\"") == 5
    assert "metric-tooltip" in content
    assert "position: fixed" in styles
    assert "positionMetricTooltip" in behavior
    assert "followStream" in behavior
    assert "scrollMessagesToBottom" in behavior
    for old_copy in ("Ask the agent", "Start a conversation", "Ready for your question", "The request could not be completed"):
        assert old_copy not in content
