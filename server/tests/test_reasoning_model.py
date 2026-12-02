from langchain_core.messages import AIMessageChunk


def make_model():
    from agent_workbench.agent.model import ReasoningChatOpenAI

    return ReasoningChatOpenAI(
        model="test-model",
        api_key="test-key",
        base_url="http://localhost:1/v1",
    )


def test_request_payload_sends_reasoning_content_back_to_model():
    model = make_model()
    messages = [
        {"role": "user", "content": "读取 README"},
        {
            "role": "assistant",
            "content": "",
            "reasoning_content": "需要先读取文件",
            "tool_calls": [
                {
                    "id": "call-1",
                    "type": "function",
                    "function": {"name": "workspace_read", "arguments": "{\"path\": \"README.md\"}"},
                }
            ],
        },
        {"role": "tool", "tool_call_id": "call-1", "content": "done"},
    ]

    payload = model._get_request_payload(messages)

    assistant = next(message for message in payload["messages"] if message["role"] == "assistant")
    assert assistant["reasoning_content"] == "需要先读取文件"


def test_request_payload_keeps_empty_reasoning_for_tool_call_messages():
    model = make_model()
    messages = [
        {"role": "user", "content": "读取 README"},
        {
            "role": "assistant",
            "content": "",
            "reasoning_content": "",
            "tool_calls": [
                {
                    "id": "call-1",
                    "type": "function",
                    "function": {"name": "workspace_read", "arguments": "{\"path\": \"README.md\"}"},
                }
            ],
        },
        {"role": "tool", "tool_call_id": "call-1", "content": "done"},
    ]

    payload = model._get_request_payload(messages)

    assistant = next(message for message in payload["messages"] if message["role"] == "assistant")
    assert assistant["reasoning_content"] == ""


def test_request_payload_does_not_add_reasoning_to_plain_assistant_messages():
    model = make_model()
    messages = [
        {"role": "user", "content": "你好"},
        {"role": "assistant", "content": "你好，有什么可以帮你？"},
        {"role": "user", "content": "继续"},
    ]

    payload = model._get_request_payload(messages)

    assistant = next(message for message in payload["messages"] if message["role"] == "assistant")
    assert "reasoning_content" not in assistant


def test_create_chat_result_reads_reasoning_content():
    model = make_model()

    result = model._create_chat_result(
        {
            "model": "test-model",
            "choices": [
                {
                    "message": {
                        "role": "assistant",
                        "content": "答案",
                        "reasoning_content": "我的推理过程",
                    },
                    "finish_reason": "stop",
                }
            ],
        }
    )

    message = result.generations[0].message
    assert message.content == "答案"
    assert message.additional_kwargs["reasoning_content"] == "我的推理过程"


def test_stream_chunk_reads_reasoning_content():
    model = make_model()

    chunk = model._convert_chunk_to_generation_chunk(
        {
            "choices": [
                {
                    "delta": {
                        "role": "assistant",
                        "content": "",
                        "reasoning_content": "想一想",
                    },
                    "finish_reason": None,
                }
            ]
        },
        AIMessageChunk,
        None,
    )

    assert chunk is not None
    assert chunk.message.additional_kwargs["reasoning_content"] == "想一想"
