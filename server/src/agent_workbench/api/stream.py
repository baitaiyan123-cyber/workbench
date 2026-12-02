from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse

from agent_workbench.auth import get_current_user_from_token
from agent_workbench.config import load_settings
from agent_workbench.db import SessionLocal
from agent_workbench.repositories import get_run_for_user, list_events


router = APIRouter(tags=["运行事件"])
settings = load_settings()


def encode_event(sequence: int, event_type: str, payload: dict) -> str:
    return (
        f"id: {sequence}\n"
        f"event: {event_type}\n"
        f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
    )


@router.get("/api/runs/{run_id}/events")
async def stream_run_events(
    run_id: UUID,
    request: Request,
    after: int = Query(default=0, ge=0),
    token: str | None = Query(default=None),
) -> StreamingResponse:
    async with SessionLocal() as db:
        user = await get_current_user_from_token(
            db,
            token
            or request.cookies.get(settings.auth_cookie_name)
            or request.cookies.get("file_agent_session")
            or request.headers.get("X-Session-Token"),
        )
        run = await get_run_for_user(db, user.id, run_id)
        if run is None:
            raise HTTPException(status_code=404, detail="运行不存在")

    user_id = user.id

    manager = request.app.state.run_manager

    async def events() -> AsyncIterator[str]:
        cursor = after
        async with SessionLocal() as replay_db:
            for event in await list_events(replay_db, run_id, after=cursor):
                cursor = event.sequence
                yield encode_event(event.sequence, event.event_type, event.payload_json)

        queue = manager.subscribe(run_id)
        try:
            while True:
                if await request.is_disconnected():
                    return
                try:
                    await asyncio.wait_for(queue.get(), timeout=15)
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
                    continue
                async with SessionLocal() as live_db:
                    for event in await list_events(live_db, run_id, after=cursor):
                        cursor = event.sequence
                        yield encode_event(event.sequence, event.event_type, event.payload_json)
                    current_run = await get_run_for_user(live_db, user_id, run_id)
                    if current_run is None or current_run.status in {"succeeded", "failed", "cancelled", "interrupted"}:
                        return
        finally:
            manager.unsubscribe(run_id, queue)

    return StreamingResponse(events(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
