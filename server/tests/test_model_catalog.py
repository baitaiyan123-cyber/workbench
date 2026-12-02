import json
from pathlib import Path

from agent_workbench.model_catalog import CATALOG_PATH, load_model_catalog


def write_catalog(path: Path, payload: object) -> Path:
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return path


def test_load_model_catalog_keeps_only_provider_presets(tmp_path):
    catalog = write_catalog(
        tmp_path / "catalog.json",
        {
            "providers": [
                {
                    "id": "openai",
                    "label": "OpenAI",
                    "baseUrl": "https://api.openai.com/v1",
                    "models": ["gpt-6.2-astra"],
                },
                {"id": "custom", "label": "自定义", "baseUrl": ""},
            ]
        },
    )

    providers = load_model_catalog(catalog)

    assert [provider["id"] for provider in providers] == ["openai", "custom"]
    assert providers[0] == {
        "id": "openai",
        "label": "OpenAI",
        "baseUrl": "https://api.openai.com/v1",
    }
    assert "models" not in providers[0]
    assert providers[1]["baseUrl"] == ""


def test_load_model_catalog_returns_empty_when_file_missing(tmp_path):
    assert load_model_catalog(tmp_path / "missing.json") == []


def test_load_model_catalog_returns_empty_for_invalid_json(tmp_path):
    path = tmp_path / "catalog.json"
    path.write_text("{not json", encoding="utf-8")

    assert load_model_catalog(path) == []


def test_load_model_catalog_filters_invalid_entries(tmp_path):
    catalog = write_catalog(
        tmp_path / "catalog.json",
        {
            "providers": [
                {"id": "", "label": "无 id", "models": ["x"]},
                {"id": "deepseek", "label": "DeepSeek", "models": ["deepseek-flash"]},
                "bad",
            ]
        },
    )

    providers = load_model_catalog(catalog)

    assert [provider["id"] for provider in providers] == ["deepseek"]
    assert "models" not in providers[0]


def test_default_catalog_only_maintains_provider_presets():
    providers = {provider["id"]: provider for provider in load_model_catalog()}

    assert CATALOG_PATH.exists()
    assert set(providers) == {"openai", "deepseek", "zhipu", "xiaomi", "custom"}
    assert providers["xiaomi"] == {
        "id": "xiaomi",
        "label": "小米 MiMo",
        "baseUrl": "https://api.xiaomimimo.com/v1",
    }
    raw = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    assert all("models" not in provider for provider in raw["providers"])
    assert all(set(provider) == {"id", "label", "baseUrl"} for provider in raw["providers"])


def test_catalog_route_is_exposed():
    from agent_workbench.api.model_catalog import router

    assert any(getattr(route, "path", "") == "/api/models/catalog" for route in router.routes)
