import asyncio
import os
import sys
import time
import unittest
from contextlib import contextmanager
from unittest.mock import patch

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

import main as backend_main  # noqa: E402
from src.services import realtime as realtime_svc  # noqa: E402


def _mock_identity_lookup(role, user_id, provider_id, booking_ids):
    norm_role = (role or "").strip().lower()
    if norm_role not in {"patient", "provider", "admin"}:
        return {"ok": False, "code": 1008, "reason": "Unsupported role"}
    if norm_role == "provider" and not provider_id:
        return {"ok": False, "code": 1008, "reason": "providerId is required"}
    if norm_role == "provider" and provider_id == "prov-unknown":
        return {"ok": False, "code": 1008, "reason": "Unknown providerId"}
    if norm_role == "patient" and not user_id and not booking_ids:
        return {"ok": False, "code": 1008, "reason": "userId or bookingIds is required"}

    resolved = set()
    if user_id:
        resolved.add(user_id)
        if user_id.startswith("usr-"):
            resolved.add(f"pat-{user_id}")
        elif user_id.startswith("pat-"):
            resolved.add(user_id[4:])
    return {
        "ok": True,
        "role": norm_role,
        "user_id": user_id,
        "resolved_patient_ids": resolved,
        "provider_id": provider_id,
    }


async def _noop_async(*_args, **_kwargs):
    return None


class RealtimeWebSocketTests(unittest.TestCase):
    @contextmanager
    def _ws_client(self):
        with (
            patch.object(backend_main, "_warm_up_mysql_pool", _noop_async),
            patch.object(backend_main, "process_expired_dispatches", _noop_async),
            patch("main._lookup_ws_identity", side_effect=_mock_identity_lookup),
        ):
            with TestClient(backend_main.app) as client:
                yield client

    def test_ws_rejects_invalid_role_and_missing_provider_id(self):
        with self._ws_client() as client:
            with self.assertRaises(WebSocketDisconnect):
                with client.websocket_connect("/api/ws/events?role=hacker") as ws:
                    ws.receive_json()

            with self.assertRaises(WebSocketDisconnect):
                with client.websocket_connect("/api/ws/events?role=provider") as ws:
                    ws.receive_json()

            with self.assertRaises(WebSocketDisconnect):
                with client.websocket_connect("/api/ws/events?role=provider&providerId=prov-unknown") as ws:
                    ws.receive_json()

    def test_ws_heartbeat_ping_pong_and_timeout_sweep(self):
        with self._ws_client() as client:
            with client.websocket_connect("/api/ws/events?role=admin") as ws:
                hello = ws.receive_json()
                self.assertEqual(hello["type"], "connected")
                self.assertEqual(hello["role"], "admin")

                ws.send_json({"type": "ping"})
                pong_json = ws.receive_json()
                self.assertEqual(pong_json["type"], "pong")

                ws.send_text("ping")
                pong_text = ws.receive_text()
                self.assertEqual(pong_text, "pong")

    def test_connection_manager_timeout_sweep_evicts_stale_socket(self):
        class _FakeWs:
            def __init__(self):
                self.sent = []
                self.closed = None

            async def accept(self):
                return None

            async def send_json(self, payload):
                self.sent.append(payload)

            async def close(self, code=1000, reason=""):
                self.closed = (code, reason)

        mgr = realtime_svc.ConnectionManager()

        async def _run():
            fresh_ws = _FakeWs()
            stale_ws = _FakeWs()
            await mgr.connect(fresh_ws, role="admin")
            stale_sub = await mgr.connect(stale_ws, role="admin")
            stale_sub.last_pong_at = time.monotonic() - 120.0

            await mgr.sweep_and_ping_once(timeout_seconds=55.0)
            return fresh_ws, stale_ws

        fresh_ws, stale_ws = asyncio.run(_run())
        self.assertEqual(mgr.active_count, 1)
        self.assertEqual(len(fresh_ws.sent), 1)
        self.assertEqual(fresh_ws.sent[0]["type"], "ping")
        self.assertEqual(stale_ws.closed, (1001, "Heartbeat timeout"))

    def test_scoped_dispatch_delivery_and_pre_acceptance_redaction(self):
        with self._ws_client() as client:
            with (
                client.websocket_connect("/api/ws/events?role=provider&providerId=prov-1") as ws_prov1,
                client.websocket_connect("/api/ws/events?role=provider&providerId=prov-2") as ws_prov2,
                client.websocket_connect("/api/ws/events?role=patient&userId=usr-pat-1") as ws_patient,
                client.websocket_connect("/api/ws/events?role=admin") as ws_admin,
            ):
                self.assertEqual(ws_prov1.receive_json()["type"], "connected")
                self.assertEqual(ws_prov2.receive_json()["type"], "connected")
                self.assertEqual(ws_patient.receive_json()["type"], "connected")
                self.assertEqual(ws_admin.receive_json()["type"], "connected")

                # Emit AUTO dispatch_offer targeted at prov-1 for patient pat-usr-pat-1
                realtime_svc.emit_realtime_event(
                    "dispatch_offer",
                    bookingId="CX-WS-1",
                    patientId="pat-usr-pat-1",
                    providerId="prov-1",
                    requestId="req-ws-1",
                    attemptNumber=1,
                    passNumber=1,
                    remainingSeconds=20,
                    assignmentMode="AUTO",
                    serviceName="IV Infusion",
                    patientName="Rhea Kapoor",
                    deliveryAddress="12 Park Lane",
                    totalAmount=1200,
                    status="PENDING",
                    booking={
                        "id": "CX-WS-1",
                        "patientId": "pat-usr-pat-1",
                        "status": "requested",
                        "providerId": "prov-1",
                        "providerName": "Nurse Priya",
                    },
                )

                ev_prov1 = ws_prov1.receive_json()
                self.assertEqual(ev_prov1["type"], "dispatch_offer")
                self.assertEqual(ev_prov1["providerId"], "prov-1")
                self.assertEqual(ev_prov1["requestId"], "req-ws-1")

                ev_pat = ws_patient.receive_json()
                self.assertEqual(ev_pat["type"], "dispatch_offer")
                self.assertEqual(ev_pat["bookingId"], "CX-WS-1")
                self.assertNotIn("providerId", ev_pat)
                self.assertNotIn("providerName", ev_pat)
                self.assertIsNone(ev_pat["booking"]["providerId"])
                self.assertIsNone(ev_pat["booking"]["providerName"])

                ev_admin = ws_admin.receive_json()
                self.assertEqual(ev_admin["type"], "dispatch_offer")
                self.assertEqual(ev_admin["providerId"], "prov-1")

                # prov-2 should NOT receive prov-1's dispatch_offer; ping returns pong immediately
                ws_prov2.send_json({"type": "ping"})
                prov2_msg = ws_prov2.receive_json()
                self.assertEqual(prov2_msg["type"], "pong")

    def test_dynamic_subscribe_and_booking_lifecycle_events(self):
        with self._ws_client() as client:
            with (
                client.websocket_connect("/ws/bookings?role=patient&userId=usr-pat-2") as ws_patient,
                client.websocket_connect("/ws/events?role=provider&providerId=prov-1") as ws_provider,
            ):
                self.assertEqual(ws_patient.receive_json()["type"], "connected")
                self.assertEqual(ws_provider.receive_json()["type"], "connected")

                ws_patient.send_json({"type": "subscribe", "bookingIds": ["CX-WS-2"]})
                # Round-trip ping guarantees subscribe message was processed before emitting
                ws_patient.send_json({"type": "ping"})
                self.assertEqual(ws_patient.receive_json()["type"], "pong")

                lifecycle_events = [
                    ("booking_accepted", {"bookingStatus": "accepted", "providerName": "Nurse Priya"}),
                    ("provider_enroute", {"bookingStatus": "enroute", "etaMinutes": 12}),
                    ("otp_verified", {"bookingStatus": "in_progress"}),
                    ("service_started", {"bookingStatus": "in_progress"}),
                    ("vitals_updated", {"vitalsRecorded": {"bloodPressure": "118/78"}}),
                    ("completion_confirmed", {"actor": "patient", "bookingStatus": "awaiting_completion_confirmation"}),
                    ("booking_completed", {"actor": "provider", "bookingStatus": "completed"}),
                ]

                for ev_type, extra in lifecycle_events:
                    realtime_svc.emit_realtime_event(
                        ev_type,
                        bookingId="CX-WS-2",
                        providerId="prov-1",
                        booking={"id": "CX-WS-2", "providerId": "prov-1", "status": extra.get("bookingStatus", "in_progress")},
                        **extra,
                    )
                    pat_msg = ws_patient.receive_json()
                    prov_msg = ws_provider.receive_json()
                    self.assertEqual(pat_msg["type"], ev_type)
                    self.assertEqual(prov_msg["type"], ev_type)
                    self.assertEqual(pat_msg["bookingId"], "CX-WS-2")
                    self.assertEqual(prov_msg["bookingId"], "CX-WS-2")

    def test_lookup_ws_identity_against_mock_db(self):
        @contextmanager
        def _fake_conn():
            yield object()

        with (
            patch.object(realtime_svc.mysql_pool, "connection", _fake_conn),
            patch.object(realtime_svc, "query_one", return_value=None),
        ):
            res = realtime_svc._lookup_ws_identity("provider", None, "prov-missing", set())
            self.assertFalse(res["ok"])
            self.assertEqual(res["code"], 1008)


if __name__ == "__main__":
    unittest.main()
