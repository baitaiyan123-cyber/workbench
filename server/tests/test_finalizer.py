from agent_workbench.agent.finalizer import build_final_envelope


def test_plain_text_becomes_single_markdown_part_verbatim():
    text = "第一段回答。\n\n**加粗** 与 `code`。"
    envelope = build_final_envelope(text)
    assert envelope.version == 1
    assert len(envelope.parts) == 1
    part = envelope.parts[0]
    assert part.type == "markdown"
    assert part.content == text


def test_fenced_code_splits_into_markdown_and_code_parts():
    content = "前言\n```python\nprint(1)\n```\n后记"
    envelope = build_final_envelope(content)
    kinds = [part.type for part in envelope.parts]
    assert kinds == ["markdown", "code", "markdown"]
    assert envelope.parts[0].content == "前言"
    assert envelope.parts[1].language == "python"
    assert envelope.parts[1].content == "print(1)"
    assert envelope.parts[2].content == "后记"


def test_unclosed_fence_treats_rest_as_code():
    content = "说明\n```js\nlet a = 1;\n未闭合"
    envelope = build_final_envelope(content)
    assert [part.type for part in envelope.parts] == ["markdown", "code"]
    assert envelope.parts[1].language == "js"
    assert envelope.parts[1].content == "let a = 1;\n未闭合"


def test_empty_content_falls_back_to_text_envelope():
    envelope = build_final_envelope("")
    assert len(envelope.parts) == 1
    assert envelope.parts[0].type == "markdown"
    assert envelope.parts[0].content == ""


def test_appends_citation_and_file_cards_after_content():
    content = "结论见附件。"
    citations = [
        {"citationId": "cite_1", "title": "来源A", "url": "https://a.example/x", "snippet": "摘"}
    ]
    artifacts = [{"artifactId": "out/report.md", "name": "report.md", "size": 12}]
    envelope = build_final_envelope(content, citations, artifacts)
    dumped = [part.model_dump(mode="json") for part in envelope.parts]
    assert dumped[0] == {"type": "markdown", "content": content}
    assert dumped[1] == {
        "type": "citation",
        "citationId": "cite_1",
        "title": "来源A",
        "url": "https://a.example/x",
        "snippet": "摘",
    }
    assert dumped[2] == {
        "type": "file",
        "artifactId": "out/report.md",
        "name": "report.md",
        "size": 12,
        "mimeType": None,
    }


def test_empty_cards_lists_append_nothing():
    envelope = build_final_envelope("只有正文", [], [])
    assert len(envelope.parts) == 1


def test_content_is_not_rewritten_by_cards():
    """卡片追加不得触碰正文：分段结果与单独分段完全一致。"""
    content = "标题\n```\ncode\n```"
    without = build_final_envelope(content)
    with_cards = build_final_envelope(
        content,
        [{"citationId": "cite_1", "title": "t", "url": "https://e.example"}],
        [{"artifactId": "f.txt", "name": "f.txt"}],
    )
    assert [p.model_dump(mode="json") for p in with_cards.parts[: len(without.parts)]] == [
        p.model_dump(mode="json") for p in without.parts
    ]


def test_fence_open_allows_leading_space():
    content = "说明\n``` python\nprint(1)\n```\n后记"
    envelope = build_final_envelope(content)
    assert [p.type for p in envelope.parts] == ["markdown", "code", "markdown"]
    assert envelope.parts[1].language == "python"
    assert envelope.parts[1].content == "print(1)"
    assert envelope.parts[2].content == "后记"


def test_fence_open_multi_word_info_uses_first_token_as_language():
    content = "```js title=demo\nlet a = 1;\n```"
    envelope = build_final_envelope(content)
    assert [p.type for p in envelope.parts] == ["code"]
    assert envelope.parts[0].language == "js"
    assert envelope.parts[0].content == "let a = 1;"


CHART_OK = '```chart\n{"chartType": "line", "title": "月活", "categories": ["一月", "二月"], "series": [{"name": "MAU", "values": [100, 130]}]}\n```'
TABLE_OK = '```table\n{"columns": ["城市", "人口"], "rows": [["北京", 2189], ["上海", 2487]]}\n```'
IMAGE_OK = '```image\n{"url": "https://example.com/a.png", "alt": "架构图"}\n```'
JSON_BAD = '```chart\n{not json\n```'
SERIES_MISMATCH = '```chart\n{"chartType": "bar", "categories": ["a", "b"], "series": [{"name": "s", "values": [1]}]}\n```'
MARKER_UNCLOSED = '```chart\n{"chartType": "pie", "categories": ["a"], "series": [{"name": "s", "values": [1]}]}'


def test_chart_marker_becomes_chart_part():
    envelope = build_final_envelope("结论\n" + CHART_OK)
    assert [p.type for p in envelope.parts] == ["markdown", "chart"]
    chart = envelope.parts[1]
    assert chart.chartType == "line"
    assert chart.title == "月活"
    assert chart.categories == ["一月", "二月"]
    assert chart.series[0].values == [100, 130]


def test_table_marker_becomes_table_part():
    envelope = build_final_envelope(TABLE_OK)
    assert [p.type for p in envelope.parts] == ["table"]
    assert envelope.parts[0].columns == ["城市", "人口"]
    assert envelope.parts[0].rows == [["北京", 2189], ["上海", 2487]]


def test_image_marker_becomes_image_part():
    envelope = build_final_envelope("见图\n" + IMAGE_OK + "\n完毕")
    assert [p.type for p in envelope.parts] == ["markdown", "image", "markdown"]
    assert envelope.parts[1].url == "https://example.com/a.png"
    assert envelope.parts[1].alt == "架构图"


def test_invalid_marker_json_degrades_to_code_part():
    envelope = build_final_envelope(JSON_BAD)
    assert [p.type for p in envelope.parts] == ["code"]
    assert envelope.parts[0].language == "chart"
    assert envelope.parts[0].content == "{not json"


def test_series_length_mismatch_degrades_to_code_part():
    envelope = build_final_envelope(SERIES_MISMATCH)
    assert [p.type for p in envelope.parts] == ["code"]
    assert envelope.parts[0].language == "chart"


def test_unclosed_marker_degrades_to_code_part():
    envelope = build_final_envelope(MARKER_UNCLOSED)
    assert [p.type for p in envelope.parts] == ["code"]
    assert envelope.parts[0].language == "chart"
    assert envelope.parts[0].content.startswith('{"chartType"')


def test_marker_does_not_break_normal_fences_or_prose():
    content = "前言\n```python\nprint(1)\n```\n中段\n" + TABLE_OK + "\n后记"
    envelope = build_final_envelope(content)
    assert [p.type for p in envelope.parts] == ["markdown", "code", "markdown", "table", "markdown"]
    assert envelope.parts[1].language == "python"
    assert envelope.parts[3].columns == ["城市", "人口"]


def test_non_reserved_fence_lookalikes_stay_code():
    # 首 token 不精确等于保留字：tables / tab 都是普通代码围栏
    content = "```tables\nnot reserved\n```"
    envelope = build_final_envelope(content)
    assert [p.type for p in envelope.parts] == ["code"]
    assert envelope.parts[0].language == "tables"


def test_marker_with_cards_appends_cards_after_body():
    envelope = build_final_envelope(
        TABLE_OK,
        [{"citationId": "cite_1", "title": "t", "url": "https://e.example"}],
        [{"artifactId": "f.md", "name": "f.md"}],
    )
    assert [p.type for p in envelope.parts] == ["table", "citation", "file"]
