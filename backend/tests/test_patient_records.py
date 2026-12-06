from contextlib import contextmanager
from datetime import datetime
from decimal import Decimal
import os
import sys
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from src.routes.workspace import router as workspace_router  # noqa: E402
from src.services import catalog_service  # noqa: E402


class InMemoryPatientRecordsStore:
    """Stateful fake MySQL store exercising SQL paths for prescriptions and vitals history."""

    def __init__(self):
        self.tick = 0
        self.users = {
            "usr-pat-1": {"uid": "usr-pat-1", "name": "Aarav Sharma", "phone": "+919876543210"},
        }
        self.patients = {
            "pat-1": {"id": "pat-1", "user_id": "usr-pat-1", "patient_full_name": "Aarav Sharma"},
        }
        self.providers = {
            "prov-1": {"id": "prov-1", "user_id": "usr-prov-1"},
        }
        self.bookings = {}
        self.prescriptions = []
        self.vitals_history = [
            {
                "id": "vit-seed-1",
                "patient_id": "pat-1",
                "booking_id": "CX-SEED-1",
                "blood_pressure_sys": 122,
                "blood_pressure_dia": 80,
                "heart_rate": 74,
                "temperature_c": Decimal("37.0"),
                "spo2": 98,
                "glucose_mg_dl": 102,
                "notes": "Baseline stable vitals",
                "recorded_at": datetime(2026, 12, 2, 10, 15, 0),
            },
            {
                "id": "vit-seed-2",
                "patient_id": "pat-1",
                "booking_id": "CX-SEED-2",
                "blood_pressure_sys": 118,
                "blood_pressure_dia": 78,
                "heart_rate": 72,
                "temperature_c": Decimal("36.8"),
                "spo2": 99,
                "glucose_mg_dl": 98,
                "notes": "Follow-up visit normal",
                "recorded_at": datetime(2026, 12, 3, 9, 30, 0),
            },
        ]

    def next_now(self) -> datetime:
        self.tick += 1
        return datetime(2026, 12, 3, 16, 0, self.tick)

    @contextmanager
    def transaction(self):
        yield self

    @contextmanager
    def connection(self):
        yield self

    def query_one(self, _conn, sql: str, params=()):
        q = " ".join(sql.split())
        if q.startswith("SELECT id FROM patients WHERE id = %s OR user_id = %s"):
            pid, uid = params
            for pat in self.patients.values():
                if pat["id"] == pid or pat["user_id"] == uid:
                    return {"id": pat["id"]}
            return None
        if q.startswith("SELECT uid, name, phone FROM users WHERE uid = %s"):
            row = self.users.get(params[0])
            return dict(row) if row else None
        if q.startswith("SELECT id FROM bookings WHERE id = %s"):
            row = self.bookings.get(params[0])
            return {"id": row["id"]} if row else None
        if q.startswith("SELECT id FROM providers WHERE id = %s"):
            row = self.providers.get(params[0])
            return {"id": row["id"]} if row else None
        if "FROM prescriptions pr" in q and "WHERE pr.id = %s" in q:
            rx_id = params[0]
            for pr in self.prescriptions:
                if pr["id"] == rx_id:
                    return {**pr, "provider_name": None}
            return None
        return None

    def query_all(self, _conn, sql: str, params=()):
        q = " ".join(sql.split())
        if "FROM prescriptions pr" in q:
            pid, uid = params
            matched_patient_ids = {
                pat["id"]
                for pat in self.patients.values()
                if pat["id"] == pid or pat["user_id"] == uid
            }
            rows = [
                {**pr, "provider_name": None}
                for pr in self.prescriptions
                if pr["patient_id"] in matched_patient_ids
            ]
            rows.sort(key=lambda r: r["issued_at"], reverse=True)
            return rows
        if "FROM patient_vitals_history vh" in q:
            pid, uid = params
            matched_patient_ids = {
                pat["id"]
                for pat in self.patients.values()
                if pat["id"] == pid or pat["user_id"] == uid
            }
            rows = [
                dict(vh)
                for vh in self.vitals_history
                if vh["patient_id"] == pid or vh["patient_id"] in matched_patient_ids
            ]
            rows.sort(key=lambda r: r["recorded_at"], reverse=True)
            return rows
        return []

    def execute_stmt(self, _conn, sql: str, params=()) -> int:
        q = " ".join(sql.split())
        if q.startswith("INSERT INTO patients"):
            pat_id, uid, full_name, _phone = params
            self.patients[pat_id] = {
                "id": pat_id,
                "user_id": uid,
                "patient_full_name": full_name,
            }
            return 1
        if q.startswith("INSERT INTO prescriptions"):
            (
                rx_id,
                booking_id,
                patient_id,
                provider_id,
                medication_name,
                dosage,
                frequency,
                instructions,
                duration_days,
            ) = params
            self.prescriptions.append(
                {
                    "id": rx_id,
                    "booking_id": booking_id,
                    "patient_id": patient_id,
                    "provider_id": provider_id,
                    "medication_name": medication_name,
                    "dosage": dosage,
                    "frequency": frequency,
                    "instructions": instructions,
                    "duration_days": duration_days,
                    "issued_at": self.next_now(),
                }
            )
            return 1
        return 0


class PatientRecordsTests(unittest.TestCase):
    def setUp(self):
        self.store = InMemoryPatientRecordsStore()
        self.app = FastAPI()
        self.app.include_router(workspace_router)
        self.patches = [
            patch.object(catalog_service, "mysql_pool", self.store),
            patch.object(catalog_service, "query_one", self.store.query_one),
            patch.object(catalog_service, "query_all", self.store.query_all),
            patch.object(catalog_service, "execute_stmt", self.store.execute_stmt),
        ]
        for p in self.patches:
            p.start()
        self.client = TestClient(self.app)

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()

    def test_create_and_fetch_prescription_by_user_uid(self):
        # User without pre-existing patients row should still resolve via users table
        self.store.users["usr-pat-new"] = {
            "uid": "usr-pat-new",
            "name": "Meera Nair",
            "phone": "+919900112233",
        }
        post_res = self.client.post(
            "/api/patients/usr-pat-new/prescriptions",
            json={
                "medicationName": "Atorvastatin 10mg",
                "doctor": "Dr. Rajesh Sharma",
                "dosage": "10mg",
                "frequency": "Once nightly",
                "instructions": "Take after dinner",
                "durationDays": 30,
            },
        )
        self.assertEqual(post_res.status_code, 201)
        body = post_res.json()
        self.assertTrue(body["success"])
        rx = body["prescription"]
        self.assertEqual(rx["name"], "Atorvastatin 10mg")
        self.assertEqual(rx["medicationName"], "Atorvastatin 10mg")
        self.assertEqual(rx["doctor"], "Dr. Rajesh Sharma")
        self.assertEqual(rx["dosage"], "10mg")
        self.assertEqual(rx["frequency"], "Once nightly")
        self.assertEqual(rx["instructions"], "Take after dinner")
        self.assertEqual(rx["durationDays"], 30)
        self.assertTrue(rx["issuedAt"].endswith("Z"))
        self.assertEqual(rx["date"], "2026-12-03")

        get_res = self.client.get("/api/patients/usr-pat-new/prescriptions")
        self.assertEqual(get_res.status_code, 200)
        self.assertIn("no-store", get_res.headers.get("cache-control", ""))
        prescriptions = get_res.json()["prescriptions"]
        self.assertEqual(len(prescriptions), 1)
        self.assertEqual(prescriptions[0]["id"], rx["id"])
        self.assertEqual(prescriptions[0]["doctor"], "Dr. Rajesh Sharma")
        self.assertEqual(prescriptions[0]["instructions"], "Take after dinner")

    def test_create_prescription_requires_medication_name(self):
        res = self.client.post(
            "/api/patients/usr-pat-1/prescriptions",
            json={"doctor": "Dr. Rao"},
        )
        self.assertEqual(res.status_code, 400)
        self.assertFalse(res.json()["success"])

    def test_get_vitals_by_patient_and_query_param_serializes_decimal_and_utc(self):
        res_path = self.client.get("/api/patients/usr-pat-1/vitals")
        self.assertEqual(res_path.status_code, 200)
        self.assertIn("no-store", res_path.headers.get("cache-control", ""))
        vitals = res_path.json()["vitals"]
        self.assertEqual(len(vitals), 2)
        # Newest first
        latest = vitals[0]
        self.assertEqual(latest["id"], "vit-seed-2")
        self.assertEqual(latest["bloodPressure"], "118/78")
        self.assertEqual(latest["bloodPressureSys"], 118)
        self.assertEqual(latest["bloodPressureDia"], 78)
        self.assertEqual(latest["heartRate"], 72)
        self.assertEqual(latest["spO2"], 99)
        self.assertEqual(latest["temperatureC"], 36.8)
        self.assertEqual(latest["temperatureF"], 98.2)
        self.assertEqual(latest["glucoseMgDl"], 98)
        self.assertEqual(latest["recordedAt"], "2026-12-03T09:30:00Z")

        res_query = self.client.get("/api/vitals?patient_id=pat-1")
        self.assertEqual(res_query.status_code, 200)
        self.assertEqual(len(res_query.json()["vitals"]), 2)


if __name__ == "__main__":
    unittest.main()
