import asyncio
import json
import logging
import random
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Callable
from uuid import UUID

import dotenv
dotenv.load_dotenv()
import httpx
from fastapi import Body, Depends, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from opentelemetry.trace import Status, StatusCode
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from agent_observability import agent, jobs, memory, summarization, trace
from agent_observability import auth, repositories
from agent_observability.config import load_settings
from agent_observability.db import close_db, get_db, init_db
from agent_observability.models import User
from agent_observability.schemas import AgentInputDTO, AuthCredentials, RegisterRequest, UserResponse


STATIC_DIR = Path(__file__).resolve().parents[2] / "static"


settings = load_settings()
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    weather_client = httpx.AsyncClient(timeout=httpx.Timeout(10.0))
    worker_task = None
    try:
        app.state.model_context = await agent.resolve_model_context(settings)
        llm = agent.create_llm()
        app.state.agent_graph = await agent.build_graph(
            llm,
            weather_client,
        )
        app.state.agent_llm = llm
        app.state.weather_client = weather_client
        await init_db()
        worker_task = asyncio.create_task(jobs.worker_loop(settings))
        yield
    finally:
        if worker_task:
            worker_task.cancel()
            await asyncio.gather(worker_task, return_exceptions=True)
        await weather_client.aclose()
        await close_db()


fastapi_app = FastAPI(
    title="Agent Observability",
    lifespan=lifespan,
)
fastapi_app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


async def current_user(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> User:
    return await auth.get_current_user(request, db, settings)


@fastapi_app.get("/metrics", include_in_schema=False)
async def metrics():
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)


@fastapi_app.middleware("http")
async def observability_middleware(request: Request, call_next: Callable):
    start_time = time.perf_counter()
    status_code = 500

    with trace.tracer.start_as_current_span("http_request") as span:
        try:
            response = await call_next(request)
            status_code = response.status_code
            if status_code >= 500:
                span.set_status(Status(StatusCode.ERROR, f"HTTP {status_code}"))
            return response
        except Exception as exc:
            span.record_exception(exc)
            span.set_status(Status(StatusCode.ERROR, str(exc)))
            raise
        finally:
            duration = time.perf_counter() - start_time
            labels = {
                "method": request.method,
                "route": request.url.path,
                "status_code": str(status_code),
            }
            span.set_attribute("http.method", request.method)
            span.set_attribute("http.route", request.url.path)
            span.set_attribute("http.status_code", status_code)
            span.set_attribute("http.duration_ms", duration * 1000)
            trace.request_latency.record(duration, labels)
            trace.request_counter.add(1, labels)


@fastapi_app.get("/", include_in_schema=False)
async def index():
    return FileResponse(STATIC_DIR / "index.html")


@fastapi_app.get("/health")
async def health():
    return {"message": "Hello World"}


@fastapi_app.post("/auth/register", response_model=UserResponse, status_code=201)
async def register(
    payload: RegisterRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    if payload.password != payload.confirm_password:
        raise HTTPException(status_code=400, detail="两次输入的密码不一致")
    email = auth.normalize_email(payload.email)
    if await repositories.get_user_by_email(db, email):
        raise HTTPException(status_code=409, detail="该邮箱已注册")
    try:
        user = await repositories.create_user(db, email, auth.hash_password(payload.password))
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status_code=409, detail="该邮箱已注册") from exc
    token = await auth.create_session(db, user.id, settings)
    response.set_cookie(
        key=settings.auth_cookie_name,
        value=token,
        httponly=True,
        secure=settings.session_secure,
        samesite="lax",
        max_age=settings.session_ttl_days * 86400,
    )
    return user


@fastapi_app.post("/auth/login", response_model=UserResponse)
async def login(
    payload: AuthCredentials,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    user = await repositories.get_user_by_email(db, auth.normalize_email(payload.email))
    if user is None or not auth.verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="邮箱或密码错误")
    token = await auth.create_session(db, user.id, settings)
    response.set_cookie(
        key=settings.auth_cookie_name,
        value=token,
        httponly=True,
        secure=settings.session_secure,
        samesite="lax",
        max_age=settings.session_ttl_days * 86400,
    )
    return user


@fastapi_app.post("/auth/logout", status_code=204)
async def logout(request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    raw_token = request.cookies.get(settings.auth_cookie_name)
    if raw_token:
        await auth.revoke_session(db, raw_token)
    response.delete_cookie(settings.auth_cookie_name)
    response.status_code = 204
    return response


@fastapi_app.get("/auth/me", response_model=UserResponse)
async def me(user: User = Depends(current_user)):
    return user


@fastapi_app.get("/runtime/model")
async def runtime_model(request: Request, user: User = Depends(current_user)):
    return request.app.state.model_context.as_dict()


@fastapi_app.get("/external-api-call")
def call_external_api():
    time.sleep(random.randint(1, 5))
    return "External API call was triggered."


@fastapi_app.get("/external-api-high-latency")
def call_external_api_high_latency():
    time.sleep(random.randint(30, 50))
    return "External API call with high latency was triggered."


async def prepare_conversation_context(
    db: AsyncSession,
    user_id: UUID,
    conversation_id: UUID,
    current_message_id: UUID,
    current_query: str,
    memory_context: str,
    llm,
    model_context: agent.ModelContextInfo,
) -> tuple[list[dict[str, str]], int, bool, int, int]:
    all_messages = await repositories.list_all_messages(db, user_id, conversation_id)
    summary = await repositories.get_summary(db, user_id, conversation_id)
    context_messages = summarization.build_context_messages(
        summary,
        all_messages,
        current_message_id,
    )
    estimated_input_tokens = summarization.estimate_context_tokens(
        agent.SYSTEM_PROMPT,
        memory_context,
        context_messages,
        current_query,
    )
    should_compress = summarization.should_compress_context(
        estimated_input_tokens,
        min(
            settings.model_output_token_reserve,
            max(1, model_context.context_window_tokens // 4),
        ),
        model_context.context_window_tokens,
        settings.context_compression_threshold,
    )
    if not should_compress:
        return context_messages, estimated_input_tokens, False, 0, 0

    unsummarized_messages = summarization.messages_after_summary(
        [message for message in all_messages if message.id != current_message_id],
        summary,
    )
    compression_output_reserve = min(
        settings.model_output_token_reserve,
        max(1, model_context.context_window_tokens // 4),
    )
    target_context_tokens = max(
        1,
        int(model_context.context_window_tokens * settings.context_compression_threshold)
        - compression_output_reserve,
    )
    fixed_context_tokens = summarization.estimate_context_tokens(
        agent.SYSTEM_PROMPT,
        memory_context,
        [],
        current_query,
    )
    recent_token_budget = max(
        0,
        target_context_tokens - fixed_context_tokens - target_context_tokens // 2,
    )
    messages_to_summarize, _ = summarization.split_messages_for_compression(
        unsummarized_messages,
        recent_token_budget,
    )
    if not messages_to_summarize:
        return context_messages, estimated_input_tokens, False, 0, 0

    with trace.tracer.start_as_current_span("conversation.summary_compression") as summary_span:
        summary_content, summary_input_tokens, summary_output_tokens = (
            await summarization.build_conversation_summary_with_usage(
                messages_to_summarize,
                summary.content if summary else None,
                llm,
            )
        )
        summary_span.set_attribute("llm.model", model_context.model_name)
        summary_span.set_attribute("llm.tokens_in", summary_input_tokens)
        summary_span.set_attribute("llm.tokens_out", summary_output_tokens)
        summary_span.set_attribute("summary.covered_message_count", len(messages_to_summarize))
        trace.tokens_in_counter.add(summary_input_tokens, {"model": model_context.model_name})
        trace.tokens_out_counter.add(summary_output_tokens, {"model": model_context.model_name})
    await repositories.upsert_summary(
        db,
        user_id,
        conversation_id,
        summary_content,
        messages_to_summarize[-1].id,
    )
    summary = await repositories.get_summary(db, user_id, conversation_id)
    context_messages = summarization.build_context_messages(
        summary,
        all_messages,
        current_message_id,
    )
    estimated_input_tokens = summarization.estimate_context_tokens(
        agent.SYSTEM_PROMPT,
        memory_context,
        context_messages,
        current_query,
    )
    return (
        context_messages,
        estimated_input_tokens,
        True,
        summary_input_tokens,
        summary_output_tokens,
    )


def conversation_usage_payload(
    conversation,
    model_context: agent.ModelContextInfo,
) -> dict[str, int | float]:
    context_window = model_context.context_window_tokens
    last_input = conversation.last_input_tokens or 0
    ratio = (
        min(1.0, last_input / context_window)
        if context_window > 0
        else 0
    )
    return {
        "input_tokens_total": conversation.input_tokens_total,
        "output_tokens_total": conversation.output_tokens_total,
        "session_total_tokens": conversation.input_tokens_total + conversation.output_tokens_total,
        "last_input_tokens": last_input,
        "last_output_tokens": conversation.last_output_tokens,
        "context_window_tokens": context_window,
        "context_usage_ratio": ratio,
        "context_usage_percent": round(ratio * 100, 2),
        "compression_count": conversation.compression_count,
    }


def sse_event(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


async def stream_agent_call(
    request: Request,
    agent_input: AgentInputDTO,
    user: User,
    db: AsyncSession,
):
    with trace.tracer.start_as_current_span("agent.request.stream") as span:
        span.set_attribute("user.query", agent_input.query)
        try:
            yield sse_event("status", {"stage": "preparing"})
            conversation = None
            if agent_input.conversation_id:
                conversation = await repositories.get_conversation_for_user(
                    db, agent_input.conversation_id, user.id
                )
                if conversation is None:
                    raise HTTPException(status_code=404, detail="会话不存在")
            if conversation is None:
                conversation = await repositories.create_conversation(
                    db, user.id, agent_input.query[:80]
                )
            yield sse_event("conversation", {"conversation_id": str(conversation.id)})
            user_message = await repositories.save_message(
                db,
                user.id,
                conversation.id,
                "user",
                agent_input.query,
            )
            try:
                recalled = await memory.recall_memories(db, user.id, agent_input.query, settings)
                trace.memory_recall_counter.add(1, {"status": "success"})
            except Exception as exc:
                recalled = []
                trace.memory_recall_counter.add(1, {"status": "failed"})
                span.record_exception(exc)
            memory_context = "\n".join(f"- {item.content}" for item in recalled)
            (
                context_messages,
                estimated_input_tokens,
                compressed,
                summary_input_tokens,
                summary_output_tokens,
            ) = await prepare_conversation_context(
                db,
                user.id,
                conversation.id,
                user_message.id,
                agent_input.query,
                memory_context,
                request.app.state.agent_llm,
                request.app.state.model_context,
            )
            if compressed:
                yield sse_event("status", {"stage": "summary_completed"})
            yield sse_event("status", {"stage": "generating"})

            answer_parts: list[str] = []
            stream_usage: dict[str, int] = {}
            stream_state = {
                "input": agent_input.query,
                "memory_context": memory_context,
                "conversation_messages": context_messages,
            }
            async for item in agent.stream_agent_response(
                request.app.state.agent_llm,
                request.app.state.weather_client,
                stream_state,
                estimated_input_tokens,
            ):
                if item["type"] == "delta":
                    answer_parts.append(item["content"])
                    yield sse_event("delta", {"content": item["content"]})
                elif item["type"] == "usage":
                    stream_usage = item

            answer = "".join(answer_parts)
            assistant_message = await repositories.save_message(
                db,
                user.id,
                conversation.id,
                "assistant",
                answer,
            )
            await repositories.enqueue_job(
                db,
                user.id,
                conversation.id,
                "memory_extraction",
                f"memory:{assistant_message.id}",
            )
            input_tokens = stream_usage.get("input_tokens") or estimated_input_tokens
            output_tokens = stream_usage.get("output_tokens") or 0
            context_input_tokens = (
                stream_usage.get("context_input_tokens") or estimated_input_tokens
            )
            conversation = await repositories.record_conversation_usage(
                db,
                conversation,
                input_tokens,
                output_tokens,
                request.app.state.model_context.context_window_tokens,
                compressed,
                summary_input_tokens,
                summary_output_tokens,
                last_input_tokens=context_input_tokens,
            )
            trace.tokens_in_counter.add(input_tokens, {"model": agent.MODEL_NAME})
            trace.tokens_out_counter.add(output_tokens, {"model": agent.MODEL_NAME})
            usage = conversation_usage_payload(
                conversation,
                request.app.state.model_context,
            )
            yield sse_event("usage", usage)
            yield sse_event(
                "done",
                {
                    "query": agent_input.query,
                    "response": answer,
                    "conversation_id": str(conversation.id),
                    "usage": usage,
                    "compression_applied": compressed,
                },
            )
        except Exception as exc:
            span.record_exception(exc)
            span.set_status(Status(StatusCode.ERROR, str(exc)))
            span.set_attribute("error.type", type(exc).__name__)
            logger.exception("SSE agent request failed")
            detail = exc.detail if isinstance(exc, HTTPException) else "流式请求失败，请重试"
            yield sse_event("error", {"detail": detail, "error_type": type(exc).__name__})


@fastapi_app.post("/agent-call/stream")
async def agent_call_stream(
    request: Request,
    agent_input: AgentInputDTO = Body(...),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_db),
):
    return StreamingResponse(
        stream_agent_call(request, agent_input, user, db),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@fastapi_app.post("/agent-call")
async def agent_call(
    request: Request,
    agent_input: AgentInputDTO = Body(...),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_db),
):
    with trace.tracer.start_as_current_span("agent.request") as span:
        span.set_attribute("user.query", agent_input.query)
        try:
            conversation = None
            if agent_input.conversation_id:
                conversation = await repositories.get_conversation_for_user(
                    db, agent_input.conversation_id, user.id
                )
                if conversation is None:
                    raise HTTPException(status_code=404, detail="会话不存在")
            if conversation is None:
                conversation = await repositories.create_conversation(
                    db, user.id, agent_input.query[:80]
                )
            user_message = await repositories.save_message(
                db,
                user.id,
                conversation.id,
                "user",
                agent_input.query,
            )
            try:
                recalled = await memory.recall_memories(db, user.id, agent_input.query, settings)
                trace.memory_recall_counter.add(1, {"status": "success"})
            except Exception as exc:
                recalled = []
                trace.memory_recall_counter.add(1, {"status": "failed"})
                span.record_exception(exc)
            memory_context = "\n".join(f"- {item.content}" for item in recalled)
            (
                context_messages,
                estimated_input_tokens,
                compressed,
                summary_input_tokens,
                summary_output_tokens,
            ) = await prepare_conversation_context(
                db,
                user.id,
                conversation.id,
                user_message.id,
                agent_input.query,
                memory_context,
                request.app.state.agent_llm,
                request.app.state.model_context,
            )
            result = await request.app.state.agent_graph.ainvoke(
                {
                    "input": agent_input.query,
                    "memory_context": memory_context,
                    "conversation_messages": context_messages,
                }
            )
            answer = result.get("final_answer", "")
            assistant_message = await repositories.save_message(db, user.id, conversation.id, "assistant", answer)
            await repositories.enqueue_job(
                db, user.id, conversation.id, "memory_extraction", f"memory:{assistant_message.id}"
            )
            input_tokens = result.get("input_tokens") or estimated_input_tokens
            output_tokens = result.get("output_tokens") or 0
            conversation = await repositories.record_conversation_usage(
                db,
                conversation,
                input_tokens,
                output_tokens,
                request.app.state.model_context.context_window_tokens,
                compressed,
                summary_input_tokens,
                summary_output_tokens,
            )
            span.set_attribute("agent.response", answer)
            return {
                "query": agent_input.query,
                "response": answer,
                "conversation_id": str(conversation.id),
                "usage": conversation_usage_payload(
                    conversation,
                    request.app.state.model_context,
                ),
                "compression_applied": compressed,
            }
        except agent.WeatherServiceError as exc:
            span.record_exception(exc)
            span.set_status(Status(StatusCode.ERROR, str(exc)))
            raise HTTPException(
                status_code=502,
                detail="Weather service unavailable",
            ) from exc
        except Exception as exc:
            span.record_exception(exc)
            span.set_status(Status(StatusCode.ERROR, str(exc)))
            raise


@fastapi_app.get("/conversations")
async def conversations(request: Request, user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    return [
        {
            "id": str(item.id),
            "title": item.title,
            "updated_at": item.updated_at.isoformat(),
            "usage": conversation_usage_payload(item, request.app.state.model_context),
        }
        for item in await repositories.list_conversations(db, user.id)
    ]


@fastapi_app.post("/conversations", status_code=201)
async def create_conversation(user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    conversation = await repositories.create_conversation_for_user(db, user.id)
    return {"id": str(conversation.id), "title": conversation.title, "updated_at": conversation.updated_at.isoformat()}


@fastapi_app.delete("/conversations/{conversation_id}", status_code=204)
async def delete_conversation(conversation_id: str, user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    try:
        conversation_uuid = UUID(conversation_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="会话编号无效") from exc
    if not await repositories.delete_conversation_for_user(db, conversation_uuid, user.id):
        raise HTTPException(status_code=404, detail="会话不存在")
    return Response(status_code=204)


@fastapi_app.get("/conversations/{conversation_id}/messages")
async def conversation_messages(conversation_id: str, user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    try:
        conversation_uuid = UUID(conversation_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="会话编号无效") from exc
    if await repositories.get_conversation_for_user(db, conversation_uuid, user.id) is None:
        raise HTTPException(status_code=404, detail="会话不存在")
    return [
        {"id": str(item.id), "role": item.role, "content": item.content, "created_at": item.created_at.isoformat()}
        for item in await repositories.list_recent_messages(db, user.id, conversation_uuid, 100)
    ]


@fastapi_app.get("/memories")
async def memories(user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    return [
        {"id": str(item.id), "content": item.content, "category": item.category, "status": item.status}
        for item in await repositories.list_active_memories(db, user.id)
    ]


@fastapi_app.delete("/memories/{memory_id}", status_code=204)
async def delete_memory(memory_id: str, user: User = Depends(current_user), db: AsyncSession = Depends(get_db)):
    from sqlalchemy import update
    from agent_observability.models import Memory
    try:
        memory_uuid = UUID(memory_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="记忆编号无效") from exc
    result = await db.execute(update(Memory).where(Memory.id == memory_uuid, Memory.user_id == user.id).values(status="deleted"))
    if result.rowcount == 0:
        raise HTTPException(status_code=404, detail="记忆不存在")
    await db.commit()
    return Response(status_code=204)
