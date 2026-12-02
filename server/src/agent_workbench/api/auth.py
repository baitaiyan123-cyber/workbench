from fastapi import APIRouter, HTTPException, Response, status
from sqlalchemy.exc import IntegrityError

from agent_workbench.auth import CurrentUser, DbSession, create_session, verify_password
from agent_workbench.repositories import create_user, get_user_by_email
from agent_workbench.schemas import AuthResponse, LoginRequest, RegisterRequest, UserResponse


router = APIRouter(prefix="/api/auth", tags=["认证"])


@router.post("/register", response_model=AuthResponse, status_code=status.HTTP_201_CREATED)
async def register(payload: RegisterRequest, response: Response, db: DbSession) -> AuthResponse:
    if await get_user_by_email(db, payload.email) is not None:
        raise HTTPException(status_code=409, detail="邮箱已注册")
    try:
        user = await create_user(db, payload.email, payload.password)
        raw_token, _ = await create_session(db, user)
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status_code=409, detail="邮箱已注册") from exc
    from agent_workbench.auth import settings
    response.set_cookie(settings.auth_cookie_name, raw_token, httponly=True, secure=settings.session_secure, samesite="lax", max_age=settings.session_ttl_days * 86400)
    return AuthResponse(user=UserResponse.model_validate(user), session_token=raw_token)


@router.post("/login", response_model=AuthResponse)
async def login(payload: LoginRequest, response: Response, db: DbSession) -> AuthResponse:
    user = await get_user_by_email(db, payload.email)
    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="邮箱或密码错误")
    raw_token, _ = await create_session(db, user)
    await db.commit()
    from agent_workbench.auth import settings

    response.set_cookie(
        settings.auth_cookie_name,
        raw_token,
        httponly=True,
        secure=settings.session_secure,
        samesite="lax",
        max_age=settings.session_ttl_days * 86400,
    )
    return AuthResponse(user=UserResponse.model_validate(user), session_token=raw_token)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(response: Response, current_user: CurrentUser) -> None:
    from agent_workbench.auth import settings

    response.delete_cookie(settings.auth_cookie_name)


@router.get("/me", response_model=UserResponse)
async def me(current_user: CurrentUser) -> UserResponse:
    return UserResponse.model_validate(current_user)

