import asyncio
import copy
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, Optional, Set

from fastapi import WebSocket

from src.database import mysql_pool, query_one

ALLOWED_WS_ROLES = {"patient", "provider", "admin"}


@dataclass
class ClientSubscription:
    websocket: WebSocket
    role: str
    user_id: Optional[str] = None
    resolved_patient_ids: Set[str] = field(default_factory=set)
    provider_id: Optional[str] = None
    booking_ids: Set[str] = field(default_factory=set)
    last_pong_at: float = field(default_factory=time.monotonic)


def _lookup_ws_identity(
    role: str,
    user_id: Optional[str],
    provider_id: Optional[str],
    booking_ids: Set[str],
) -> Dict[str, Any]:
    """Validate WebSocket client role & identifiers against MySQL."""
    norm_role = (role or "").strip().lower()
    if norm_role not in ALLOWED_WS_ROLES:
        return {"ok": False, "code": 1008, "reason": "Unsupported role"}

    clean_uid = (user_id or "").strip() or None
    clean_pid = (provider_id or "").strip() or None

    if norm_role == "provider" and not clean_pid:
        return {"ok": False, "code": 1008, "reason": "providerId is required for provider stream"}

    if norm_role == "patient" and not clean_uid and not booking_ids:
        return {"ok": False, "code": 1008, "reason": "userId or bookingIds is required for patient stream"}

    resolved_patient_ids: Set[str] = set()
    if clean_uid:
        resolved_patient_ids.add(clean_uid)

    try:
        with mysql_pool.connection() as conn:
            if clean_pid:
                prov_row = query_one(conn, "SELECT id, user_id FROM providers WHERE id = %s LIMIT 1;", (clean_pid,))
                if not prov_row:
                    return {"ok": False, "code": 1008, "reason": "Unknown providerId"}

            if clean_uid and clean_uid not in {"usr-patient-default", "usr-default", "usr-admin-default"}:
                u_row = query_one(conn, "SELECT uid, role FROM users WHERE uid = %s LIMIT 1;", (clean_uid,))
                p_row = query_one(
                    conn,
                    "SELECT id, user_id FROM patients WHERE id = %s OR user_id = %s LIMIT 1;",
                    (clean_uid, clean_uid),
                )
                if not u_row and not p_row:
                    if norm_role == "patient" and not booking_ids:
                        return {"ok": False, "code": 1008, "reason": "Unknown userId"}
                if u_row and u_row.get("uid"):
                    resolved_patient_ids.add(str(u_row["uid"]))
                if p_row:
                    if p_row.get("id"):
                        resolved_patient_ids.add(str(p_row["id"]))
                    if p_row.get("user_id"):
                        resolved_patient_ids.add(str(p_row["user_id"]))
    except Exception:
        # Allow transient DB startup/reconnect window without blocking WS client bootstrap
        pass

    if clean_uid and clean_uid.startswith("usr-"):
        resolved_patient_ids.add(f"pat-{clean_uid}")
    elif clean_uid and clean_uid.startswith("pat-"):
        resolved_patient_ids.add(clean_uid[4:])

    return {
        "ok": True,
        "role": norm_role,
        "user_id": clean_uid,
        "resolved_patient_ids": resolved_patient_ids,
        "provider_id": clean_pid,
    }


def _enrich_patient_ids_from_booking_payload(event: Dict[str, Any]) -> Set[str]:
    ids: Set[str] = set()
    for key in ("patientId", "patientUserId"):
        val = event.get(key)
        if val:
            s = str(val).strip()
            ids.add(s)
            if s.startswith("pat-"):
                ids.add(s[4:])
            elif s.startswith("usr-"):
                ids.add(f"pat-{s}")
    booking = event.get("booking")
    if isinstance(booking, dict):
        pid = booking.get("patientId")
        if pid:
            s = str(pid).strip()
            ids.add(s)
            if s.startswith("pat-"):
                ids.add(s[4:])
            elif s.startswith("usr-"):
                ids.add(f"pat-{s}")
    return ids


class ConnectionManager:
    def __init__(self) -> None:
        self._connections: Dict[WebSocket, ClientSubscription] = {}
        self._loop: Optional[asyncio.AbstractEventLoop] = None

    def set_event_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    @property
    def active_count(self) -> int:
        return len(self._connections)

    async def connect(
        self,
        websocket: WebSocket,
        *,
        role: str,
        user_id: Optional[str] = None,
        resolved_patient_ids: Optional[Iterable[str]] = None,
        provider_id: Optional[str] = None,
        booking_ids: Optional[Iterable[str]] = None,
    ) -> ClientSubscription:
        try:
            running = asyncio.get_running_loop()
            if self._loop is None or not self._loop.is_running():
                self._loop = running
        except RuntimeError:
            pass
        await websocket.accept()
        sub = ClientSubscription(
            websocket=websocket,
            role=role,
            user_id=user_id,
            resolved_patient_ids=set(resolved_patient_ids or ()),
            provider_id=provider_id,
            booking_ids=set(str(b).strip() for b in (booking_ids or ()) if str(b).strip()),
            last_pong_at=time.monotonic(),
        )
        self._connections[websocket] = sub
        return sub

    def disconnect(self, websocket: WebSocket) -> None:
        self._connections.pop(websocket, None)

    def mark_pong(self, websocket: WebSocket) -> None:
        sub = self._connections.get(websocket)
        if sub:
            sub.last_pong_at = time.monotonic()

    def update_subscription(self, websocket: WebSocket, payload: Dict[str, Any]) -> None:
        sub = self._connections.get(websocket)
        if not sub or not isinstance(payload, dict):
            return
        msg_type = str(payload.get("type") or "").strip().lower()
        if msg_type == "pong":
            sub.last_pong_at = time.monotonic()
            return
        if msg_type == "subscribe":
            raw_ids = payload.get("bookingIds") or []
            if isinstance(raw_ids, list):
                for bid in raw_ids:
                    s = str(bid or "").strip()
                    if s:
                        sub.booking_ids.add(s)
            if payload.get("bookingId"):
                s = str(payload["bookingId"]).strip()
                if s:
                    sub.booking_ids.add(s)
        elif msg_type == "unsubscribe":
            raw_ids = payload.get("bookingIds") or []
            if isinstance(raw_ids, list):
                for bid in raw_ids:
                    sub.booking_ids.discard(str(bid or "").strip())

    def _matches_recipient(self, sub: ClientSubscription, event: Dict[str, Any]) -> bool:
        if sub.role == "admin":
            return True

        ev_type = str(event.get("type") or "")
        booking_id = str(event.get("bookingId") or (event.get("booking") or {}).get("id") or "").strip()

        if sub.role == "provider":
            if not sub.provider_id:
                return False
            target_pids = {
                str(x).strip()
                for x in (
                    event.get("providerId"),
                    event.get("targetProviderId"),
                    event.get("previousProviderId"),
                    (event.get("booking") or {}).get("providerId") if isinstance(event.get("booking"), dict) else None,
                )
                if x
            }
            if sub.provider_id in target_pids:
                return True
            if ev_type not in {"dispatch_offer", "dispatch_expired", "dispatch_rerouted", "booking_declined"}:
                if booking_id and booking_id in sub.booking_ids:
                    return True
            return False

        # role == "patient"
        if booking_id and booking_id in sub.booking_ids:
            return True
        ev_patient_ids = _enrich_patient_ids_from_booking_payload(event)
        sub_ids = set(sub.resolved_patient_ids)
        if sub.user_id:
            sub_ids.add(sub.user_id)
        if sub_ids & ev_patient_ids:
            return True
        if sub.user_id in {"usr-patient-default", "usr-default"} and not ev_patient_ids:
            return True
        return False

    def _sanitize_for_subscription(self, sub: ClientSubscription, event: Dict[str, Any]) -> Dict[str, Any]:
        payload = copy.deepcopy(event)
        if sub.role != "patient":
            return payload

        ev_type = str(payload.get("type") or "")
        mode = str(payload.get("assignmentMode") or "AUTO").upper()
        if ev_type in {"dispatch_offer", "dispatch_rerouted", "dispatch_expired"} and mode != "MANUAL":
            payload.pop("providerId", None)
            payload.pop("targetProviderId", None)
            payload.pop("providerName", None)
            payload.pop("providerPhone", None)
            payload.pop("selectedProviderId", None)
            booking = payload.get("booking")
            if isinstance(booking, dict) and str(booking.get("status") or "").lower() in {
                "requested",
                "searching",
                "assigning",
                "awaiting_provider_approval",
                "reassigning",
                "provider_cancelled",
                "no_provider_available",
                "pending",
            }:
                booking["providerId"] = None
                booking["providerName"] = None
                booking["providerPhone"] = None
        return payload

    async def broadcast_event(self, event: Dict[str, Any]) -> int:
        if not event or not isinstance(event, dict):
            return 0
        enriched_event = {
            **event,
            "timestamp": event.get("timestamp") or datetime.now(timezone.utc).isoformat(),
        }
        delivered = 0
        dead: list[WebSocket] = []
        for ws, sub in list(self._connections.items()):
            if not self._matches_recipient(sub, enriched_event):
                continue
            scoped_payload = self._sanitize_for_subscription(sub, enriched_event)
            try:
                await ws.send_json(scoped_payload)
                delivered += 1
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.disconnect(ws)
        return delivered

    def emit_event_threadsafe(self, event: Dict[str, Any]) -> None:
        if not event:
            return
        try:
            running_loop = asyncio.get_running_loop()
            if self._loop is None or running_loop == self._loop:
                running_loop.create_task(self.broadcast_event(event))
                return
        except RuntimeError:
            pass

        loop = self._loop
        if loop is not None and loop.is_running():
            try:
                asyncio.run_coroutine_threadsafe(self.broadcast_event(event), loop)
            except Exception:
                pass

    async def sweep_and_ping_once(self, timeout_seconds: float = 55.0) -> None:
        now = time.monotonic()
        dead: list[WebSocket] = []
        for ws, sub in list(self._connections.items()):
            if (now - sub.last_pong_at) > timeout_seconds:
                dead.append(ws)
                continue
            try:
                await ws.send_json({"type": "ping", "ts": datetime.now(timezone.utc).isoformat()})
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.disconnect(ws)
            try:
                await ws.close(code=1001, reason="Heartbeat timeout")
            except Exception:
                pass


realtime_manager = ConnectionManager()


def emit_realtime_event(event_type: str, **fields: Any) -> None:
    payload: Dict[str, Any] = {"type": event_type}
    for k, v in fields.items():
        if v is not None:
            payload[k] = v
    realtime_manager.emit_event_threadsafe(payload)
