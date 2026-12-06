from contextlib import contextmanager
from datetime import datetime, timedelta
import json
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
from src.routes.dispatch import router as dispatch_router  # noqa: E402
from src.routes.workspace import router as workspace_router  # noqa: E402
from src.services import booking_service, catalog_service, dispatch_service  # noqa: E402


class _NoopCursor:
    rowcount = 0

    def execute(self, *_args, **_kwargs):
        return 0

    def fetchall(self):
        return []

    def fetchone(self):
        return None


class InMemoryOtpFeedbackStore:
    """In-memory MySQL store covering OTP visibility, dispatch summary, app feedback, and visit reviews."""

    def __init__(self):
        self.tick = 0
        self.users = {
            "usr-pat-1": {"uid": "usr-pat-1", "name": "Aarav Patient", "email": "aarav@example.com", "phone": "9999900001", "role": "patient"},
            "usr-pat-2": {"uid": "usr-pat-2", "name": "Other Patient", "email": "other@example.com", "phone": "9999900099", "role": "patient"},
            "usr-prov-1": {"uid": "usr-prov-1", "name": "Nurse Priya", "email": "priya@example.com", "phone": "9999900002", "role": "provider"},
            "usr-prov-2": {"uid": "usr-prov-2", "name": "Nurse Rohan", "email": "rohan@example.com", "phone": "9999900003", "role": "provider"},
        }
        self.patients = {
            "pat-1": {"id": "pat-1", "user_id": "usr-pat-1"},
            "pat-2": {"id": "pat-2", "user_id": "usr-pat-2"},
        }
        self.providers = {
            "prov-1": {
                "id": "prov-1",
                "user_id": "usr-prov-1",
                "title": "Senior Care RN",
                "avatar": "https://example.com/priya.png",
                "experience_years": 6,
                "qualifications": "B.Sc Nursing",
                "license_number": "RN-101",
                "is_available": 1,
                "average_rating": 4.8,
                "total_reviews": 12,
                "lat": 12.9716,
                "lng": 77.5946,
            },
            "prov-2": {
                "id": "prov-2",
                "user_id": "usr-prov-2",
                "title": "ICU Specialist RN",
                "avatar": "https://example.com/rohan.png",
                "experience_years": 4,
                "qualifications": "GNM",
                "license_number": "RN-202",
                "is_available": 1,
                "average_rating": 4.6,
                "total_reviews": 4,
                "lat": 12.9750,
                "lng": 77.5980,
            },
        }
        self.bookings = {}
        self.visit_dispatch_attempts = []
        self.booking_requests = []
        self.app_feedback = []
        self.visit_reviews = []
        self.provider_live_locations = {
            "prov-1": {"provider_id": "prov-1", "duty_status": "online_idle", "active_booking_id": None, "current_latitude": 12.9716, "current_longitude": 77.5946},
            "prov-2": {"provider_id": "prov-2", "duty_status": "online_idle", "active_booking_id": None, "current_latitude": 12.9750, "current_longitude": 77.5980},
        }

    def next_now(self) -> datetime:
        self.tick += 1
        return datetime(2026, 12, 4, 10, 0, self.tick % 60)

    def cursor(self):
        return _NoopCursor()

    def rollback(self):
        return None

    @contextmanager
    def transaction(self):
        yield self

    @contextmanager
    def connection(self):
        yield self

    def seed_booking(
        self,
        booking_id: str,
        *,
        status: str = "requested",
        patient_id: str = "pat-1",
        provider_id: str | None = None,
        assignment_mode: str = "AUTO",
        start_service_otp: str | None = None,
    ) -> None:
        self.bookings[booking_id] = {
            "id": booking_id,
            "patient_id": patient_id,
            "provider_id": provider_id,
            "provider_name": (self.users[self.providers[provider_id]["user_id"]]["name"] if provider_id else None),
            "service_id": "srv-iv",
            "service_name": "IV Drip Administration",
            "category": "clinical_procedures",
            "service_type": "Home Visit",
            "patient_name": "Aarav Patient",
            "patient_phone": "9999900001",
            "delivery_address": "12 MG Road, Bengaluru",
            "scheduled_date": "2026-12-04",
            "time_slot": "Immediate",
            "status": status,
            "subtotal": 699,
            "platform_fee": 49,
            "discount": 0,
            "total_amount": 748,
            "payment_method": "upi",
            "payment_status": "paid",
            "medical_notes": "",
            "assignment_mode": assignment_mode,
            "start_service_otp": start_service_otp,
            "current_eta_minutes": 15,
            "booking_items": json.dumps([{"serviceId": "srv-iv", "name": "IV Drip Administration", "quantity": 1}]),
            "vitals_recorded": None,
            "address_id": None,
            "is_completed_by_provider": 1 if status == "completed" else 0,
            "completed_by_provider_at": self.next_now() if status == "completed" else None,
            "is_completed_by_patient": 1 if status == "completed" else 0,
            "completed_by_patient_at": self.next_now() if status == "completed" else None,
            "created_at": datetime(2026, 12, 4, 9, 30, 0),
        }

    def query_one(self, _conn, sql: str, params=()):
        q = " ".join(sql.split())
        if q.startswith("SELECT * FROM bookings WHERE id = %s"):
            row = self.bookings.get(params[0])
            return dict(row) if row else None
        if q.startswith("SELECT provider_id FROM bookings WHERE id = %s"):
            row = self.bookings.get(params[0])
            return {"provider_id": row["provider_id"]} if row else None
        if "FROM visit_dispatch_attempts" in q and "WHERE vda.id = %s" in q:
            for a in self.visit_dispatch_attempts:
                if a["id"] == params[0]:
                    return {**a, "remaining_seconds": 18 if a["outcome"] == "pending" else 0}
            return None
        if "FROM visit_dispatch_attempts" in q and "WHERE visit_id = %s" in q:
            matches = [a for a in self.visit_dispatch_attempts if a["visit_id"] == params[0]]
            if not matches:
                return None
            matches.sort(key=lambda a: (a["outcome"] == "pending", a.get("pass_number", 1), a.get("attempt_number", 1)), reverse=True)
            top = matches[0]
            return {**top, "remaining_seconds": 18 if top["outcome"] == "pending" else 0}
        if q.startswith("SELECT p.id, p.title, p.avatar, u.name FROM providers p"):
            prov = self.providers.get(params[0])
            if not prov:
                return None
            u = self.users.get(prov["user_id"], {})
            return {"id": prov["id"], "title": prov["title"], "avatar": prov["avatar"], "name": u.get("name")}
        if q.startswith("SELECT p.*, u.name, u.phone FROM providers p"):
            prov = self.providers.get(params[0])
            if not prov:
                return None
            u = self.users.get(prov["user_id"], {})
            return {**prov, "name": u.get("name"), "phone": u.get("phone")}
        if q.startswith("SELECT id FROM bookings WHERE provider_id = %s AND id <> %s"):
            prov_id, booking_id = params
            for b in self.bookings.values():
                if b["provider_id"] == prov_id and b["id"] != booking_id and b["status"] in {"accepted", "enroute", "arrived", "in_progress"}:
                    return {"id": b["id"]}
            return None
        if q.startswith("SELECT uid, name, email, phone, role FROM users WHERE uid = %s"):
            u = self.users.get(params[0])
            return dict(u) if u else None
        if q.startswith("SELECT id FROM patients WHERE id = %s"):
            pat = self.patients.get(params[0])
            if pat and (pat["id"] == params[1] or pat["user_id"] == params[2]):
                return {"id": pat["id"]}
            return None
        if q.startswith("SELECT phone FROM users WHERE uid = %s"):
            u = self.users.get(params[0])
            return {"phone": u["phone"]} if u else None
        if q.startswith("SELECT id FROM visit_reviews WHERE booking_id = %s"):
            for r in self.visit_reviews:
                if r["booking_id"] == params[0]:
                    return {"id": r["id"]}
            return None
        if q.startswith("SELECT * FROM visit_reviews WHERE id = %s"):
            for r in self.visit_reviews:
                if r["id"] == params[0]:
                    return dict(r)
            return None
        if q.startswith("SELECT ROUND(AVG(rating), 2) AS avg_rating, COUNT(*) AS cnt FROM visit_reviews WHERE provider_id = %s"):
            revs = [r["rating"] for r in self.visit_reviews if r["provider_id"] == params[0]]
            if not revs:
                return {"avg_rating": None, "cnt": 0}
            return {"avg_rating": round(sum(revs) / len(revs), 2), "cnt": len(revs)}
        if q.startswith("SELECT id, user_id, user_role, rating, category, comment, app_version, created_at FROM app_feedback WHERE id = %s"):
            for fb in self.app_feedback:
                if fb["id"] == params[0]:
                    return dict(fb)
            return None
        if q.startswith("SELECT COUNT(*) AS total_count"):
            rows = self._filter_app_feedback(q, params)
            if not rows:
                return {"total_count": 0, "avg_rating": None, "patient_count": 0, "provider_count": 0}
            return {
                "total_count": len(rows),
                "avg_rating": round(sum(r["rating"] for r in rows) / len(rows), 2),
                "patient_count": sum(1 for r in rows if r["user_role"] == "patient"),
                "provider_count": sum(1 for r in rows if r["user_role"] == "provider"),
            }
        return None

    def _filter_app_feedback(self, sql: str, params=()):
        idx = 0
        role_val = None
        rating_val = None
        if "af.user_role = %s" in sql:
            role_val = params[idx]
            idx += 1
        if "af.rating = %s" in sql:
            rating_val = int(params[idx])
            idx += 1
        rows = list(self.app_feedback)
        if role_val is not None:
            rows = [r for r in rows if r["user_role"] == role_val]
        if rating_val is not None:
            rows = [r for r in rows if int(r["rating"]) == rating_val]
        rows.sort(key=lambda r: r["created_at"], reverse=True)
        return rows

    def query_all(self, _conn, sql: str, params=()):
        q = " ".join(sql.split())
        if "FROM visit_dispatch_attempts WHERE visit_id = %s AND outcome = 'declined'" in q:
            return [
                {"provider_id": a["provider_id"]}
                for a in self.visit_dispatch_attempts
                if a["visit_id"] == params[0] and a["outcome"] == "declined"
            ]
        if "FROM app_feedback af" in q:
            rows = self._filter_app_feedback(q, params)
            out = []
            for r in rows:
                u = self.users.get(r["user_id"], {})
                out.append({
                    **r,
                    "user_name": u.get("name"),
                    "user_email": u.get("email"),
                    "user_phone": u.get("phone"),
                })
            return out
        if "FROM visit_reviews WHERE booking_id IN" in q:
            bid_set = set(params)
            return [dict(r) for r in self.visit_reviews if r["booking_id"] in bid_set]
        if "FROM providers p LEFT JOIN users u ON p.user_id = u.uid" in q:
            out = []
            for pid in params:
                p = self.providers.get(pid)
                if p:
                    u = self.users.get(p["user_id"], {})
                    out.append({**p, "user_name": u.get("name"), "user_phone": u.get("phone")})
            return out
        if "SELECT p.id AS provider_id" in q and "FROM providers p WHERE p.id IN" in q:
            out = []
            for pid in params:
                p = self.providers.get(pid)
                if p:
                    revs = [r["rating"] for r in self.visit_reviews if r["provider_id"] == pid]
                    avg_val = round(sum(revs) / len(revs), 2) if revs else p.get("average_rating")
                    cnt_val = max(int(p.get("total_reviews") or 0), len(revs))
                    out.append({"provider_id": pid, "avg_rating": avg_val, "review_count": cnt_val})
            return out
        return []

    def execute_stmt(self, _conn, sql: str, params=()) -> int:
        q = " ".join(sql.split())
        now = self.next_now()
        if q.startswith("INSERT INTO app_feedback"):
            fb_id, user_id, user_role, rating, category, comment, app_version = params
            self.app_feedback.append(
                {
                    "id": fb_id,
                    "user_id": user_id,
                    "user_role": user_role,
                    "rating": rating,
                    "category": category,
                    "comment": comment,
                    "app_version": app_version,
                    "created_at": now,
                }
            )
            return 1
        if q.startswith("INSERT INTO visit_reviews"):
            rev_id, booking_id, patient_id, provider_id, rating, tags_json, review_text = params
            self.visit_reviews.append(
                {
                    "id": rev_id,
                    "booking_id": booking_id,
                    "patient_id": patient_id,
                    "provider_id": provider_id,
                    "rating": rating,
                    "tags": tags_json,
                    "review_text": review_text,
                    "created_at": now,
                }
            )
            return 1
        if q.startswith("UPDATE providers SET average_rating = %s, total_reviews = %s WHERE id = %s"):
            avg_rating, total_reviews, prov_id = params
            if prov_id in self.providers:
                self.providers[prov_id]["average_rating"] = avg_rating
                self.providers[prov_id]["total_reviews"] = total_reviews
            return 1
        if q.startswith("UPDATE providers SET is_available = 0 WHERE id = %s"):
            if params[0] in self.providers:
                self.providers[params[0]]["is_available"] = 0
            return 1
        if q.startswith("UPDATE bookings SET status = 'accepted'"):
            prov_id, prov_name, otp, booking_id = params
            b = self.bookings[booking_id]
            b["status"] = "accepted"
            b["provider_id"] = prov_id
            b["provider_name"] = prov_name
            if not b.get("start_service_otp"):
                b["start_service_otp"] = otp
            return 1
        if q.startswith("UPDATE bookings SET status = 'arrived'"):
            otp, booking_id = params
            b = self.bookings[booking_id]
            b["status"] = "arrived"
            b["current_eta_minutes"] = 0
            if not b.get("start_service_otp"):
                b["start_service_otp"] = otp
            return 1
        if q.startswith("UPDATE visit_dispatch_attempts SET outcome = 'accepted'"):
            for a in self.visit_dispatch_attempts:
                if a["id"] == params[0]:
                    a["outcome"] = "accepted"
                    a["responded_at"] = now
            return 1
        if q.startswith("UPDATE visit_dispatch_attempts SET outcome = 'timed_out'"):
            if params:
                for a in self.visit_dispatch_attempts:
                    if a["visit_id"] == params[0] and a["outcome"] == "pending":
                        a["outcome"] = "timed_out"
            return 1
        if q.startswith("UPDATE provider_live_locations SET duty_status = 'dispatched'"):
            booking_id, prov_id = params
            if prov_id in self.provider_live_locations:
                self.provider_live_locations[prov_id]["duty_status"] = "dispatched"
                self.provider_live_locations[prov_id]["active_booking_id"] = booking_id
            return 1
        return 0

    def run_parallel_queries(self, tasks, fallback_conn=None):
        conn = fallback_conn or self
        return {key: fn(conn) for key, fn in tasks.items()}


class OtpFeedbackReviewTests(unittest.TestCase):
    def setUp(self):
        self.store = InMemoryOtpFeedbackStore()
        self.patchers = [
            patch.object(catalog_service, "mysql_pool", self.store),
            patch.object(catalog_service, "query_one", side_effect=self.store.query_one),
            patch.object(catalog_service, "query_all", side_effect=self.store.query_all),
            patch.object(catalog_service, "execute_stmt", side_effect=self.store.execute_stmt),
            patch.object(catalog_service, "emit_realtime_event"),
            patch.object(booking_service, "mysql_pool", self.store),
            patch.object(booking_service, "query_one", side_effect=self.store.query_one),
            patch.object(booking_service, "execute_stmt", side_effect=self.store.execute_stmt),
            patch.object(booking_service, "emit_realtime_event"),
            patch.object(dispatch_service, "mysql_pool", self.store),
            patch.object(dispatch_service, "query_one", side_effect=self.store.query_one),
            patch.object(dispatch_service, "query_all", side_effect=self.store.query_all),
            patch.object(dispatch_service, "execute_stmt", side_effect=self.store.execute_stmt),
            patch.object(dispatch_service, "run_parallel_queries", side_effect=self.store.run_parallel_queries),
            patch.object(dispatch_service, "emit_realtime_event"),
            patch.object(dispatch_service, "maybe_sweep_expired_dispatches_sync"),
        ]
        for p in self.patchers:
            p.start()

        app = FastAPI()
        app.include_router(bookings_router)
        app.include_router(dispatch_router)
        app.include_router(workspace_router)
        self.client = TestClient(app)

    def tearDown(self):
        for p in reversed(self.patchers):
            p.stop()

    def test_otp_visibility_across_booking_lifecycle(self):
        self.store.seed_booking("CX-OTP-1", status="requested", start_service_otp="4921")

        # Pre-acceptance: OTP must be redacted
        r_req = self.client.get("/api/bookings/CX-OTP-1")
        self.assertEqual(r_req.status_code, 200)
        b_req = r_req.json()
        self.assertIsNone(b_req["start_otp"])
        self.assertIsNone(b_req["visit_otp"])
        self.assertIsNone(b_req["startServiceOtp"])

        # Provider accepts (with blank OTP initially -> generated & returned on accepted)
        self.store.bookings["CX-OTP-1"]["start_service_otp"] = ""
        self.store.visit_dispatch_attempts.append(
            {
                "id": "vda-otp-1",
                "visit_id": "CX-OTP-1",
                "provider_id": "prov-1",
                "attempt_number": 1,
                "pass_number": 1,
                "outcome": "pending",
                "expires_at": datetime.utcnow() + timedelta(seconds=20),
            }
        )
        r_acc = self.client.post("/api/bookings/CX-OTP-1/accept", json={"providerId": "prov-1"})
        self.assertEqual(r_acc.status_code, 200)
        b_acc = r_acc.json()
        generated_otp = b_acc["start_otp"]
        self.assertIsNotNone(generated_otp)
        self.assertEqual(len(generated_otp), 4)
        self.assertEqual(b_acc["visit_otp"], generated_otp)
        self.assertEqual(b_acc["startServiceOtp"], generated_otp)

        # Provider arrives -> OTP remains visible and persists if previously cleared
        self.store.bookings["CX-OTP-1"]["start_service_otp"] = ""
        r_arr = self.client.post("/api/bookings/CX-OTP-1/arrived")
        self.assertEqual(r_arr.status_code, 200)
        b_arr = r_arr.json()
        self.assertEqual(b_arr["status"], "arrived")
        self.assertIsNotNone(b_arr["start_otp"])
        self.assertEqual(b_arr["visit_otp"], b_arr["start_otp"])

        # In-progress & completed -> OTP must be hidden
        for hidden_status in ("in_progress", "completed"):
            self.store.bookings["CX-OTP-1"]["status"] = hidden_status
            r_hidden = self.client.get("/api/bookings/CX-OTP-1")
            self.assertEqual(r_hidden.status_code, 200)
            b_hidden = r_hidden.json()
            self.assertIsNone(b_hidden["start_otp"])
            self.assertIsNone(b_hidden["visit_otp"])
            self.assertIsNone(b_hidden["startServiceOtp"])

    def test_pending_dispatch_returns_provider_summary_and_excludes_declined(self):
        self.store.seed_booking("CX-DISP-1", status="requested", assignment_mode="AUTO")
        self.store.visit_dispatch_attempts.append(
            {
                "id": "vda-disp-1",
                "visit_id": "CX-DISP-1",
                "provider_id": "prov-1",
                "attempt_number": 1,
                "pass_number": 1,
                "outcome": "pending",
                "expires_at": datetime.utcnow() + timedelta(seconds=18),
            }
        )

        with patch("src.routes.dispatch.mysql_pool", self.store), patch(
            "src.routes.dispatch.query_one", side_effect=self.store.query_one
        ), patch("src.routes.dispatch.query_all", side_effect=self.store.query_all):
            r_pending = self.client.get("/api/v1/bookings/CX-DISP-1/request-status")
            self.assertEqual(r_pending.status_code, 200)
            d_pending = r_pending.json()
            self.assertEqual(d_pending["status"], "PENDING")
            self.assertEqual(d_pending["requestedProviderId"], "prov-1")
            self.assertEqual(d_pending["selectedProviderSummary"]["id"], "prov-1")
            self.assertEqual(d_pending["selectedProviderSummary"]["name"], "Nurse Priya")

            # After decline, request-status returns REJECTED & eligible query receives prov-1 in exclude_ids
            self.store.visit_dispatch_attempts[0]["outcome"] = "declined"
            r_rej = self.client.get("/api/v1/bookings/CX-DISP-1/request-status")
            self.assertEqual(r_rej.status_code, 200)
            self.assertEqual(r_rej.json()["status"], "REJECTED")

            with patch.object(
                dispatch_service,
                "query_eligible_providers_in_db",
                return_value={"providers": [{"id": "prov-2", "name": "Nurse Rohan"}], "total": 1},
            ) as mock_elig:
                r_elig = self.client.get("/api/v1/providers/eligible?bookingId=CX-DISP-1")
                self.assertEqual(r_elig.status_code, 200)
                _, kwargs = mock_elig.call_args
                exclude_arg = mock_elig.call_args.args[4] if len(mock_elig.call_args.args) >= 5 else kwargs.get("exclude_ids")
                self.assertIn("prov-1", exclude_arg)

    def test_app_feedback_submit_and_admin_filters(self):
        # Invalid rating -> 400
        bad = self.client.post(
            "/api/feedback/app",
            json={"userId": "usr-pat-1", "userRole": "patient", "rating": 7, "category": "Bug Report"},
        )
        self.assertEqual(bad.status_code, 400)

        # Invalid role -> 400
        bad_role = self.client.post(
            "/api/feedback/app",
            json={"userId": "usr-pat-1", "userRole": "admin", "rating": 5, "category": "Bug Report"},
        )
        self.assertEqual(bad_role.status_code, 400)

        # Patient 5-star & Provider 3-star feedback
        r1 = self.client.post(
            "/api/feedback/app",
            json={
                "userId": "usr-pat-1",
                "userRole": "patient",
                "rating": 5,
                "category": "App Experience",
                "comment": "Very clear OTP card",
            },
        )
        self.assertEqual(r1.status_code, 201)
        self.assertEqual(r1.json()["feedback"]["rating"], 5)

        r2 = self.client.post(
            "/api/v1/feedback/app",
            json={
                "userId": "usr-prov-1",
                "userRole": "provider",
                "rating": 3,
                "category": "Navigation",
                "comment": "Good flow",
            },
        )
        self.assertEqual(r2.status_code, 201)

        # Admin unfiltered
        r_all = self.client.get("/api/admin/feedback/app")
        self.assertEqual(r_all.status_code, 200)
        body_all = r_all.json()
        self.assertEqual(body_all["total"], 2)
        self.assertEqual(body_all["averageRating"], 4.0)
        self.assertEqual(body_all["byRole"], {"patient": 1, "provider": 1})

        # Admin filtered by role=provider & rating=3
        r_filt = self.client.get("/api/v1/admin/feedback/app?role=provider&rating=3")
        self.assertEqual(r_filt.status_code, 200)
        body_filt = r_filt.json()
        self.assertEqual(body_filt["total"], 1)
        self.assertEqual(body_filt["feedback"][0]["userRole"], "provider")

    def test_visit_review_validation_ownership_and_aggregation(self):
        # Missing booking -> 404
        r_404 = self.client.post(
            "/api/bookings/CX-MISSING/review",
            headers={"X-User-Id": "usr-pat-1"},
            json={"rating": 5, "tags": ["Punctual"]},
        )
        self.assertEqual(r_404.status_code, 404)

        # Non-completed booking -> 409
        self.store.seed_booking("CX-REV-1", status="in_progress", patient_id="pat-1", provider_id="prov-1")
        r_early = self.client.post(
            "/api/bookings/CX-REV-1/review",
            headers={"X-User-Id": "usr-pat-1"},
            json={"rating": 5, "tags": ["Punctual"]},
        )
        self.assertEqual(r_early.status_code, 409)

        # Completed booking: wrong patient ownership -> 403
        self.store.bookings["CX-REV-1"]["status"] = "completed"
        r_403 = self.client.post(
            "/api/bookings/CX-REV-1/review",
            headers={"X-User-Id": "usr-pat-2"},
            json={"rating": 5},
        )
        self.assertEqual(r_403.status_code, 403)

        # Out-of-range rating -> 400
        r_400 = self.client.post(
            "/api/bookings/CX-REV-1/review",
            headers={"X-User-Id": "usr-pat-1"},
            json={"rating": 0},
        )
        self.assertEqual(r_400.status_code, 400)

        # Valid submission -> 201 + updates provider stats + enriches booking
        r_201 = self.client.post(
            "/api/bookings/CX-REV-1/review",
            headers={"X-User-Id": "usr-pat-1"},
            json={"rating": 5, "tags": ["Punctual", "Professional"], "reviewText": "Great care"},
        )
        self.assertEqual(r_201.status_code, 201)
        d_201 = r_201.json()
        self.assertTrue(d_201["success"])
        self.assertEqual(d_201["providerStats"]["averageRating"], 5.0)
        self.assertEqual(d_201["providerStats"]["totalReviews"], 1)
        self.assertTrue(d_201["booking"]["has_review"])
        self.assertTrue(d_201["booking"]["hasReview"])
        self.assertEqual(d_201["booking"]["review"]["rating"], 5)

        # Verify second completed visit averages provider rating cleanly ((5 + 3) / 2 = 4.0)
        self.store.seed_booking("CX-REV-2", status="completed", patient_id="pat-1", provider_id="prov-1")
        r_201_b = self.client.post(
            "/api/v1/bookings/CX-REV-2/review",
            headers={"X-User-Id": "usr-pat-1"},
            json={"rating": 3, "tags": ["Hygienic"]},
        )
        self.assertEqual(r_201_b.status_code, 201)
        self.assertEqual(self.store.providers["prov-1"]["average_rating"], 4.0)
        self.assertEqual(self.store.providers["prov-1"]["total_reviews"], 2)

        # Duplicate review -> 409
        r_dup = self.client.post(
            "/api/bookings/CX-REV-1/review",
            headers={"X-User-Id": "usr-pat-1"},
            json={"rating": 4},
        )
        self.assertEqual(r_dup.status_code, 409)


if __name__ == "__main__":
    unittest.main()
