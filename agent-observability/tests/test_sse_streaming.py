import json

from agent_observability.app import sse_event


def test_sse_event_serializes_json_without_losing_chinese_text():
    payload = sse_event("delta", {"content": "你好，世界"})

    assert payload.startswith("event: delta\ndata: ")
    assert json.loads(payload.split("data: ", 1)[1].strip()) == {"content": "你好，世界"}
    assert payload.endswith("\n\n")
