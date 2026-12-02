import pytest

from agent_workbench.agent.mcp_results import McpResultStore


@pytest.mark.asyncio
async def test_mcp_result_store_preserves_full_content_and_reads_ranges(minio_store: McpResultStore):
    store = minio_store
    content = "header\n" + "x" * 20_000 + "\nfooter"

    reference = await store.save("run-1", "lanhu_get_designs", content)
    result = await store.read(reference.result_id, start=7, limit=20)
    first_chunk = await store.read(reference.result_id, start=0, limit=12_000)
    second_chunk = await store.read(reference.result_id, start=12_000, limit=12_000)

    assert reference.total_chars == len(content)
    assert result["result_id"] == reference.result_id
    assert result["total_chars"] == len(content)
    assert result["start"] == 7
    assert result["content"] == content[7:27]
    assert result["truncated"] is True
    assert first_chunk["truncated"] is True
    assert first_chunk["content"] + second_chunk["content"] == content


@pytest.mark.asyncio
async def test_mcp_result_store_reads_keyword_matches(minio_store: McpResultStore):
    store = minio_store
    reference = await store.save("run-2", "lanhu_get_ai_analyze_design_result", "one\ncolor: red\ntwo\ncolor: blue")

    result = await store.read(reference.result_id, query="color: blue")

    assert result["content"] == "color: blue"
    assert result["match_count"] == 1
    assert result["truncated"] is False


@pytest.mark.asyncio
async def test_mcp_result_store_rejects_unknown_result(minio_store: McpResultStore):
    store = minio_store

    with pytest.raises(KeyError, match="MCP 结果不存在"):
        await store.read("missing-result")


@pytest.mark.asyncio
async def test_missing_object_with_valid_result_id_raises_key_error(minio_store: McpResultStore):
    store = minio_store
    result_id = "run-missing:" + "a" * 32

    with pytest.raises(KeyError, match="MCP 结果不存在"):
        await store.read(result_id)


@pytest.mark.asyncio
async def test_corrupt_object_payload_raises_key_error(minio_store: McpResultStore):
    from io import BytesIO

    store = minio_store
    token = "b" * 32
    store._client.put_object(store._bucket, f"run-corrupt/{token}.json", BytesIO(b"not-json"), 8)

    with pytest.raises(KeyError, match="MCP 结果不存在"):
        await store.read(f"run-corrupt:{token}")


@pytest.mark.asyncio
async def test_body_read_failure_is_wrapped_as_storage_error(minio_store: McpResultStore):
    from agent_workbench.agent.mcp_results import McpStorageError

    store = minio_store

    class BrokenResponse:
        def read(self) -> bytes:
            raise OSError("connection refused mid-stream")

        def close(self) -> None:
            pass

        def release_conn(self) -> None:
            pass

    original_get = store._client.get_object
    store._client.get_object = lambda *args, **kwargs: BrokenResponse()
    try:
        with pytest.raises(McpStorageError, match="MCP 结果读取失败"):
            await store.read("run-1:" + "c" * 32)
    finally:
        store._client.get_object = original_get
