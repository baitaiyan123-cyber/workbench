import math

import pytest
from pydantic import ValidationError

from agent_workbench.agent.content_schema import (
    MessageEnvelope,
    parts_to_plain_text,
    text_envelope,
    validate_envelope_references,
)


def test_envelope_parses_all_part_types():
    envelope = MessageEnvelope.model_validate(
        {
            "version": 1,
            "parts": [
                {"type": "markdown", "content": "# 标题"},
                {"type": "code", "language": "python", "content": "print(1)"},
                {
                    "type": "table",
                    "columns": ["a", "b"],
                    "rows": [["1", 2], [None, "x"]],
                },
                {
                    "type": "chart",
                    "chartType": "bar",
                    "title": "销量",
                    "categories": ["Q1", "Q2"],
                    "series": [{"name": "2026", "values": [1, 2]}],
                },
                {"type": "image", "url": "https://example.com/a.png", "alt": "图"},
                {"type": "file", "artifactId": "docs/out.md", "name": "out.md"},
                {
                    "type": "citation",
                    "citationId": "cite_1",
                    "title": "LangChain MCP",
                    "url": "https://docs.langchain.com",
                },
            ],
        }
    )
    assert envelope.version == 1
    assert len(envelope.parts) == 7
    assert envelope.parts[0].type == "markdown"


def test_envelope_rejects_unknown_part_type():
    with pytest.raises(ValidationError):
        MessageEnvelope.model_validate(
            {"version": 1, "parts": [{"type": "iframe", "src": "https://evil.example"}]}
        )


def test_chart_rejects_unequal_series_lengths_and_non_finite_values():
    with pytest.raises(ValidationError):
        MessageEnvelope.model_validate(
            {
                "version": 1,
                "parts": [
                    {
                        "type": "chart",
                        "chartType": "line",
                        "categories": ["a", "b", "c"],
                        "series": [{"name": "s", "values": [1, 2]}],
                    }
                ],
            }
        )
    with pytest.raises(ValidationError):
        MessageEnvelope.model_validate(
            {
                "version": 1,
                "parts": [
                    {
                        "type": "chart",
                        "chartType": "line",
                        "categories": ["a"],
                        "series": [{"name": "s", "values": [math.inf]}],
                    }
                ],
            }
        )
    with pytest.raises(ValidationError):
        MessageEnvelope.model_validate(
            {
                "version": 1,
                "parts": [
                    {
                        "type": "chart",
                        "chartType": "area",
                        "categories": ["a"],
                        "series": [{"name": "s", "values": [1]}],
                    }
                ],
            }
        )


def test_table_rejects_rows_exceeding_columns():
    with pytest.raises(ValidationError):
        MessageEnvelope.model_validate(
            {
                "version": 1,
                "parts": [
                    {
                        "type": "table",
                        "columns": ["a", "b"],
                        "rows": [["1", "2", "3"]],
                    }
                ],
            }
        )


def test_image_rejects_disallowed_scheme():
    with pytest.raises(ValidationError):
        MessageEnvelope.model_validate(
            {
                "version": 1,
                "parts": [{"type": "image", "url": "javascript:alert(1)"}],
            }
        )
    envelope = MessageEnvelope.model_validate(
        {
            "version": 1,
            "parts": [{"type": "image", "url": "https://example.com/a.png"}],
        }
    )
    assert envelope.parts[0].type == "image"


def test_validate_envelope_references_flags_fabricated_ids():
    envelope = MessageEnvelope.model_validate(
        {
            "version": 1,
            "parts": [
                {
                    "type": "citation",
                    "citationId": "cite_99",
                    "title": "伪造来源",
                    "url": "https://fake.example",
                },
                {"type": "file", "artifactId": "../etc/passwd", "name": "passwd"},
            ],
        }
    )
    errors = validate_envelope_references(
        envelope, citation_ids={"cite_1"}, artifact_ids={"docs/out.md"}
    )
    assert len(errors) == 2
    assert any("cite_99" in error for error in errors)
    assert any("../etc/passwd" in error for error in errors)

    valid = MessageEnvelope.model_validate(
        {
            "version": 1,
            "parts": [
                {
                    "type": "citation",
                    "citationId": "cite_1",
                    "title": "真实来源",
                    "url": "https://example.com",
                },
                {"type": "file", "artifactId": "docs/out.md", "name": "out.md"},
            ],
        }
    )
    assert validate_envelope_references(
        valid, citation_ids={"cite_1"}, artifact_ids={"docs/out.md"}
    ) == []


def test_parts_to_plain_text_from_db_dicts():
    parts = [
        {"type": "markdown", "content": "hi"},
        {"type": "code", "language": "py", "content": "x = 1"},
        {"type": "file", "artifactId": "a.md", "name": "a.md"},
        {"type": "citation", "citationId": "cite_1", "title": "来源标题", "url": "https://e.x"},
        {"type": "chart", "chartType": "pie", "categories": [], "series": []},
        {"type": "table", "columns": [], "rows": []},
    ]
    text = parts_to_plain_text(parts)
    assert text == "hi\nx = 1\na.md\n来源标题"


def test_text_envelope():
    envelope = text_envelope("boom")
    assert envelope.version == 1
    assert len(envelope.parts) == 1
    assert envelope.parts[0].type == "markdown"
    assert envelope.parts[0].content == "boom"
