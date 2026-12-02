from agent_observability.memory import embedding_endpoint, vector_literal


def test_vector_literal_is_postgres_compatible():
    assert vector_literal([0.1, -0.25, 1]) == "[0.1,-0.25,1]"


def test_embedding_url_is_used_as_configured_without_suffix():
    assert embedding_endpoint("https://example.com/v1/embeddings") == "https://example.com/v1/embeddings"
