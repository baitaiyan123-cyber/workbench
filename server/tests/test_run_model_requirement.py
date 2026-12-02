import pytest
from fastapi import HTTPException

from agent_workbench.api.conversations import require_model_config
from agent_workbench.schemas import ModelConfigRequest, RunCreateRequest


def test_run_without_client_model_is_rejected():
    payload = RunCreateRequest(content="你好")

    with pytest.raises(HTTPException) as excinfo:
        require_model_config(payload)

    assert excinfo.value.status_code == 400
    assert excinfo.value.detail == "请先配置模型"


def test_run_model_config_comes_from_client_payload():
    payload = RunCreateRequest(
        content="你好",
        model=ModelConfigRequest(
            base_url="https://api.example.com/v1",
            api_key="secret",
            model_name="example-model",
            context_window_tokens=64000,
        ),
    )

    config = require_model_config(payload)

    assert config.base_url == "https://api.example.com/v1"
    assert config.api_key == "secret"
    assert config.model_name == "example-model"
    assert config.context_window_tokens == 64000
