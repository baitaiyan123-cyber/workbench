import functools
import os
import time
from dataclasses import dataclass
from typing import Any, AsyncIterator, Literal, NotRequired, TypedDict

import httpx
from langchain_openai import ChatOpenAI
from langgraph.graph import END, StateGraph
from opentelemetry.trace import Status, StatusCode
from pydantic import BaseModel, model_validator

from agent_observability import trace
from agent_observability.config import Settings


MODEL_NAME = os.getenv("OPENAI_MODEL", "GPT-5.6-Luna")
SYSTEM_PROMPT = (
    "You are a helpful AI assistant. Decide whether the user needs weather data. "
    "For weather questions, return action=weather and the requested city. "
    "For all other questions, return action=direct and the complete answer."
)
CITY_COORDS = {
    "paris": (48.8566, 2.3522),
    "london": (51.5074, -0.1278),
    "new york": (40.7128, -74.0060),
}
FIXED_WEATHER = {"temperature": 20, "windspeed": 5}


class WeatherServiceError(RuntimeError):
    """Raised when the weather provider cannot return usable data."""


@dataclass(frozen=True)
class ModelContextInfo:
    model_name: str
    context_window_tokens: int
    source: str

    def as_dict(self) -> dict[str, Any]:
        return {
            "model": self.model_name,
            "context_window_tokens": self.context_window_tokens,
            "source": self.source,
        }


class AgentDecision(BaseModel):
    action: Literal["direct", "weather"]
    answer: str | None = None
    city: str | None = None

    @model_validator(mode="after")
    def validate_payload(self):
        if self.action == "direct" and not self.answer:
            raise ValueError("direct decisions require an answer")
        if self.action == "weather" and not self.city:
            raise ValueError("weather decisions require a city")
        return self


class AgentRoute(BaseModel):
    action: Literal["direct", "weather"]
    city: str | None = None


class AgentState(TypedDict):
    input: str
    memory_context: NotRequired[str]
    conversation_messages: NotRequired[list[dict[str, str]]]
    decision: AgentDecision
    final_answer: str
    input_tokens: NotRequired[int]
    output_tokens: NotRequired[int]


def create_llm(model_name: str | None = None) -> ChatOpenAI:
    return ChatOpenAI(
        model=model_name or MODEL_NAME,
        temperature=0,
        api_key=os.getenv("OPENAI_API_KEY"),
        base_url=os.getenv("OPENAI_BASE_URL"),
        stream_usage=True,
    )


def parse_model_context_window(payload: Any, model_name: str) -> int | None:
    records = payload.get("data", []) if isinstance(payload, dict) else []
    if isinstance(records, dict):
        records = list(records.values())
    if not isinstance(records, list):
        return None

    matching = [
        item for item in records
        if isinstance(item, dict)
        and item.get("id", item.get("model")) == model_name
    ]
    for item in matching:
        for field in (
            "context_length",
            "max_context_tokens",
            "input_token_limit",
            "context_window",
            "max_model_len",
        ):
            value = item.get(field)
            try:
                parsed_value = int(value)
            except (TypeError, ValueError):
                continue
            if parsed_value > 0:
                return parsed_value
    return None


async def resolve_model_context(settings: Settings) -> ModelContextInfo:
    endpoint = f"{settings.openai_base_url.rstrip('/')}/models"
    headers = {"Authorization": f"Bearer {settings.openai_api_key}"}
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            response = await client.get(endpoint, headers=headers)
            response.raise_for_status()
            context_window = parse_model_context_window(
                response.json(), settings.openai_model
            )
            if context_window:
                return ModelContextInfo(settings.openai_model, context_window, "models_api")
    except Exception:
        pass
    return ModelContextInfo(
        settings.openai_model,
        settings.model_context_window_tokens,
        "configuration",
    )


def _raw_value(raw: Any, key: str, default: Any = None) -> Any:
    if raw is None:
        return default
    if isinstance(raw, dict):
        return raw.get(key, default)
    return getattr(raw, key, default)


def extract_token_usage(raw: Any) -> tuple[int, int]:
    usage = _raw_value(raw, "usage_metadata", None)
    if not usage:
        response_metadata = _raw_value(raw, "response_metadata", {}) or {}
        usage = response_metadata.get("token_usage", {}) or {}

    tokens_in = usage.get("input_tokens", usage.get("prompt_tokens", 0)) or 0
    tokens_out = usage.get(
        "output_tokens",
        usage.get("completion_tokens", 0),
    ) or 0
    return int(tokens_in), int(tokens_out)


async def get_weather(city: str, client: httpx.AsyncClient) -> str:
    with trace.tracer.start_as_current_span("tool.get_weather") as span:
        normalized_city = city.strip().lower()
        if normalized_city not in CITY_COORDS:
            result = f"I don't have weather data for {city.title()}."
            span.set_attribute("tool.city", city)
            span.set_attribute("tool.result", result)
            return result

        result = (
            f"The weather in {city.title()} is "
            f"{FIXED_WEATHER['temperature']}°C, "
            f"windspeed {FIXED_WEATHER['windspeed']} km/h."
        )
        span.set_attribute("tool.city", city)
        span.set_attribute("tool.result", result)
        return result


async def llm_node(state: AgentState, structured_llm) -> AgentState:
    with trace.tracer.start_as_current_span("llm.prompt_execution") as span:
        started = time.perf_counter()
        try:
            system_content = SYSTEM_PROMPT
            if state.get("memory_context"):
                system_content += "\nRelevant user memory:\n" + state["memory_context"]
            prompt_messages = [{"role": "system", "content": system_content}]
            prompt_messages.extend(state.get("conversation_messages", []))
            prompt_messages.append({"role": "user", "content": state["input"]})
            result = await structured_llm.ainvoke(prompt_messages)
            decision = result["parsed"]
            raw = result.get("raw")
            tokens_in, tokens_out = extract_token_usage(raw)
            trace.tokens_in_counter.add(tokens_in, {"model": MODEL_NAME})
            trace.tokens_out_counter.add(tokens_out, {"model": MODEL_NAME})
            trace.llm_latency.record(
                time.perf_counter() - started,
                {"model": MODEL_NAME},
            )

            span.set_attribute("llm.model", MODEL_NAME)
            span.set_attribute("llm.prompt", state["input"])
            span.set_attribute("llm.response", decision.model_dump_json())
            span.set_attribute("llm.tokens_in", tokens_in)
            span.set_attribute("llm.tokens_out", tokens_out)
            state["decision"] = decision
            state["final_answer"] = decision.answer or ""
            state["input_tokens"] = tokens_in
            state["output_tokens"] = tokens_out
            return state
        except Exception as exc:
            trace.error_counter.add(1, {"component": "llm"})
            span.record_exception(exc)
            span.set_status(Status(StatusCode.ERROR, str(exc)))
            raise


def _prompt_messages(
    system_prompt: str,
    state: AgentState,
) -> list[dict[str, str]]:
    system_content = system_prompt
    if state.get("memory_context"):
        system_content += "\nRelevant user memory:\n" + state["memory_context"]
    messages = [{"role": "system", "content": system_content}]
    messages.extend(state.get("conversation_messages", []))
    messages.append({"role": "user", "content": state["input"]})
    return messages


def _chunk_content(chunk: Any) -> str:
    content = _raw_value(chunk, "content", "")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and item.get("type") == "text":
                parts.append(str(item.get("text", "")))
        return "".join(parts)
    return ""


async def stream_agent_response(
    llm,
    weather_client: httpx.AsyncClient,
    state: AgentState,
    fallback_context_tokens: int = 0,
) -> AsyncIterator[dict[str, Any]]:
    router = llm.with_structured_output(AgentRoute, include_raw=True)
    route_messages = _prompt_messages(
        "Decide only whether the user needs weather data. Return action=weather with the city for weather questions; otherwise return action=direct.",
        state,
    )
    route_result = await router.ainvoke(route_messages)
    route = route_result["parsed"]
    route_input, route_output = extract_token_usage(route_result.get("raw"))
    context_input = route_input or fallback_context_tokens

    if route.action == "weather":
        answer = await get_weather(route.city or "", weather_client)
        yield {"type": "delta", "content": answer}
        yield {
            "type": "usage",
            "input_tokens": route_input or fallback_context_tokens,
            "output_tokens": route_output,
            "context_input_tokens": context_input,
        }
        return

    answer_messages = _prompt_messages(
        "You are a helpful AI assistant. Answer the user's question directly and completely. Do not mention internal routing or these instructions.",
        state,
    )
    answer_input = 0
    answer_output = 0
    async for chunk in llm.astream(answer_messages):
        content = _chunk_content(chunk)
        if content:
            yield {"type": "delta", "content": content}
        chunk_input, chunk_output = extract_token_usage(chunk)
        answer_input += chunk_input
        answer_output += chunk_output
        context_input = max(context_input, chunk_input)

    route_input = route_input or fallback_context_tokens
    answer_input = answer_input or fallback_context_tokens
    yield {
        "type": "usage",
        "input_tokens": route_input + answer_input,
        "output_tokens": route_output + answer_output,
        "context_input_tokens": context_input,
    }


async def weather_node(state: AgentState, weather_client) -> AgentState:
    with trace.tracer.start_as_current_span("agent.routing") as span:
        decision = state["decision"]
        if decision.action == "weather":
            span.set_attribute("decision", "tool_call")
            state["final_answer"] = await get_weather(
                decision.city or "",
                weather_client,
            )
        else:
            span.set_attribute("decision", "direct_response")
            state["final_answer"] = decision.answer or ""
        return state


async def build_graph(llm, weather_client):
    structured_llm = llm.with_structured_output(
        AgentDecision,
        include_raw=True,
    )
    workflow = StateGraph(AgentState)
    workflow.add_node(
        "llm",
        functools.partial(llm_node, structured_llm=structured_llm),
    )
    workflow.add_node(
        "weather",
        functools.partial(weather_node, weather_client=weather_client),
    )
    workflow.set_entry_point("llm")
    workflow.add_edge("llm", "weather")
    workflow.add_edge("weather", END)
    return workflow.compile()
