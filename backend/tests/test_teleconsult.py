import unittest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from unittest.mock import patch

import os
import sys

BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from src.routes.teleconsult import router as teleconsult_router
from src.services import teleconsult_service


from contextlib import contextmanager

class InMemoryTeleconsultStore:
    def __init__(self):
        self.sessions = {}

    @contextmanager
    def connection(self):
        yield self

    @contextmanager
    def transaction(self):
        yield self

    def query_one(self, _conn, sql: str, params=()):
        q = " ".join(sql.split())
        if "FROM teleconsult_sessions" in q:
            if "id = %s" in q:
                s_id = params[0]
                if s_id in self.sessions:
                    return dict(self.sessions[s_id])
            elif "booking_id = %s" in q:
                b_id = params[0]
                for s in self.sessions.values():
                    if s.get("booking_id") == b_id:
                        return dict(s)
        if "FROM providers" in q:
            return {"id": "prov-doc-1"}
        return None

    def execute_stmt(self, _conn, sql: str, params=()) -> int:
        q = " ".join(sql.split())
        if q.startswith("INSERT INTO teleconsult_sessions"):
            sid, b_id, doc_id, channel = params
            self.sessions[sid] = {
                "id": sid,
                "booking_id": b_id,
                "supervising_doctor_id": doc_id,
                "channel_name": channel,
                "status": "waiting_for_doctor",
                "clinical_directives": None,
                "started_at": None,
                "ended_at": None,
            }
            return 1
        if "UPDATE teleconsult_sessions" in q:
            if "status = 'live'" in q:
                now, sid = params
                if sid in self.sessions:
                    self.sessions[sid]["status"] = "live"
                    self.sessions[sid]["started_at"] = now
                return 1
            if "status = 'completed'" in q:
                now, directives, sid = params
                if sid in self.sessions:
                    self.sessions[sid]["status"] = "completed"
                    self.sessions[sid]["ended_at"] = now
                    self.sessions[sid]["clinical_directives"] = directives
                return 1
        if "UPDATE bookings" in q:
            return 1
        return 0


from src import database

class TeleconsultTestCase(unittest.TestCase):
    def setUp(self):
        self.store = InMemoryTeleconsultStore()
        self.patchers = [
            patch.object(teleconsult_service, "mysql_pool", self.store),
            patch.object(teleconsult_service, "query_one", side_effect=self.store.query_one),
            patch.object(teleconsult_service, "execute_stmt", side_effect=self.store.execute_stmt),
        ]
        for p in self.patchers:
            p.start()

        app = FastAPI()
        app.include_router(teleconsult_router)
        self.client = TestClient(app)

    def tearDown(self):
        for p in reversed(self.patchers):
            p.stop()

    def test_teleconsult_session_lifecycle(self):
        # 1. Create session
        res = self.client.post("/api/teleconsult/sessions", json={"bookingId": "CX-TELE-99"})
        if res.status_code != 200:
            print("ERROR RESPONSE:", res.json())
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertTrue(data["success"])
        session = data["session"]
        self.assertEqual(session["status"], "waiting_for_doctor")
        self.assertEqual(session["booking_id"], "CX-TELE-99")
        sid = session["id"]

        # 2. Start session
        res_start = self.client.patch(f"/api/teleconsult/sessions/{sid}/start")
        if res_start.status_code != 200:
            print("START ERROR RESPONSE:", res_start.json())
        self.assertEqual(res_start.status_code, 200)
        self.assertEqual(res_start.json()["session"]["status"], "live")

        # 3. Complete session
        res_comp = self.client.patch(
            f"/api/teleconsult/sessions/{sid}/complete",
            json={"clinicalDirectives": "Prescribed Amoxicillin 500mg and saline gargles."},
        )
        if res_comp.status_code != 200:
            print("COMPLETE ERROR RESPONSE:", res_comp.json())
        self.assertEqual(res_comp.status_code, 200)
        comp_data = res_comp.json()
        self.assertTrue(comp_data["success"])
        self.assertEqual(comp_data["session"]["status"], "completed")
        self.assertIn("Amoxicillin", comp_data["session"]["clinical_directives"])


if __name__ == "__main__":
    unittest.main()
