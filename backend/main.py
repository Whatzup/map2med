import asyncio
import json
import logging
import os
import sys
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import pymysql
from fastapi import FastAPI, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import DisconnectionError, InterfaceError, OperationalError
from sqlalchemy.exc import TimeoutError as SATimeoutError

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from src.config import ALLOWED_ORIGINS, PROJECT_ROOT
from src.database import mysql_pool
from src.routes import admin, auth, bookings, catalog, dispatch, teleconsult, workspace
from src.services.admin_schema import ensure_admin_schema
from src.services.dispatch_service import process_expired_dispatches
from src.services.realtime import (
    ConnectionManager,
    _lookup_ws_identity,
    realtime_manager,
)

logger = logging.getLogger("map2medic.api")

DB_UNAVAILABLE_HEADERS = {
    "Cache-Control": "no-store, no-cache, must-revalidate, private",
    "Retry-After": "5",
}


async def _dispatch_expiration_worker() -> None:
    while True:
        try:
            await process_expired_dispatches()
        except Exception:
            pass
        await asyncio.sleep(3)


async def _ws_heartbeat_worker() -> None:
    while True:
        await asyncio.sleep(20)
        with suppress(Exception):
            await realtime_manager.sweep_and_ping_once(timeout_seconds=55.0)


async def _warm_up_mysql_pool() -> None:
    with suppress(Exception):
        await asyncio.to_thread(mysql_pool.warm_up, 2)
    with suppress(Exception):
        await asyncio.to_thread(ensure_admin_schema)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    realtime_manager.set_event_loop(asyncio.get_running_loop())
    warm_task = asyncio.create_task(_warm_up_mysql_pool())
    task = asyncio.create_task(_dispatch_expiration_worker())
    hb_task = asyncio.create_task(_ws_heartbeat_worker())
    try:
        yield
    finally:
        for bg_task in (warm_task, task, hb_task):
            bg_task.cancel()
            with suppress(asyncio.CancelledError):
                await bg_task


app = FastAPI(
    title="Map2Medic API",
    description="Python FastAPI Backend for Map2Medic Patient Booking, Dispatch & Healthcare Delivery",
    version="2.0.0",
    lifespan=lifespan,
)


@app.exception_handler(pymysql.MySQLError)
@app.exception_handler(OperationalError)
@app.exception_handler(InterfaceError)
@app.exception_handler(DisconnectionError)
@app.exception_handler(SATimeoutError)
async def database_unavailable_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.exception(
        "Database unavailable during %s %s (%s)",
        request.method,
        request.url.path,
        type(exc).__name__,
    )
    return JSONResponse(
        status_code=503,
        headers=DB_UNAVAILABLE_HEADERS,
        content={
            "success": False,
            "error": "Database Connection Error / Service Unavailable",
            "detail": "Database service temporarily unavailable",
        },
    )

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(workspace.router)
app.include_router(auth.router)
app.include_router(admin.router)
app.include_router(catalog.router)
app.include_router(bookings.router)
app.include_router(dispatch.router)
app.include_router(teleconsult.router)


@app.websocket("/api/ws/events")
@app.websocket("/ws/events")
@app.websocket("/ws/bookings")
async def realtime_events_ws(
    websocket: WebSocket,
    role: str = Query(default="patient"),
    userId: Optional[str] = Query(default=None),
    providerId: Optional[str] = Query(default=None),
    bookingIds: Optional[str] = Query(default=None),
):
    realtime_manager.set_event_loop(asyncio.get_running_loop())
    parsed_booking_ids = {
        part.strip()
        for part in (bookingIds or "").split(",")
        if part and part.strip()
    }
    auth_check = await asyncio.to_thread(
        _lookup_ws_identity,
        role,
        userId,
        providerId,
        parsed_booking_ids,
    )
    if not auth_check.get("ok"):
        await websocket.close(
            code=int(auth_check.get("code") or 1008),
            reason=str(auth_check.get("reason") or "Unauthorized"),
        )
        return

    sub = await realtime_manager.connect(
        websocket,
        role=auth_check["role"],
        user_id=auth_check.get("user_id"),
        resolved_patient_ids=auth_check.get("resolved_patient_ids"),
        provider_id=auth_check.get("provider_id"),
        booking_ids=parsed_booking_ids,
    )
    try:
        await websocket.send_json(
            {
                "type": "connected",
                "role": sub.role,
                "userId": sub.user_id,
                "providerId": sub.provider_id,
                "bookingIds": sorted(sub.booking_ids),
                "timestamp": datetime.now(timezone.utc).isoformat(),
            }
        )
        while True:
            raw_msg = await websocket.receive_text()
            realtime_manager.mark_pong(websocket)
            if raw_msg == "ping":
                await websocket.send_text("pong")
                continue
            if raw_msg == "pong":
                continue
            try:
                data = json.loads(raw_msg)
            except Exception:
                continue
            if isinstance(data, dict):
                msg_type = str(data.get("type") or "").strip().lower()
                if msg_type == "ping":
                    await websocket.send_json(
                        {"type": "pong", "ts": datetime.now(timezone.utc).isoformat()}
                    )
                else:
                    realtime_manager.update_subscription(websocket, data)
    except WebSocketDisconnect:
        pass
    finally:
        realtime_manager.disconnect(websocket)

UPLOADS_DIR = PROJECT_ROOT / "backend" / "uploads"
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=str(UPLOADS_DIR)), name="uploads")

FRONTEND_DIST = PROJECT_ROOT / "frontend" / "dist"
if not FRONTEND_DIST.exists() and (PROJECT_ROOT / "dist").exists():
    FRONTEND_DIST = PROJECT_ROOT / "dist"
if FRONTEND_DIST.exists():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        if full_path.startswith("api/") or full_path.startswith("uploads/") or full_path.startswith("ws/"):
            return JSONResponse(status_code=404, content={"detail": "Not Found"})
        no_cache_headers = {"Cache-Control": "no-cache, no-store, must-revalidate"}
        clean_path = full_path.strip("/")
        if clean_path == "admin" or clean_path.startswith("admin/") or clean_path == "admin.html":
            admin_entry = FRONTEND_DIST / "admin.html"
            if admin_entry.is_file():
                return FileResponse(str(admin_entry), headers=no_cache_headers)
        candidate = (FRONTEND_DIST / full_path).resolve()
        if str(candidate).startswith(str(FRONTEND_DIST.resolve()) + os.sep) and candidate.is_file():
            if candidate.name in {"index.html", "admin.html", "sw.js"}:
                return FileResponse(str(candidate), headers=no_cache_headers)
            return FileResponse(str(candidate))
        return FileResponse(str(FRONTEND_DIST / "index.html"), headers=no_cache_headers)


if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", os.getenv("PYTHON_BACKEND_PORT", "8001")))
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=False)
