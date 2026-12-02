import json
import logging
import re
from typing import Mapping, Sequence

from pydantic import ValidationError

from agent_workbench.agent.content_schema import (
    ChartPart,
    CitationPart,
    CodePart,
    FilePart,
    ImagePart,
    MarkdownPart,
    MessageEnvelope,
    TablePart,
    text_envelope,
)

logger = logging.getLogger(__name__)

_FENCE_OPEN = re.compile(r"^```([^`]*)$")
_RESERVED_MARKER_LANGS = frozenset({"table", "chart", "image"})


def _build_reserved_part(language: str, raw: str) -> TablePart | ImagePart | ChartPart | CodePart:
    try:
        payload = json.loads(raw)
        if not isinstance(payload, dict):
            raise ValueError("marker payload must be a JSON object")
        model = {"table": TablePart, "chart": ChartPart, "image": ImagePart}[language]
        return model.model_validate({**payload, "type": language})
    except (json.JSONDecodeError, ValidationError, TypeError, ValueError) as exc:
        logger.warning("reserved marker parse failed language=%s error=%s", language, exc)
        return CodePart(type="code", language=language, content=raw)


def build_final_envelope(
    content: str,
    citations: Sequence[Mapping[str, object]] = (),
    artifacts: Sequence[Mapping[str, object]] = (),
) -> MessageEnvelope:
    parts: list[MarkdownPart | CodePart | CitationPart | FilePart | TablePart | ImagePart | ChartPart] = []
    markdown_lines: list[str] = []
    code_lines: list[str] = []
    language = ""
    in_fence = False

    def flush_markdown() -> None:
        if markdown_lines and any(line.strip() for line in markdown_lines):
            parts.append(MarkdownPart(type="markdown", content="\n".join(markdown_lines)))
        markdown_lines.clear()

    def flush_code() -> None:
        parts.append(CodePart(type="code", language=language, content="\n".join(code_lines)))
        code_lines.clear()

    lines = content.split("\n")
    i = 0
    while i < len(lines):
        line = lines[i]
        if in_fence:
            if line.strip() == "```":
                flush_code()
                in_fence = False
            else:
                code_lines.append(line)
            i += 1
            continue
        match = _FENCE_OPEN.match(line)
        if match:
            flush_markdown()
            info = match.group(1).strip()
            language = info.split()[0] if info else ""
            if language in _RESERVED_MARKER_LANGS:
                block_lines: list[str] = []
                closed = False
                i += 1
                while i < len(lines):
                    if lines[i].strip() == "```":
                        closed = True
                        break
                    block_lines.append(lines[i])
                    i += 1
                raw = "\n".join(block_lines)
                if closed:
                    parts.append(_build_reserved_part(language, raw))
                else:
                    parts.append(CodePart(type="code", language=language, content=raw))
                i += 1
                continue
            in_fence = True
        else:
            markdown_lines.append(line)
        i += 1
    if in_fence:
        flush_code()
    else:
        flush_markdown()

    if not parts:
        return text_envelope(content)

    for citation in citations:
        citation_id = str(citation.get("citationId") or "")
        title = str(citation.get("title") or "")
        url = str(citation.get("url") or "")
        if not citation_id or not title or not url:
            continue
        snippet = citation.get("snippet")
        parts.append(
            CitationPart(
                type="citation",
                citationId=citation_id,
                title=title,
                url=url,
                snippet=str(snippet) if isinstance(snippet, str) and snippet else None,
            )
        )
    for artifact in artifacts:
        artifact_id = str(artifact.get("artifactId") or "")
        name = str(artifact.get("name") or "")
        if not artifact_id or not name:
            continue
        size = artifact.get("size")
        parts.append(
            FilePart(
                type="file",
                artifactId=artifact_id,
                name=name,
                size=size if isinstance(size, int) and size >= 0 else None,
            )
        )
    return MessageEnvelope(version=1, parts=parts)
