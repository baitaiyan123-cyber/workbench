from __future__ import annotations

import asyncio
import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from io import BytesIO
from uuid import uuid4

from langchain_core.tools import StructuredTool
from minio import Minio
from minio.error import S3Error


MAX_READ_CHARS = 12_000
_RUN_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
_RESULT_ID_PATTERN = re.compile(r"^([A-Za-z0-9_-]{1,128}):([a-f0-9]{32})$")


@dataclass(frozen=True)
class McpResultReference:
    result_id: str
    run_id: str
    tool_name: str
    total_chars: int


class McpStorageError(RuntimeError):
    pass


class McpResultStore:
    def __init__(
        self,
        *,
        endpoint: str,
        access_key: str,
        secret_key: str,
        bucket: str,
        secure: bool = True,
        max_read_chars: int = MAX_READ_CHARS,
    ) -> None:
        self._bucket = bucket
        self.max_read_chars = max(1, min(max_read_chars, MAX_READ_CHARS))
        self._client = Minio(endpoint, access_key=access_key, secret_key=secret_key, secure=secure)

    def ensure_bucket(self) -> None:
        try:
            if not self._client.bucket_exists(self._bucket):
                self._client.make_bucket(self._bucket)
        except Exception as exc:
            raise RuntimeError("MinIO 不可用，请先执行 docker compose up -d 启动 MinIO 后重试") from exc

    def drop_bucket(self) -> None:
        for obj in self._client.list_objects(self._bucket, recursive=True):
            self._client.remove_object(self._bucket, obj.object_name)
        self._client.remove_bucket(self._bucket)

    async def save(self, run_id: str, tool_name: str, content: str) -> McpResultReference:
        if not _RUN_ID_PATTERN.fullmatch(run_id):
            raise ValueError("MCP 运行 ID 无效")
        result_id = f"{run_id}:{uuid4().hex}"
        key = f"{run_id}/{result_id.rsplit(':', 1)[1]}.json"
        payload = {
            "result_id": result_id,
            "run_id": run_id,
            "tool_name": tool_name,
            "created_at": datetime.now(UTC).isoformat(),
            "content": content,
        }
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")

        def put() -> None:
            self._client.put_object(self._bucket, key, BytesIO(data), len(data))

        try:
            await asyncio.to_thread(put)
        except Exception as exc:
            raise McpStorageError(f"MCP 结果保存失败: {exc}") from exc
        return McpResultReference(result_id, run_id, tool_name, len(content))

    async def read(
        self,
        result_id: str,
        *,
        start: int = 0,
        limit: int = MAX_READ_CHARS,
        query: str | None = None,
    ) -> dict[str, object]:
        match = _RESULT_ID_PATTERN.fullmatch(result_id)
        if not match:
            raise KeyError("MCP 结果不存在")
        run_id, token = match.groups()
        key = f"{run_id}/{token}.json"
        safe_start = max(0, int(start))
        safe_limit = max(1, min(int(limit), self.max_read_chars))

        def fetch() -> bytes:
            try:
                response = self._client.get_object(self._bucket, key)
            except S3Error as exc:
                if exc.code in ("NoSuchKey", "NoSuchObject"):
                    raise KeyError("MCP 结果不存在") from exc
                raise McpStorageError(f"MCP 结果读取失败: {exc}") from exc
            except Exception as exc:
                raise McpStorageError(f"MCP 结果读取失败: {exc}") from exc
            try:
                return response.read()
            except Exception as exc:
                raise McpStorageError(f"MCP 结果读取失败: {exc}") from exc
            finally:
                response.close()
                response.release_conn()

        data = await asyncio.to_thread(fetch)
        try:
            payload = json.loads(data.decode("utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise KeyError("MCP 结果不存在") from exc
        content = payload.get("content")
        if not isinstance(content, str):
            raise KeyError("MCP 结果不存在")
        if query:
            matches = [line for line in content.splitlines() if query.casefold() in line.casefold()]
            selected = "\n".join(matches)
            selected = selected[:safe_limit]
            return {
                "result_id": result_id,
                "tool_name": payload.get("tool_name", ""),
                "start": 0,
                "end": len(selected),
                "total_chars": len(content),
                "match_count": len(matches),
                "truncated": len(selected) < len("\n".join(matches)),
                "content": selected,
            }
        selected = content[safe_start:safe_start + safe_limit]
        return {
            "result_id": result_id,
            "tool_name": payload.get("tool_name", ""),
            "start": safe_start,
            "end": safe_start + len(selected),
            "total_chars": len(content),
            "truncated": safe_start + len(selected) < len(content),
            "content": selected,
        }


def create_mcp_result_read_tool(store: McpResultStore) -> StructuredTool:
    async def read_mcp_result(
        result_id: str,
        start: int = 0,
        limit: int = MAX_READ_CHARS,
        query: str | None = None,
    ) -> dict[str, object]:
        """Read a saved MCP result by range or case-insensitive line query."""
        return await store.read(result_id, start=start, limit=limit, query=query)

    return StructuredTool.from_function(
        coroutine=read_mcp_result,
        name="mcp_result_read",
        description=(
            "读取之前 MCP 工具返回的完整结果。结果摘要中会提供 result_id。"
            "优先使用 query 查找关键词，或用 start/limit 分段读取；单次最多读取 12000 个字符。"
        ),
    )
