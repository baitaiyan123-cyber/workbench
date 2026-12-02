import pytest
from pydantic import ValidationError

from agent_observability.agent import (
    AgentDecision,
    build_graph,
    get_weather,
)
from tests.fakes import FakeAsyncClient, FakeChatModel


def test_weather_decision_requires_city():
    with pytest.raises(ValidationError):
        AgentDecision(action="weather")


def test_direct_decision_requires_answer():
    with pytest.raises(ValidationError):
        AgentDecision(action="direct")


@pytest.mark.asyncio
async def test_graph_returns_direct_answer():
    graph = await build_graph(
        llm=FakeChatModel(AgentDecision(action="direct", answer="Hello")),
        weather_client=FakeAsyncClient(),
    )

    result = await graph.ainvoke({"input": "Say hello"})

    assert result["final_answer"] == "Hello"


@pytest.mark.asyncio
async def test_graph_routes_weather_decision_to_tool():
    client = FakeAsyncClient()
    graph = await build_graph(
        llm=FakeChatModel(AgentDecision(action="weather", city="Paris")),
        weather_client=client,
    )

    result = await graph.ainvoke({"input": "Weather in Paris"})

    assert "20°C" in result["final_answer"]
    assert "windspeed 5 km/h" in result["final_answer"]
    assert client.requests == []


@pytest.mark.asyncio
async def test_unknown_city_does_not_query_paris():
    client = FakeAsyncClient()
    result = await get_weather("Tokyo", client)

    assert result == "I don't have weather data for Tokyo."
    assert client.requests == []


@pytest.mark.asyncio
async def test_weather_returns_fixed_result_without_calling_provider():
    client = FakeAsyncClient(error=TimeoutError("remote call should not happen"))

    result = await get_weather("Paris", client)

    assert result == "The weather in Paris is 20°C, windspeed 5 km/h."
    assert client.requests == []
