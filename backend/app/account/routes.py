from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse

from app.account.service import delete_account
from app.auth.deps import current_user, session_cookie_header
from app.auth.models import User
from app.auth.schemas import OkResponse
from app.feed.routes import feeds
from app.rooms.routes import rooms
from app.spotify.routes import pollers

router = APIRouter(prefix="/api/account", tags=["account"])


@router.delete("", response_model=OkResponse)
async def remove_account(user: User = Depends(current_user)):
    await delete_account(user.id, pollers, feeds)
    rooms.runtime.end_owner(user.id)
    response = JSONResponse(OkResponse(ok=True).model_dump())
    response.headers.append("set-cookie", session_cookie_header("", max_age=0))
    return response
