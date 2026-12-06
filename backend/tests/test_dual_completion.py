from contextlib import contextmanager
from datetime import datetime
import os
import sys
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from src.routes.bookings import router as bookings_router  # noqa: E402
from src.services import booking_service, dispatch_service  # noqa: E402


class InMemoryCompletionStore:
    """Stateful fake MySQL store exercising SQL paths in _confirm_booking_completion."""

    def __init__(self):
        self.tick = 0
        self.bookings = {}
        self.providers = {}
        self.patients = {}
        self.users = {}
        self.provider_live_locations = {}
        self.visit_dispatch_attempts = []
        self.booking_requests = []
        self.booking_status_history = []
        self.notifications = []

    def next_now(self) -> datetime:
        self.tick += 1
        return datetime(2026, 12, 3, 15, 0, self.tick)

    def seed_visit(
        self,
        booking_id: str = "CX-TEST-1001",
        status: str = "in_progress",
        provider_id: str = "prov-1",
        patient_id: str = "pat-1",
    ) -> None:
        self.users["usr-pat-1"] = {"uid": "usr-pat-1"}
        self.users["usr-prov-1"] = {"uid": "usr-prov-1"}
        self.patients[patient_id] = {"id": patient_id, "user_id": "usr-pat-1"}
        self.providers[provider_id] = {"id": provider_id, "user_id": "usr-prov-1", "is_available": 0}
        self.provider_live_locations[provider_id] = {
            "provider_id": provider_id,
            "active_booking_id": booking_id,
            "duty_status": "in_service",
        }
        self.bookings[booking_id] = {
            "id": booking_id,
            "patient_id": patient_id,
            "provider_id": provider_id,
            "service_name": "IV Drip & Vitals",
            "status": status,
            "subtotal": 500,
            "platform_fee": 50,
            "discount": 0,
            "total_amount": 550,
            "medical_notes": "",
            "service_started_at": datetime(2026, 12, 3, 14, 45, 0),
            "is_completed_by_provider": 0,
            "completed_by_provider_at": None,
            "is_completed_by_patient": 0,
            "completed_by_patient_at": None,
            "created_at": datetime(2026, 12, 3, 14, 30, 0),
        }
        self.visit_dispatch_attempts.append(
            {"id": "vda-1", "visit_id": booking_id, "provider_id": provider_id, "outcome": "pending"}
        )
        self.booking_requests.append(
            {"id": "br-1", "booking_id": booking_id, "provider_id": provider_id, "status": "PENDING"}
        )

    @contextmanager
    def transaction(self):
        yield self

    @contextmanager
    def connection(self):
        yield self

    def query_one(self, _conn, sql: str, params=()):
        q = " ".join(sql.split())
        if q.startswith("SELECT * FROM bookings WHERE id = %s") or q.startswith("SELECT patient_id, status, is_completed_by_patient"):
            row = self.bookings.get(params[0])
            return dict(row) if row else None
        if q.startswith("SELECT provider_id FROM bookings WHERE id = %s"):
            row = self.bookings.get(params[0])
            return dict(row) if row else None
        if q.startswith("SELECT user_id FROM patients WHERE id = %s"):
            row = self.patients.get(params[0])
            return dict(row) if row else None
        if q.startswith("SELECT user_id FROM providers WHERE id = %s"):
            row = self.providers.get(params[0])
            return dict(row) if row else None
        if q.startswith("SELECT uid FROM users WHERE uid = %s"):
            row = self.users.get(params[0])
            return dict(row) if row else None
        return None

    def execute_stmt(self, _conn, sql: str, params=()) -> int:
        q = " ".join(sql.split())
        now = self.next_now()
        if q.startswith("UPDATE bookings SET status = %s, is_completed_by_provider = 1"):
            next_status, notes, booking_id = params
            row = self.bookings[booking_id]
            row["status"] = next_status
            row["is_completed_by_provider"] = 1
            if row["completed_by_provider_at"] is None:
                row["completed_by_provider_at"] = now
            if notes is not None:
                row["medical_notes"] = notes
            return 1
        if q.startswith("UPDATE bookings SET status = %s, medical_notes = COALESCE"):
            next_status, notes, booking_id = params
            row = self.bookings[booking_id]
            row["status"] = next_status
            if notes is not None:
                row["medical_notes"] = notes
            return 1
        if q.startswith("UPDATE bookings SET status = %s, is_completed_by_patient = 1"):
            next_status, notes, booking_id = params
            row = self.bookings[booking_id]
            row["status"] = next_status
            row["is_completed_by_patient"] = 1
            if row["completed_by_patient_at"] is None:
                row["completed_by_patient_at"] = now
            if notes is not None:
                row["medical_notes"] = notes
            return 1
        if q.startswith("UPDATE providers SET is_available = 1 WHERE id = %s"):
            prov_id = params[0]
            if prov_id in self.providers:
                self.providers[prov_id]["is_available"] = 1
            return 1
        if q.startswith("UPDATE provider_live_locations SET active_booking_id = NULL"):
            prov_id = params[0]
            if prov_id in self.provider_live_locations:
                loc = self.provider_live_locations[prov_id]
                loc["active_booking_id"] = None
                if loc["duty_status"] != "offline":
                    loc["duty_status"] = "online_idle"
            return 1
        if q.startswith("UPDATE visit_dispatch_attempts SET outcome = 'timed_out'"):
            booking_id = params[0]
            for vda in self.visit_dispatch_attempts:
                if vda["visit_id"] == booking_id and vda["outcome"] == "pending":
                    vda["outcome"] = "timed_out"
            return 1
        if q.startswith("UPDATE booking_requests SET status = 'EXPIRED'"):
            booking_id = params[0]
            for br in self.booking_requests:
                if br["booking_id"] == booking_id and br["status"] == "PENDING":
                    br["status"] = "EXPIRED"
            return 1
        if q.startswith("INSERT INTO booking_status_history"):
            if "to_status, changed_by_user_id" in q and "'completed'" in q:
                booking_id, from_status, actor = params
                to_status = "completed"
                reason = "Dual-party completion confirmed by patient and provider"
            else:
                booking_id, from_status, actor, reason = params
                to_status = "awaiting_completion_confirmation"
            self.booking_status_history.append(
                {
                    "booking_id": booking_id,
                    "from_status": from_status,
                    "to_status": to_status,
                    "changed_by_role": actor,
                    "reason_notes": reason,
                }
            )
            return 1
        if q.startswith("INSERT INTO notifications"):
            notif_id, user_id, title, body, notif_type = params
            self.notifications.append(
                {
                    "id": notif_id,
                    "user_id": user_id,
                    "title": title,
                    "body": body,
                    "type": notif_type,
                }
            )
            return 1
        return 0


class DualPartyCompletionTests(unittest.TestCase):
    def setUp(self):
        self.store = InMemoryCompletionStore()
        self.patchers = [
            patch.object(booking_service, "mysql_pool", self.store),
            patch.object(booking_service, "query_one", side_effect=self.store.query_one),
            patch.object(booking_service, "execute_stmt", side_effect=self.store.execute_stmt),
            patch.object(
                booking_service,
                "redact_and_enrich_booking",
                side_effect=lambda _conn, mapped: mapped,
            ),
        ]
        for p in self.patchers:
            p.start()

        app = FastAPI()
        app.include_router(bookings_router)
        self.client = TestClient(app)

    def tearDown(self):
        for p in reversed(self.patchers):
            p.stop()

    def test_patient_then_provider_completion_lifecycle(self):
        self.store.seed_visit("CX-FLOW-1", status="in_progress")

        # Step 1: Patient confirms first -> NOT completed yet
        res1 = self.client.post("/api/bookings/CX-FLOW-1/complete-patient")
        self.assertEqual(res1.status_code, 200)
        b1 = res1.json()
        self.assertEqual(b1["status"], "awaiting_completion_confirmation")
        self.assertTrue(b1["isCompletedByPatient"])
        self.assertFalse(b1["isCompletedByProvider"])
        self.assertIsNotNone(b1["completedByPatientAt"])
        self.assertIsNone(b1["completedByProviderAt"])
        self.assertTrue(b1["serviceStartedAt"].endswith("Z"))
        self.assertEqual(self.store.providers["prov-1"]["is_available"], 0)
        self.assertEqual(
            self.store.provider_live_locations["prov-1"]["active_booking_id"],
            "CX-FLOW-1",
        )
        self.assertEqual(len(self.store.notifications), 1)
        self.assertEqual(self.store.notifications[0]["user_id"], "usr-prov-1")

        # Step 2: Duplicate patient confirmation is idempotent and does NOT complete
        res_dup = self.client.post("/api/bookings/CX-FLOW-1/complete-patient")
        self.assertEqual(res_dup.status_code, 200)
        b_dup = res_dup.json()
        self.assertEqual(b_dup["status"], "awaiting_completion_confirmation")
        self.assertEqual(b_dup["completedByPatientAt"], b1["completedByPatientAt"])
        self.assertEqual(len(self.store.notifications), 1)
        self.assertEqual(self.store.providers["prov-1"]["is_available"], 0)

        # Step 3: Provider confirms -> both flags true -> transitions to completed & frees provider
        res2 = self.client.post(
            "/api/bookings/CX-FLOW-1/complete-provider",
            json={"notes": "All clinical checks stable"},
        )
        self.assertEqual(res2.status_code, 200)
        b2 = res2.json()
        self.assertEqual(b2["status"], "completed")
        self.assertTrue(b2["isCompletedByPatient"])
        self.assertTrue(b2["isCompletedByProvider"])
        self.assertIsNotNone(b2["completedByPatientAt"])
        self.assertIsNotNone(b2["completedByProviderAt"])
        self.assertEqual(b2["medicalNotes"], "All clinical checks stable")
        self.assertEqual(self.store.providers["prov-1"]["is_available"], 1)
        self.assertIsNone(self.store.provider_live_locations["prov-1"]["active_booking_id"])
        self.assertEqual(self.store.provider_live_locations["prov-1"]["duty_status"], "online_idle")
        self.assertEqual(self.store.visit_dispatch_attempts[0]["outcome"], "timed_out")
        self.assertEqual(self.store.booking_requests[0]["status"], "EXPIRED")
        self.assertEqual(
            [h["to_status"] for h in self.store.booking_status_history],
            ["awaiting_completion_confirmation", "completed"],
        )

    def test_provider_then_patient_completion_lifecycle(self):
        self.store.seed_visit("CX-FLOW-2", status="in_progress")

        # Step 1: Provider confirms first -> NOT completed yet
        res1 = self.client.post("/api/bookings/CX-FLOW-2/complete-provider")
        self.assertEqual(res1.status_code, 200)
        b1 = res1.json()
        self.assertEqual(b1["status"], "awaiting_completion_confirmation")
        self.assertTrue(b1["isCompletedByProvider"])
        self.assertFalse(b1["isCompletedByPatient"])
        self.assertEqual(self.store.providers["prov-1"]["is_available"], 0)
        self.assertEqual(len(self.store.notifications), 1)
        self.assertEqual(self.store.notifications[0]["user_id"], "usr-pat-1")

        # Step 2: Duplicate provider confirmation stays awaiting_completion_confirmation
        res_dup = self.client.post("/api/bookings/CX-FLOW-2/complete-provider")
        self.assertEqual(res_dup.status_code, 200)
        self.assertEqual(res_dup.json()["status"], "awaiting_completion_confirmation")
        self.assertEqual(self.store.providers["prov-1"]["is_available"], 0)

        # Step 3: Patient confirms -> transitions to completed & frees provider
        res2 = self.client.post("/api/bookings/CX-FLOW-2/complete-patient")
        self.assertEqual(res2.status_code, 200)
        b2 = res2.json()
        self.assertEqual(b2["status"], "completed")
        self.assertTrue(b2["isCompletedByProvider"])
        self.assertTrue(b2["isCompletedByPatient"])
        self.assertEqual(self.store.providers["prov-1"]["is_available"], 1)

    def test_idempotent_when_already_completed_and_rejects_cancelled_or_missing(self):
        self.store.seed_visit("CX-DONE-1", status="completed")
        self.store.bookings["CX-DONE-1"]["is_completed_by_patient"] = 1
        self.store.bookings["CX-DONE-1"]["is_completed_by_provider"] = 1
        res_done = self.client.post("/api/bookings/CX-DONE-1/complete-patient")
        self.assertEqual(res_done.status_code, 200)
        self.assertEqual(res_done.json()["status"], "completed")

        self.store.seed_visit("CX-CAN-1", status="cancelled")
        res_cancelled = self.client.post("/api/bookings/CX-CAN-1/complete-patient")
        self.assertEqual(res_cancelled.status_code, 409)
        self.assertFalse(res_cancelled.json()["success"])

        res_missing = self.client.post("/api/bookings/CX-MISSING/complete-provider")
        self.assertEqual(res_missing.status_code, 404)
        self.assertFalse(res_missing.json()["success"])

    def test_status_patch_rejects_premature_completed_without_admin_override(self):
        self.store.seed_visit("CX-GUARD-1", status="in_progress")

        async def _fake_get_single(booking_id: str):
            row = self.store.bookings.get(booking_id)
            return booking_service.map_booking_row(dict(row)) if row else None

        with patch.object(booking_service, "get_single_booking", side_effect=_fake_get_single):
            # Missing both confirmations -> blocked with 409
            res_blocked = self.client.patch("/api/bookings/CX-GUARD-1/status", json={"status": "completed"})
            self.assertEqual(res_blocked.status_code, 409)
            self.assertFalse(res_blocked.json()["success"])
            self.assertEqual(self.store.bookings["CX-GUARD-1"]["status"], "in_progress")

            # After only patient confirms -> still blocked with 409
            self.client.post("/api/bookings/CX-GUARD-1/complete-patient")
            res_partial = self.client.patch("/api/bookings/CX-GUARD-1/status", json={"status": "completed"})
            self.assertEqual(res_partial.status_code, 409)
            self.assertTrue(res_partial.json()["isCompletedByPatient"])
            self.assertFalse(res_partial.json()["isCompletedByProvider"])

            # Admin override succeeds explicitly
            res_admin = self.client.patch(
                "/api/bookings/CX-GUARD-1/status",
                json={"status": "completed", "adminOverride": True},
            )
            self.assertEqual(res_admin.status_code, 200)
            self.assertEqual(res_admin.json()["status"], "completed")

    def test_safe_iso_appends_utc_z_for_naive_datetimes(self):
        naive_dt = datetime(2026, 12, 3, 15, 30, 5)
        self.assertEqual(dispatch_service._safe_iso(naive_dt), "2026-12-03T15:30:05Z")


if __name__ == "__main__":
    unittest.main()
