from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def test_collector_exports_traces_to_tempo():
    config = (ROOT / "otel-collector-config.yaml").read_text()

    assert "endpoint: http://tempo:4318" in config
    assert "otlphttp/tempo" in config
    assert "receivers: [otlp]" in config


def test_tempo_uses_persistent_local_storage():
    config = (ROOT / "tempo.yaml").read_text()

    assert "backend: local" in config
    assert "/var/tempo/traces" in config
    assert "/var/tempo/wal" in config


def test_grafana_provisions_tempo_datasource():
    config = (ROOT / "grafana/provisioning/datasources/tempo.yml").read_text()

    assert "type: tempo" in config
    assert "url: http://tempo:3200" in config
