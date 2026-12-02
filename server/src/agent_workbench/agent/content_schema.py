import math
from typing import Annotated, Any, Literal, Mapping, Sequence, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class _PartBase(BaseModel):
    model_config = ConfigDict(extra="forbid")


class MarkdownPart(_PartBase):
    type: Literal["markdown"]
    content: str = Field(max_length=100_000)


class CodePart(_PartBase):
    type: Literal["code"]
    language: str = Field(default="", max_length=32)
    content: str = Field(max_length=100_000)


class TablePart(_PartBase):
    type: Literal["table"]
    columns: list[str] = Field(max_length=30)
    rows: list[list[str | int | float | None]] = Field(max_length=500)

    @field_validator("columns")
    @classmethod
    def _column_text_bounded(cls, value: list[str]) -> list[str]:
        for column in value:
            if len(column) > 5_000:
                raise ValueError("column label too long")
        return value

    @model_validator(mode="after")
    def _rows_fit_columns(self) -> "TablePart":
        width = len(self.columns)
        for row in self.rows:
            if len(row) > width:
                raise ValueError("table row exceeds column count")
            for cell in row:
                if isinstance(cell, str) and len(cell) > 5_000:
                    raise ValueError("table cell too long")
        return self


class ChartSeries(_PartBase):
    name: str = Field(max_length=200)
    values: list[float] = Field(max_length=500)


class ChartPart(_PartBase):
    type: Literal["chart"]
    chartType: Literal["line", "bar", "pie"]
    title: str | None = Field(default=None, max_length=500)
    categories: list[str] = Field(max_length=500)
    series: list[ChartSeries] = Field(max_length=20)

    @field_validator("categories")
    @classmethod
    def _category_text_bounded(cls, value: list[str]) -> list[str]:
        for category in value:
            if len(category) > 500:
                raise ValueError("chart category too long")
        return value

    @model_validator(mode="after")
    def _series_match_categories(self) -> "ChartPart":
        expected = len(self.categories)
        for series in self.series:
            if len(series.values) != expected:
                raise ValueError("chart series length must equal categories length")
            for value in series.values:
                if not math.isfinite(value):
                    raise ValueError("chart values must be finite numbers")
        return self


class ImagePart(_PartBase):
    type: Literal["image"]
    url: str = Field(max_length=2_048)
    alt: str | None = Field(default=None, max_length=500)
    width: int | None = None
    height: int | None = None

    @field_validator("url")
    @classmethod
    def _url_scheme_allowed(cls, value: str) -> str:
        scheme = value.split(":", 1)[0].lower() if ":" in value else ""
        if scheme not in {"http", "https"}:
            raise ValueError("image url scheme must be http or https")
        return value


class FilePart(_PartBase):
    type: Literal["file"]
    artifactId: str = Field(max_length=1_024)
    name: str = Field(max_length=500)
    mimeType: str | None = Field(default=None, max_length=200)
    size: int | None = Field(default=None, ge=0)


class CitationPart(_PartBase):
    type: Literal["citation"]
    citationId: str = Field(max_length=200)
    title: str = Field(max_length=500)
    url: str = Field(max_length=2_048)
    snippet: str | None = Field(default=None, max_length=2_000)

    @field_validator("url")
    @classmethod
    def _url_scheme_allowed(cls, value: str) -> str:
        scheme = value.split(":", 1)[0].lower() if ":" in value else ""
        if scheme not in {"http", "https"}:
            raise ValueError("citation url scheme must be http or https")
        return value


MessagePart = Annotated[
    Union[
        MarkdownPart,
        CodePart,
        TablePart,
        ChartPart,
        ImagePart,
        FilePart,
        CitationPart,
    ],
    Field(discriminator="type"),
]


class MessageEnvelope(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: Literal[1]
    parts: list[MessagePart] = Field(min_length=1, max_length=100)


def parts_to_plain_text(parts: Sequence[Mapping[str, Any] | Any]) -> str:
    pieces: list[str] = []
    for part in parts:
        if isinstance(part, Mapping):
            part_type = part.get("type")
            if part_type in {"markdown", "code"}:
                text = part.get("content")
            elif part_type == "file":
                text = part.get("name")
            elif part_type == "citation":
                text = part.get("title")
            else:
                text = None
        else:
            part_type = getattr(part, "type", None)
            if part_type in {"markdown", "code"}:
                text = getattr(part, "content", None)
            elif part_type == "file":
                text = getattr(part, "name", None)
            elif part_type == "citation":
                text = getattr(part, "title", None)
            else:
                text = None
        if isinstance(text, str) and text:
            pieces.append(text)
    return "\n".join(pieces)


def validate_envelope_references(
    envelope: MessageEnvelope,
    citation_ids: set[str],
    artifact_ids: set[str],
) -> list[str]:
    errors: list[str] = []
    for part in envelope.parts:
        if part.type == "citation" and part.citationId not in citation_ids:
            errors.append(f"unknown citationId: {part.citationId}")
        elif part.type == "file" and part.artifactId not in artifact_ids:
            errors.append(f"unknown artifactId: {part.artifactId}")
    return errors


def text_envelope(text: str) -> MessageEnvelope:
    return MessageEnvelope(version=1, parts=[MarkdownPart(type="markdown", content=text)])
