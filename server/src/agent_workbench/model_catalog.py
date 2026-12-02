import json
import logging
from pathlib import Path

logger = logging.getLogger(__name__)

CATALOG_PATH = Path(__file__).resolve().parents[2] / "config" / "model-catalog.json"


def load_model_catalog(path: Path | None = None) -> list[dict[str, object]]:
    catalog_path = path or CATALOG_PATH
    try:
        payload = json.loads(catalog_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        logger.warning("Unable to load model catalog from %s", catalog_path)
        return []
    providers = payload.get("providers") if isinstance(payload, dict) else None
    if not isinstance(providers, list):
        return []
    result: list[dict[str, object]] = []
    for item in providers:
        if not isinstance(item, dict):
            continue
        provider_id = item.get("id")
        label = item.get("label")
        if not isinstance(provider_id, str) or not provider_id.strip():
            continue
        if not isinstance(label, str) or not label.strip():
            continue
        base_url = item.get("baseUrl")
        result.append(
            {
                "id": provider_id.strip(),
                "label": label.strip(),
                "baseUrl": base_url if isinstance(base_url, str) else "",
            }
        )
    return result
