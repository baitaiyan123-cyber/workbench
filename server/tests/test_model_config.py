import pytest
from pydantic import ValidationError


def test_model_config_normalizes_fields():
    from agent_workbench.schemas import ModelConfigRequest

    payload = ModelConfigRequest(
        base_url="  https://api.example.com/v1/  ",
        api_key="  sk-custom  ",
        model_name="  demo-model  ",
    )

    assert payload.base_url == "https://api.example.com/v1"
    assert payload.api_key == "sk-custom"
    assert payload.model_name == "demo-model"
    assert payload.context_window_tokens == 128_000


def test_model_config_rejects_non_http_base_url():
    from agent_workbench.schemas import ModelConfigRequest

    with pytest.raises(ValidationError):
        ModelConfigRequest(
            base_url="ftp://example.com",
            api_key="sk-custom",
            model_name="demo-model",
        )


def test_model_config_rejects_blank_api_key():
    from agent_workbench.schemas import ModelConfigRequest

    with pytest.raises(ValidationError):
        ModelConfigRequest(
            base_url="https://api.example.com/v1",
            api_key="   ",
            model_name="demo-model",
        )


def test_model_config_rejects_non_positive_context_window():
    from agent_workbench.schemas import ModelConfigRequest

    with pytest.raises(ValidationError):
        ModelConfigRequest(
            base_url="https://api.example.com/v1",
            api_key="sk-custom",
            model_name="demo-model",
            context_window_tokens=0,
        )


def test_run_payload_accepts_optional_model_override():
    from agent_workbench.schemas import RunCreateRequest

    without_model = RunCreateRequest(content="你好")
    with_model = RunCreateRequest(
        content="你好",
        model={
            "base_url": "https://api.example.com/v1",
            "api_key": "sk-custom",
            "model_name": "demo-model",
            "context_window_tokens": 32_000,
        },
    )

    assert without_model.model is None
    assert with_model.model is not None
    assert with_model.model.model_name == "demo-model"


def test_build_summary_model_uses_custom_config():
    from agent_workbench.agent.model import ModelConfig, build_summary_model

    model = build_summary_model(
        ModelConfig(
            base_url="https://api.example.com/v1",
            api_key="sk-custom",
            model_name="custom-model",
            context_window_tokens=32_000,
        ),
    )

    assert model.model_name == "custom-model"
    assert model.openai_api_base == "https://api.example.com/v1"


def test_build_summary_model_requires_model_config():
    import pytest

    from agent_workbench.agent.model import build_summary_model

    with pytest.raises(RuntimeError, match="尚未配置模型"):
        build_summary_model(None)
