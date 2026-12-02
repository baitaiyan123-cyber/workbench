import pytest


@pytest.fixture
def weather_payload():
    return {"current_weather": {"temperature": 15, "windspeed": 10}}
