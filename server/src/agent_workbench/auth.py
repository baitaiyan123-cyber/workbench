from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated
from uuid import UUID

from fastapi import Depends, HTTPException, Request, status
from pwdlib import PasswordHash
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from agent_workbench.config import load_settings
from agent_workbench.db import get_db
from agent_workbench.models import AuthSession, User


password_hash = PasswordHash.recommended()
settings = load_settings()
DbSession = Annotated[AsyncSession, Depends(get_db)]


def hash_password(password: str) -> str:
    return password_hash.hash(password)


def verify_password(password: str, hashed_password: str) -> bool:
    return password_hash.verify(password, hashed_password)


def create_raw_token() -> str:
    return secrets.token_urlsafe(48)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


async def get_current_user_from_token(db: AsyncSession, token: str | None) -> User:
    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="未登录")

    result = await db.execute(
        select(User)
        .join(AuthSession, AuthSession.user_id == User.id)
        .where(
            AuthSession.token_hash == hash_token(token),
            AuthSession.revoked_at.is_(None),
            AuthSession.expires_at > datetime.now(UTC),
        )
    )
    user = result.scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="登录已失效")
    return user


async def get_current_user(
    db: DbSession,
    request: Request,
) -> User:
    token = request.cookies.get(settings.auth_cookie_name)
    if token is None:
        token = request.cookies.get("file_agent_session")
    if token is None:
        token = request.headers.get("X-Session-Token")
    return await get_current_user_from_token(db, token)


async def create_session(db: AsyncSession, user: User) -> tuple[str, AuthSession]:
    raw_token = create_raw_token()
    session = AuthSession(
        user_id=user.id,
        token_hash=hash_token(raw_token),
        expires_at=datetime.now(UTC) + timedelta(days=settings.session_ttl_days),
    )
    db.add(session)
    await db.flush()
    return raw_token, session


CurrentUser = Annotated[User, Depends(get_current_user)]

