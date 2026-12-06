from contextlib import contextmanager
from datetime import datetime
from decimal import Decimal
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from fastapi.testclient import TestClient

BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from src.routes import workspace as workspace_routes  # noqa: E402
from src.services import booking_service, catalog_service, dispatch_service  # noqa: E402


class InMemoryCartAndRxStore:
    def __init__(self):
        self.tick = 0
        self.users = {
            "usr-pat-1": {"uid": "usr-pat-1", "name": "Aarav Sharma", "phone": "+919876543210", "role": "patient"},
            "usr-pat-2": {"uid": "usr-pat-2", "name": "Meera Nair", "phone": "+919876500000", "role": "patient"},
        }
        self.patients = {
            "pat-1": {"id": "pat-1", "user_id": "usr-pat-1", "patient_full_name": "Aarav Sharma"},
            "pat-2": {"id": "pat-2", "user_id": "usr-pat-2", "patient_full_name": "Meera Nair"},
        }
        self.categories = {
            "cat_nursing": {"id": "cat_nursing", "category_code": "injections"},
        }
        self.services = {
            "srv-inj-admin": {
                "id": "srv-inj-admin",
                "category_id": "cat_nursing",
                "name": "Injection Administration",
                "layman_title": "Home Injection Service",
                "layman_subtitle": "IV / IM / Subcutaneous",
                "price": Decimal("299.00"),
                "duration": "20 mins",
                "base_amount_label": "per visit",
            },
            "srv-iv-drip": {
                "id": "srv-iv-drip",
                "category_id": "cat_nursing",
                "name": "IV Drip Infusion",
                "layman_title": "IV Fluid Drip at Home",
                "layman_subtitle": "Hydration & Medication",
                "price": Decimal("599.00"),
                "duration": "45 mins",
                "base_amount_label": "per visit",
            },
        }
        self.cart_items = []
        self.prescriptions = []
        self.bookings = {}

    def next_now(self) -> datetime:
        self.tick += 1
        return datetime(2026, 12, 4, 10, 0, self.tick)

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
            for p in self.patients.values():
                if p["id"] == pid or p["user_id"] == uid:
                    return {"id": p["id"]}
            return None
        if q.startswith("SELECT uid, name, phone FROM users WHERE uid = %s"):
            u = self.users.get(params[0])
            return dict(u) if u else None
        if q.startswith("SELECT uid FROM users WHERE uid = %s"):
            u = self.users.get(params[0])
            return {"uid": u["uid"]} if u else None
        if q.startswith("SELECT id FROM service_pricing WHERE id = %s"):
            s = self.services.get(params[0])
            return {"id": s["id"]} if s else None
        if q.startswith("SELECT id FROM bookings WHERE id = %s"):
            b = self.bookings.get(params[0])
            return {"id": b["id"]} if b else None
        if q.startswith("SELECT id FROM providers WHERE id = %s"):
            return None
        if "FROM prescriptions pr" in q and "WHERE pr.id = %s" in q:
            rx_id = params[0]
            for pr in self.prescriptions:
                if pr["id"] == rx_id:
                    return {**pr, "provider_name": None}
            return None
        if "FROM cart_items" in q and "FOR UPDATE" in q:
            if len(params) == 3:
                uid, item_id, service_id = params
                for ci in self.cart_items:
                    if ci["user_id"] == uid and (ci["id"] == item_id or ci["service_id"] == service_id):
                        return {"id": ci["id"], "quantity": ci["quantity"]}
            else:
                item_id, service_id = params
                for ci in self.cart_items:
                    if ci["id"] == item_id or ci["service_id"] == service_id:
                        return {"id": ci["id"], "quantity": ci["quantity"]}
            return None
        if "FROM cart_items ci" in q and "WHERE ci.user_id = %s AND ci.service_id = %s" in q:
            uid, sid = params
            for ci in self.cart_items:
                if ci["user_id"] == uid and ci["service_id"] == sid:
                    return self._join_cart_row(ci)
            return None
        if "FROM cart_items ci" in q and "WHERE ci.id = %s" in q:
            cid = params[0]
            for ci in self.cart_items:
                if ci["id"] == cid:
                    return self._join_cart_row(ci)
            return None
        return None

    def _join_cart_row(self, ci):
        s = self.services[ci["service_id"]]
        cat = self.categories.get(s["category_id"], {})
        return {
            **ci,
            "service_name": s["name"],
            "layman_title": s["layman_title"],
            "layman_subtitle": s["layman_subtitle"],
            "price": s["price"],
            "duration": s["duration"],
            "base_amount_label": s["base_amount_label"],
            "category_code": cat.get("category_code"),
        }

    def query_all(self, _conn, sql: str, params=()):
        q = " ".join(sql.split())
        if "FROM cart_items ci" in q:
            uid = params[0]
            rows = [self._join_cart_row(ci) for ci in self.cart_items if ci["user_id"] == uid]
            rows.sort(key=lambda r: r["created_at"])
            return rows
        if "FROM prescriptions" in q and "WHERE booking_id IN" in q:
            bids = set(params)
            return [dict(pr) for pr in self.prescriptions if pr.get("booking_id") in bids]
        return []

    def execute_stmt(self, _conn, sql: str, params=()) -> int:
        q = " ".join(sql.split())
        if q.startswith("INSERT INTO users"):
            uid, _email, name, phone, role = params[:5] if len(params) >= 5 else (params[0], "", "Patient User", "", "patient")
            self.users[uid] = {"uid": uid, "name": name, "phone": phone, "role": role}
            return 1
        if q.startswith("INSERT INTO cart_items"):
            item_id, uid, sid, qty = params
            for ci in self.cart_items:
                if ci["user_id"] == uid and ci["service_id"] == sid:
                    ci["quantity"] += qty
                    return 1
            self.cart_items.append(
                {"id": item_id, "user_id": uid, "service_id": sid, "quantity": qty, "created_at": self.next_now()}
            )
            return 1
        if q.startswith("UPDATE cart_items SET quantity = %s WHERE id = %s"):
            new_qty, cid = params
            for ci in self.cart_items:
                if ci["id"] == cid:
                    ci["quantity"] = new_qty
                    return 1
            return 0
        if q.startswith("DELETE FROM cart_items WHERE user_id = %s AND (id = %s OR service_id = %s)"):
            uid, item_id, sid = params
            before = len(self.cart_items)
            self.cart_items = [
                ci for ci in self.cart_items
                if not (ci["user_id"] == uid and (ci["id"] == item_id or ci["service_id"] == sid))
            ]
            return before - len(self.cart_items)
        if q.startswith("DELETE FROM cart_items WHERE id = %s OR service_id = %s"):
            item_id, sid = params
            before = len(self.cart_items)
            self.cart_items = [ci for ci in self.cart_items if not (ci["id"] == item_id or ci["service_id"] == sid)]
            return before - len(self.cart_items)
        if q.startswith("DELETE FROM cart_items WHERE user_id = %s"):
            uid = params[0]
            before = len(self.cart_items)
            self.cart_items = [ci for ci in self.cart_items if ci["user_id"] != uid]
            return before - len(self.cart_items)
        if q.startswith("INSERT INTO prescriptions"):
            rx_id, booking_id, patient_id, provider_id, med_name, dosage, freq, instructions, duration_days = params
            self.prescriptions.append(
                {
                    "id": rx_id,
                    "booking_id": booking_id,
                    "patient_id": patient_id,
                    "provider_id": provider_id,
                    "medication_name": med_name,
                    "dosage": dosage,
                    "frequency": freq,
                    "instructions": instructions,
                    "duration_days": duration_days,
                    "issued_at": self.next_now(),
                }
            )
            return 1
        if q.startswith("UPDATE prescriptions SET booking_id = %s WHERE id = %s"):
            bid, rx_id = params
            for pr in self.prescriptions:
                if pr["id"] == rx_id:
                    pr["booking_id"] = bid
                    return 1
            return 0
        return 0


class CartAndRxUploadTests(unittest.TestCase):
    def setUp(self):
        self.store = InMemoryCartAndRxStore()
        self.temp_dir = tempfile.TemporaryDirectory()
        self.uploads_root = Path(self.temp_dir.name)
        self.rx_upload_dir = self.uploads_root / "prescriptions"
        self.rx_upload_dir.mkdir(parents=True, exist_ok=True)

        self.app = FastAPI()
        self.app.mount("/uploads", StaticFiles(directory=str(self.uploads_root)), name="uploads")
        self.app.include_router(workspace_routes.router)

        self.patches = [
            patch.object(workspace_routes, "UPLOAD_DIR", self.rx_upload_dir),
            patch.object(catalog_service, "mysql_pool", self.store),
            patch.object(catalog_service, "query_one", self.store.query_one),
            patch.object(catalog_service, "query_all", self.store.query_all),
            patch.object(catalog_service, "execute_stmt", self.store.execute_stmt),
            patch.object(dispatch_service, "query_all", self.store.query_all),
            patch.object(dispatch_service, "run_parallel_queries", self._fake_run_parallel_queries),
        ]
        for p in self.patches:
            p.start()
        self.client = TestClient(self.app)

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        self.temp_dir.cleanup()

    def _fake_run_parallel_queries(self, tasks, fallback_conn=None):
        return {name: fn(fallback_conn) for name, fn in tasks.items()}

    def test_upload_prescription_file_persists_record_and_serves_static_file(self):
        png_bytes = b"\x89PNG\r\n\x1a\n" + b"0" * 64
        res = self.client.post(
            "/api/prescriptions/upload",
            data={"patientId": "usr-pat-1", "medicationName": "Home Injection Service"},
            files={"file": ("doctor_rx.png", io.BytesIO(png_bytes), "image/png")},
        )
        self.assertEqual(res.status_code, 201)
        body = res.json()
        self.assertTrue(body["success"])
        self.assertEqual(body["fileName"], "doctor_rx.png")
        self.assertTrue(body["fileUrl"].startswith("/uploads/prescriptions/"))
        self.assertEqual(body["prescription"]["fileUrl"], body["fileUrl"])
        self.assertEqual(body["prescription"]["fileName"], "doctor_rx.png")

        # Verify uploaded file is retrievable over HTTP
        file_res = self.client.get(body["fileUrl"])
        self.assertEqual(file_res.status_code, 200)
        self.assertEqual(file_res.content, png_bytes)

        # Link prescription to booking and verify enrichment returns prescriptionUrl
        rx_id = body["prescription"]["id"]
        self.store.execute_stmt(
            self.store,
            "UPDATE prescriptions SET booking_id = %s WHERE id = %s;",
            ("CX-2026-9001", rx_id),
        )
        enriched = dispatch_service.batch_redact_and_enrich_bookings(
            self.store,
            [
                {
                    "id": "CX-2026-9001",
                    "patientId": "pat-1",
                    "status": "accepted",
                    "providerId": "prov-1",
                    "serviceName": "Home Injection Service",
                }
            ],
        )
        self.assertEqual(len(enriched), 1)
        self.assertEqual(enriched[0]["prescriptionUrl"], body["fileUrl"])
        self.assertEqual(enriched[0]["prescriptionFileName"], "doctor_rx.png")
        self.assertEqual(len(enriched[0]["prescriptions"]), 1)

    def test_upload_prescription_rejects_invalid_extension_and_oversized_file(self):
        bad_res = self.client.post(
            "/api/prescriptions/upload",
            data={"patientId": "usr-pat-1"},
            files={"file": ("malware.exe", io.BytesIO(b"MZ"), "application/octet-stream")},
        )
        self.assertEqual(bad_res.status_code, 400)
        self.assertFalse(bad_res.json()["success"])

        with patch.object(workspace_routes, "MAX_FILE_SIZE_BYTES", 32):
            big_res = self.client.post(
                "/api/prescriptions/upload",
                data={"patientId": "usr-pat-1"},
                files={"file": ("huge.pdf", io.BytesIO(b"%PDF-" + b"x" * 64), "application/pdf")},
            )
            self.assertEqual(big_res.status_code, 400)
            self.assertIn("exceeds", big_res.json()["error"].lower())

    def test_cart_crud_lifecycle_and_user_scoping(self):
        # User 1 adds service
        add1 = self.client.post(
            "/api/cart/items",
            json={"userId": "usr-pat-1", "serviceId": "srv-inj-admin", "quantity": 1},
        )
        self.assertEqual(add1.status_code, 201)
        item1 = add1.json()
        self.assertEqual(item1["serviceId"], "srv-inj-admin")
        self.assertEqual(item1["category"], "injections")
        self.assertEqual(item1["subtitle"], "IV / IM / Subcutaneous")
        self.assertEqual(item1["quantity"], 1)

        # User 2 adds same serviceId — must remain isolated
        add2 = self.client.post(
            "/api/cart/items",
            json={"userId": "usr-pat-2", "serviceId": "srv-inj-admin", "quantity": 2},
        )
        self.assertEqual(add2.status_code, 201)

        # User 1 increments quantity by serviceId with userId scope
        patch1 = self.client.patch(
            "/api/cart/items/srv-inj-admin",
            json={"delta": 2, "userId": "usr-pat-1"},
        )
        self.assertEqual(patch1.status_code, 200)
        self.assertEqual(patch1.json()["quantity"], 3)

        # Confirm User 2's quantity was untouched
        cart2 = self.client.get("/api/cart?userId=usr-pat-2").json()
        self.assertEqual(len(cart2), 1)
        self.assertEqual(cart2[0]["quantity"], 2)

        # User 1 removes item with userId scope
        del1 = self.client.delete("/api/cart/items/srv-inj-admin?userId=usr-pat-1")
        self.assertEqual(del1.status_code, 200)
        self.assertTrue(del1.json()["deleted"])
        self.assertEqual(self.client.get("/api/cart?userId=usr-pat-1").json(), [])
        self.assertEqual(len(self.client.get("/api/cart?userId=usr-pat-2").json()), 1)

        # Clear User 2 cart
        clr2 = self.client.delete("/api/cart?userId=usr-pat-2")
        self.assertEqual(clr2.status_code, 200)
        self.assertEqual(clr2.json()["deletedCount"], 1)
        self.assertEqual(self.client.get("/api/cart?userId=usr-pat-2").json(), [])


if __name__ == "__main__":
    unittest.main()
