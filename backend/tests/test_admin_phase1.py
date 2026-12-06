from contextlib import contextmanager
from datetime import datetime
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

from src.routes.admin import router as admin_router  # noqa: E402
from src.services import admin_auth, admin_service  # noqa: E402


class _NoopCursor:
    rowcount = 0

    def execute(self, *_args, **_kwargs):
        return 0

    def fetchall(self):
        return []

    def fetchone(self):
        return None


class InMemoryAdminStore:
    def __init__(self):
        self.users = {
            "usr-pat-1": {
                "uid": "usr-pat-1",
                "email": "patient1@example.com",
                "name": "Aarav Patient",
                "phone": "9999900001",
                "role": "patient",
                "admin_role": None,
                "account_status": "active",
                "password_hash": None,
                "totp_secret": None,
                "is_2fa_enabled": 0,
                "suspended_reason": None,
                "suspended_at": None,
                "last_login_at": None,
                "created_at": datetime(2026, 12, 1, 10, 0, 0),
            },
            "usr-prov-1": {
                "uid": "usr-prov-1",
                "email": "nurse1@example.com",
                "name": "Nurse Priya",
                "phone": "9999900002",
                "role": "provider",
                "admin_role": None,
                "account_status": "active",
                "password_hash": None,
                "totp_secret": None,
                "is_2fa_enabled": 0,
                "suspended_reason": None,
                "suspended_at": None,
                "last_login_at": None,
                "created_at": datetime(2026, 12, 1, 10, 0, 0),
            },
        }
        self.providers = {
            "prov-1": {
                "id": "prov-1",
                "user_id": "usr-prov-1",
                "title": "Senior Registered Nurse (RN)",
                "avatar": "",
                "experience_years": 5,
                "is_available": 1,
                "current_location_name": "Indiranagar",
                "hourly_rate": 650,
                "bio": "ICU and home infusion nurse",
                "average_rating": 4.9,
                "total_reviews": 18,
                "verification_status": "pending_review",
                "verified_by": None,
                "verified_at": None,
                "rejection_reason": None,
                "license_expires_at": None,
                "commission_rate_pct": 15.0,
                "cash_credit_limit_paise": 500000,
                "created_at": datetime(2026, 12, 1, 10, 0, 0),
            }
        }
        self.provider_profiles = {
            "usr-prov-1": {
                "user_id": "usr-prov-1",
                "profession": "nurse",
                "licence_number": "KNC-99812",
                "issuing_body": "Karnataka Nursing Council",
                "qualifications": "B.Sc Nursing",
            }
        }
        self.provider_documents = {
            "doc-1": {
                "id": "doc-1",
                "provider_id": "prov-1",
                "doc_type": "State Nursing Registration",
                "file_name": "knc_license_priya.pdf",
                "uploaded_at": datetime(2026, 12, 2, 9, 0, 0),
                "status": "pending_review",
                "rejection_reason": None,
                "expiry_date": None,
                "document_expiry_date": None,
                "reviewed_by": None,
                "reviewed_at": None,
                "review_notes": None,
            }
        }
        self.provider_bank_accounts = {}
        self.provider_verification_logs = []
        self.provider_skills = []
        self.bookings = {
            "CX-2026-1001": {
                "id": "CX-2026-1001",
                "patient_id": "usr-pat-1",
                "provider_id": None,
                "provider_name": None,
                "service_name": "IV Drip Setup",
                "patient_name": "Aarav Patient",
                "patient_phone": "9999900001",
                "delivery_address": "12 MG Road, Bengaluru",
                "status": "searching",
                "assignment_mode": "AUTO",
                "subtotal": 699,
                "platform_fee": 30,
                "discount": 0,
                "total_amount": 729,
                "payment_method": "upi",
                "payment_status": "paid",
                "medical_notes": "Prescribed saline drip",
                "start_service_otp": "4821",
                "is_completed_by_patient": 0,
                "is_completed_by_provider": 0,
                "booking_items": json.dumps([{"serviceId": "srv-iv", "title": "IV Drip Setup", "quantity": 1}]),
                "scheduled_date": "2026-12-06",
                "time_slot": "Immediate",
                "created_at": datetime(2026, 12, 6, 5, 0, 0),
            }
        }
        self.booking_status_history = []
        self.visit_dispatch_attempts = []
        self.prescriptions = [
            {
                "id": "rx-1",
                "booking_id": "CX-2026-1001",
                "medication_name": "Normal Saline 500ml",
                "dosage": "500ml",
                "frequency": "Once",
                "instructions": "Doctor: Dr. Mehta | File: /uploads/prescriptions/rx.pdf | Infuse slowly",
                "duration_days": 1,
                "issued_at": datetime(2026, 12, 6, 4, 50, 0),
            }
        ]
        self.patient_vitals_history = [
            {
                "id": "vit-1",
                "patient_id": "usr-pat-1",
                "booking_id": "CX-2026-1001",
                "blood_pressure_sys": 122,
                "blood_pressure_dia": 80,
                "heart_rate": 76,
                "temperature_c": 36.8,
                "spo2": 98,
                "glucose_mg_dl": 104,
                "recorded_at": datetime(2026, 12, 6, 5, 15, 0),
            }
        ]
        self.admin_audit_logs = []
        self.admin_permissions = {
            "super_admin": [("overview", "read"), ("providers", "read"), ("providers", "verify"), ("bookings", "read"), ("bookings", "write"), ("bookings", "override"), ("users", "read"), ("users", "write"), ("catalog", "read"), ("catalog", "write"), ("audit_logs", "read")],
            "support_agent": [("overview", "read"), ("bookings", "read"), ("users", "read")],
        }
        self.services = {
            "srv-iv": {
                "id": "srv-iv",
                "category_id": 1,
                "name": "IV Drip Setup",
                "layman_title": "IV Drip Setup",
                "price": 699,
                "base_amount_label": "per visit",
                "duration": "45 mins",
                "service_type": "Home Visit",
                "description": "IV setup",
                "requires_prescription": 1,
                "popular": 1,
            }
        }
        self.categories = {
            1: {"id": 1, "category_code": "clinical_procedures", "sub_category_name": "IV & Injections", "consumer_group_title": "Clinical Procedures"}
        }

    def cursor(self):
        return _NoopCursor()

    @contextmanager
    def connection(self):
        yield self

    @contextmanager
    def transaction(self):
        yield self

    def query_one(self, _conn, sql: str, params=()):
        q = " ".join(sql.split())
        if "COUNT(*) AS cnt FROM users WHERE role = 'admin'" in q:
            cnt = sum(1 for u in self.users.values() if u["role"] == "admin" and u["account_status"] == "active" and u["password_hash"])
            return {"cnt": cnt}
        if "SELECT uid FROM users WHERE role = 'admin' AND password_hash IS NOT NULL" in q:
            for u in self.users.values():
                if u["role"] == "admin" and u["password_hash"]:
                    return {"uid": u["uid"]}
            return None
        if "SELECT uid, role FROM users WHERE LOWER(email) = %s" in q:
            for u in self.users.values():
                if u["email"].lower() == str(params[0]).lower():
                    return dict(u)
            return None
        if ("FROM users WHERE LOWER(email) = %s AND role = 'admin'" in q) or (
            "WHERE (LOWER(email) = %s OR LOWER(name) = %s) AND role = 'admin'" in q
        ):
            ident = str(params[0]).lower()
            for u in self.users.values():
                if u["role"] == "admin" and (u["email"].lower() == ident or u["name"].lower() == ident):
                    return dict(u)
            return None
        if "FROM users WHERE uid = %s AND role = 'admin'" in q:
            u = self.users.get(params[0])
            return dict(u) if u and u["role"] == "admin" else None
        if "SELECT uid, email, name, role, admin_role, account_status, is_2fa_enabled FROM users WHERE uid = %s" in q:
            u = self.users.get(params[0])
            return dict(u) if u else None
        if "SELECT totp_secret FROM users WHERE uid = %s" in q:
            u = self.users.get(params[0])
            return {"totp_secret": u["totp_secret"]} if u else None
        if "FROM providers WHERE id = %s" in q:
            p = self.providers.get(params[0])
            return dict(p) if p else None
        if "FROM provider_documents WHERE id = %s AND provider_id = %s" in q:
            d = self.provider_documents.get(params[0])
            return dict(d) if d and d["provider_id"] == params[1] else None
        if "FROM provider_bank_accounts WHERE provider_id = %s" in q:
            return dict(self.provider_bank_accounts[params[0]]) if params[0] in self.provider_bank_accounts else None
        if "FROM bookings b LEFT JOIN providers p" in q and "WHERE b.id = %s" in q:
            b = self.bookings.get(params[0])
            return dict(b) if b else None
        if "SELECT * FROM bookings WHERE id = %s" in q or "SELECT id, status, provider_id, patient_id FROM bookings WHERE id = %s" in q:
            b = self.bookings.get(params[0])
            return dict(b) if b else None
        if "FROM providers p JOIN users u ON p.user_id = u.uid WHERE p.id = %s" in q:
            p = self.providers.get(params[0])
            if not p:
                return None
            u = self.users.get(p["user_id"], {})
            return {**p, "name": u.get("name"), "account_status": u.get("account_status")}
        if "SELECT uid, role, account_status FROM users WHERE uid = %s" in q:
            u = self.users.get(params[0])
            return dict(u) if u else None
        if "FROM users WHERE LOWER(email) = %s LIMIT 1" in q:
            for u in self.users.values():
                if u["email"].lower() == str(params[0]).lower():
                    return dict(u)
            return None
        if "COUNT(*) AS cnt FROM providers p" in q:
            return {"cnt": len(self.providers)}
        if "COUNT(*) AS cnt FROM bookings b" in q:
            return {"cnt": len(self.bookings)}
        if "COUNT(*) AS cnt FROM users u" in q:
            return {"cnt": len(self.users)}
        if "COUNT(*) AS cnt FROM admin_audit_logs l" in q:
            return {"cnt": len(self.admin_audit_logs)}
        if "COUNT(*) AS cnt FROM service_pricing" in q:
            return {"cnt": len(self.services)}
        if "SELECT * FROM service_pricing WHERE id = %s" in q:
            s = self.services.get(params[0])
            return dict(s) if s else None
        if "SELECT id, name, price FROM service_pricing WHERE id = %s" in q:
            s = self.services.get(params[0])
            return dict(s) if s else None
        return None

    def query_all(self, _conn, sql: str, params=()):
        q = " ".join(sql.split())
        if "SELECT resource, action FROM admin_permissions WHERE role_name = %s" in q:
            return [{"resource": r, "action": a} for (r, a) in self.admin_permissions.get(params[0], [])]
        if "FROM providers p JOIN users u ON p.user_id = u.uid LEFT JOIN provider_profiles" in q:
            out = []
            for p in self.providers.values():
                u = self.users[p["user_id"]]
                pp = self.provider_profiles.get(p["user_id"], {})
                out.append({**p, **u, **pp, "id": p["id"]})
            return out
        if "FROM provider_documents WHERE provider_id IN" in q:
            return [dict(d) for d in self.provider_documents.values() if d["provider_id"] in params]
        if "FROM provider_bank_accounts WHERE provider_id IN" in q:
            return [dict(b) for pid, b in self.provider_bank_accounts.items() if pid in params]
        if "FROM provider_skills" in q:
            return []
        if "FROM provider_verification_logs" in q:
            return [dict(l) for l in self.provider_verification_logs if l["provider_id"] in params]
        if "FROM bookings b LEFT JOIN providers p" in q:
            return [dict(b, live_provider_name=b.get("provider_name"), provider_title="", rx_count=1) for b in self.bookings.values()]
        if "FROM booking_status_history" in q:
            return [dict(h) for h in self.booking_status_history if h["booking_id"] == params[0]]
        if "FROM visit_dispatch_attempts" in q:
            return []
        if "FROM prescriptions WHERE booking_id = %s" in q:
            return [dict(rx) for rx in self.prescriptions if rx["booking_id"] == params[0]]
        if "FROM patient_vitals_history" in q:
            return [dict(v) for v in self.patient_vitals_history if v["booking_id"] == params[0]]
        if "WHERE COALESCE(p.verification_status, 'pending_review') = 'approved'" in q:
            return [
                {**p, "name": self.users[p["user_id"]]["name"]}
                for p in self.providers.values()
                if p["verification_status"] == "approved"
            ]
        if "FROM users u LEFT JOIN providers p" in q:
            return [
                {**u, "provider_id": None, "verification_status": None, "provider_title": None, "patient_bookings_cnt": 1, "provider_bookings_cnt": 0}
                for u in self.users.values()
            ]
        if "FROM admin_audit_logs l" in q:
            return [
                {**l, "actor_name": self.users.get(l["actor_user_id"], {}).get("name", "Admin"), "actor_email": self.users.get(l["actor_user_id"], {}).get("email", "")}
                for l in reversed(self.admin_audit_logs)
            ]
        if "FROM service_pricing s JOIN service_categories" in q:
            return [{**s, "category_code": "clinical_procedures", "sub_category_name": "IV & Injections"} for s in self.services.values()]
        if "FROM service_categories" in q:
            return list(self.categories.values())
        return []

    def execute_stmt(self, _conn, sql: str, params=()):
        q = " ".join(sql.split())
        if q.startswith("INSERT INTO users"):
            if "VALUES (%s, %s, %s, 'admin', 'super_admin'" in q:
                uid, email, name, pw_hash, totp_secret, is_2fa = params
                self.users[uid] = {
                    "uid": uid,
                    "email": email,
                    "name": name,
                    "phone": None,
                    "role": "admin",
                    "admin_role": "super_admin",
                    "account_status": "active",
                    "password_hash": pw_hash,
                    "totp_secret": totp_secret,
                    "is_2fa_enabled": is_2fa,
                    "suspended_reason": None,
                    "suspended_at": None,
                    "last_login_at": datetime.now(),
                    "created_at": datetime.now(),
                }
            else:
                uid, email, name, admin_role, pw_hash = params
                self.users[uid] = {
                    "uid": uid,
                    "email": email,
                    "name": name,
                    "phone": None,
                    "role": "admin",
                    "admin_role": admin_role,
                    "account_status": "active",
                    "password_hash": pw_hash,
                    "totp_secret": None,
                    "is_2fa_enabled": 0,
                    "suspended_reason": None,
                    "suspended_at": None,
                    "last_login_at": None,
                    "created_at": datetime.now(),
                }
            return 1
        if q.startswith("UPDATE users SET totp_secret = %s WHERE uid = %s"):
            self.users[params[1]]["totp_secret"] = params[0]
            return 1
        if q.startswith("UPDATE users SET is_2fa_enabled = 1 WHERE uid = %s"):
            self.users[params[0]]["is_2fa_enabled"] = 1
            return 1
        if q.startswith("UPDATE users SET account_status = %s"):
            next_status, reason, _s2, uid = params
            self.users[uid]["account_status"] = next_status
            self.users[uid]["suspended_reason"] = reason
            return 1
        if q.startswith("INSERT INTO admin_audit_logs"):
            log_id, actor_uid, actor_role, action, target_type, target_id, before_s, after_s, reason, ip, ua = params
            self.admin_audit_logs.append(
                {
                    "id": log_id,
                    "actor_user_id": actor_uid,
                    "actor_role": actor_role,
                    "action": action,
                    "target_type": target_type,
                    "target_id": target_id,
                    "before_state": before_s,
                    "after_state": after_s,
                    "reason": reason,
                    "ip_address": ip,
                    "user_agent": ua,
                    "created_at": datetime.now(),
                }
            )
            return 1
        if q.startswith("UPDATE providers SET verification_status = %s"):
            next_st, verified_by, _ns2, rej_reason, exp, comm, is_avail, pid = params
            p = self.providers[pid]
            p["verification_status"] = next_st
            p["verified_by"] = verified_by
            p["rejection_reason"] = rej_reason
            if exp:
                p["license_expires_at"] = exp
            if comm is not None:
                p["commission_rate_pct"] = comm
            p["is_available"] = is_avail
            return 1
        if q.startswith("UPDATE provider_documents SET status = %s"):
            st, rej, doc_exp, _exp2, rev_by, notes, doc_id = params
            d = self.provider_documents[doc_id]
            d["status"] = st
            d["rejection_reason"] = rej
            d["document_expiry_date"] = doc_exp
            d["reviewed_by"] = rev_by
            d["review_notes"] = notes
            return 1
        if q.startswith("INSERT INTO provider_verification_logs"):
            self.provider_verification_logs.append(
                {
                    "id": params[0],
                    "provider_id": params[1],
                    "document_id": params[2] if len(params) == 7 else None,
                    "previous_status": params[-4],
                    "new_status": params[-3],
                    "actor_user_id": params[-2],
                    "notes": params[-1],
                    "created_at": datetime.now(),
                }
            )
            return 1
        if q.startswith("INSERT INTO provider_bank_accounts"):
            bank_id, pid, holder, masked, enc, ifsc, upi, pan, pd_st, ver_by, ver_at = params
            self.provider_bank_accounts[pid] = {
                "id": bank_id,
                "provider_id": pid,
                "account_holder_name": holder,
                "account_number_masked": masked,
                "account_number_encrypted": enc,
                "ifsc_code": ifsc,
                "upi_id": upi,
                "pan_number": pan,
                "penny_drop_status": pd_st,
                "verified_by": ver_by,
                "verified_at": ver_at,
                "created_at": datetime.now(),
            }
            return 1
        if q.startswith("UPDATE bookings SET provider_id = %s"):
            pid, pname, otp, bid = params
            self.bookings[bid]["provider_id"] = pid
            self.bookings[bid]["provider_name"] = pname
            self.bookings[bid]["status"] = "accepted"
            self.bookings[bid]["start_service_otp"] = otp
            return 1
        if q.startswith("UPDATE bookings SET status = 'cancelled'"):
            reason, bid = params
            self.bookings[bid]["status"] = "cancelled"
            self.bookings[bid]["cancel_reason"] = reason
            return 1
        if q.startswith("UPDATE bookings SET status = %s"):
            st, bid = params
            self.bookings[bid]["status"] = st
            return 1
        if q.startswith("INSERT INTO booking_status_history"):
            if len(params) == 4:
                bid, fr, uid, notes = params
                to = "requested" if "'requested'" in q else "accepted"
            else:
                bid, fr, to, uid, notes = params
            self.booking_status_history.append(
                {
                    "id": len(self.booking_status_history) + 1,
                    "booking_id": bid,
                    "from_status": fr,
                    "to_status": to,
                    "changed_by_user_id": uid,
                    "changed_by_role": "admin",
                    "reason_notes": notes,
                    "created_at": datetime.now(),
                }
            )
            return 1
        if q.startswith("UPDATE providers SET is_available = 0 WHERE user_id = %s"):
            for p in self.providers.values():
                if p["user_id"] == params[0]:
                    p["is_available"] = 0
            return 1
        if q.startswith("INSERT INTO service_pricing"):
            sid, cid, name, ltitle, lsub, price, label, dur, stype, desc, pop, req_rx = params
            self.services[sid] = {
                "id": sid,
                "category_id": cid,
                "name": name,
                "layman_title": ltitle,
                "layman_subtitle": lsub,
                "price": price,
                "base_amount_label": label,
                "duration": dur,
                "service_type": stype,
                "description": desc,
                "popular": pop,
                "requires_prescription": req_rx,
            }
            return 1
        if q.startswith("UPDATE service_pricing"):
            price, label, dur, req_rx, sid = params
            self.services[sid]["price"] = price
            self.services[sid]["base_amount_label"] = label
            self.services[sid]["duration"] = dur
            self.services[sid]["requires_prescription"] = req_rx
            return 1
        if q.startswith("DELETE FROM service_pricing WHERE id = %s"):
            self.services.pop(params[0], None)
            return 1
        return 1


class AdminPhase1Tests(unittest.TestCase):
    def setUp(self):
        self.store = InMemoryAdminStore()
        app = FastAPI()
        app.include_router(admin_router)
        self.client = TestClient(app)

        self.patches = [
            patch.object(admin_auth, "ensure_admin_schema", lambda force=False: None),
            patch.object(admin_service, "ensure_admin_schema", lambda force=False: None),
            patch.object(admin_auth, "mysql_pool", self.store),
            patch.object(admin_service, "mysql_pool", self.store),
            patch.object(admin_auth, "query_one", self.store.query_one),
            patch.object(admin_auth, "query_all", self.store.query_all),
            patch.object(admin_auth, "execute_stmt", self.store.execute_stmt),
            patch.object(admin_service, "query_one", self.store.query_one),
            patch.object(admin_service, "query_all", self.store.query_all),
            patch.object(admin_service, "execute_stmt", self.store.execute_stmt),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()

    def test_bootstrap_2fa_rbac_kyc_bookings_and_audit_trail(self):
        # 1. Unauthenticated requests blocked
        self.assertEqual(self.client.get("/api/admin/providers/verification-queue").status_code, 401)

        # 2. Bootstrap status initially requires claim
        r_status = self.client.get("/api/admin/auth/bootstrap-status")
        self.assertEqual(r_status.status_code, 200)
        self.assertTrue(r_status.json()["bootstrapRequired"])

        # 3. Claim first Super Admin
        r_boot = self.client.post(
            "/api/admin/auth/bootstrap",
            json={"name": "Dr. Meera Board", "email": "admin@map2medic.com", "password": "StrongPassword!2026"},
        )
        self.assertEqual(r_boot.status_code, 201)
        token = r_boot.json()["accessToken"]
        headers = {"Authorization": f"Bearer {token}"}

        # Second bootstrap attempt rejected
        r_boot2 = self.client.post(
            "/api/admin/auth/bootstrap",
            json={"name": "Rogue", "email": "rogue@map2medic.com", "password": "Password123"},
        )
        self.assertEqual(r_boot2.status_code, 409)

        # 4. Enable TOTP 2FA and verify 2FA login challenge
        r_setup = self.client.post("/api/admin/auth/2fa/setup", headers=headers)
        self.assertEqual(r_setup.status_code, 200)
        secret = r_setup.json()["secret"]
        code = admin_auth._totp_at(secret, int(__import__("time").time() // 30))
        r_en = self.client.post("/api/admin/auth/2fa/enable", json={"code": code}, headers=headers)
        self.assertEqual(r_en.status_code, 200)

        r_login = self.client.post(
            "/api/admin/auth/login",
            json={"email": "admin@map2medic.com", "password": "StrongPassword!2026"},
        )
        self.assertEqual(r_login.status_code, 200)
        self.assertTrue(r_login.json()["requires2fa"])
        r_2fa = self.client.post(
            "/api/admin/auth/2fa/verify",
            json={"challengeToken": r_login.json()["challengeToken"], "code": code},
        )
        self.assertEqual(r_2fa.status_code, 200)
        self.assertIn("accessToken", r_2fa.json())

        # 5. Create support_agent staff and check RBAC denial on providers:verify
        r_staff = self.client.post(
            "/api/admin/staff",
            json={"name": "Support Sam", "email": "sam@map2medic.com", "adminRole": "support_agent", "password": "SupportPass!2026"},
            headers=headers,
        )
        self.assertEqual(r_staff.status_code, 200)
        r_sam_login = self.client.post(
            "/api/admin/auth/login",
            json={"username": "Support Sam", "password": "SupportPass!2026"},
        )
        self.assertEqual(r_sam_login.status_code, 200)
        self.assertFalse(r_sam_login.json()["requires2fa"])
        sam_headers = {"Authorization": f"Bearer {r_sam_login.json()['accessToken']}"}
        r_forbidden = self.client.post(
            "/api/admin/providers/prov-1/verify",
            json={"verificationStatus": "approved"},
            headers=sam_headers,
        )
        self.assertEqual(r_forbidden.status_code, 403)

        # 6. Verify document, Bank/PAN KYC, and approve provider as super_admin
        r_doc = self.client.patch(
            "/api/admin/providers/prov-1/documents/doc-1",
            json={"status": "verified", "documentExpiryDate": "2028-12-31", "reviewNotes": "Verified on KNC portal"},
            headers=headers,
        )
        self.assertEqual(r_doc.status_code, 200)

        r_bank = self.client.post(
            "/api/admin/providers/prov-1/verify-bank",
            json={
                "accountHolderName": "Priya Nair",
                "accountNumber": "987654321012",
                "ifscCode": "HDFC0001234",
                "upiId": "priya@okhdfcbank",
                "panNumber": "ABCDE1234F",
                "pennyDropStatus": "verified",
            },
            headers=headers,
        )
        self.assertEqual(r_bank.status_code, 200)
        self.assertEqual(r_bank.json()["bankAccount"]["accountNumberMasked"], "XXXXXXXX1012")

        r_prov = self.client.post(
            "/api/admin/providers/prov-1/verify",
            json={"verificationStatus": "approved", "licenseExpiresAt": "2028-12-31", "commissionRatePct": 15},
            headers=headers,
        )
        self.assertEqual(r_prov.status_code, 200)

        # 7. Visit Inspector (logs PHI read), Reassign, and Override Status
        r_tl = self.client.get("/api/admin/bookings/CX-2026-1001/timeline", headers=headers)
        self.assertEqual(r_tl.status_code, 200)
        self.assertEqual(len(r_tl.json()["prescriptions"]), 1)
        self.assertEqual(len(r_tl.json()["vitalsHistory"]), 1)
        self.assertEqual(r_tl.json()["vitalsHistory"][0]["bpSystolic"], 122)
        self.assertEqual(r_tl.json()["vitalsHistory"][0]["temperatureCelsius"], 36.8)

        r_reas = self.client.post(
            "/api/admin/bookings/CX-2026-1001/reassign",
            json={"providerId": "prov-1", "mode": "MANUAL", "reason": "Urgent nurse dispatch"},
            headers=headers,
        )
        self.assertEqual(r_reas.status_code, 200)
        self.assertEqual(self.store.bookings["CX-2026-1001"]["provider_id"], "prov-1")

        # 8. Override booking status with mandatory reason
        r_ov_fail = self.client.patch(
            "/api/admin/bookings/CX-2026-1001/override-status",
            json={"status": "in_progress", "reason": "   "},
            headers=headers,
        )
        self.assertEqual(r_ov_fail.status_code, 400)

        r_ov = self.client.patch(
            "/api/admin/bookings/CX-2026-1001/override-status",
            json={"status": "in_progress", "reason": "Provider started visit offline"},
            headers=headers,
        )
        self.assertEqual(r_ov.status_code, 200)
        self.assertEqual(self.store.bookings["CX-2026-1001"]["status"], "in_progress")

        # 9. Suspend & reactivate patient user account
        r_susp = self.client.patch(
            "/api/admin/users/usr-pat-1/status",
            json={"accountStatus": "suspended", "reason": "Repeated payment disputes"},
            headers=headers,
        )
        self.assertEqual(r_susp.status_code, 200)
        self.assertEqual(self.store.users["usr-pat-1"]["account_status"], "suspended")

        r_react = self.client.patch(
            "/api/admin/users/usr-pat-1/status",
            json={"accountStatus": "active", "reason": "Resolved with finance"},
            headers=headers,
        )
        self.assertEqual(r_react.status_code, 200)
        self.assertEqual(self.store.users["usr-pat-1"]["account_status"], "active")

        # 10. Catalog CRUD & Audit trail verification
        r_cat_list = self.client.get("/api/admin/catalog/services", headers=headers)
        self.assertEqual(r_cat_list.status_code, 200)
        self.assertGreaterEqual(len(r_cat_list.json()["items"]), 1)

        r_cat_add = self.client.post(
            "/api/admin/catalog/services",
            json={
                "name": "Home Nebulization",
                "categoryId": 1,
                "price": 399,
                "baseAmountLabel": "per session",
                "duration": "30 mins",
                "requiresPrescription": True,
            },
            headers=headers,
        )
        self.assertEqual(r_cat_add.status_code, 201)
        new_srv_id = r_cat_add.json()["id"]

        r_cat_upd = self.client.patch(
            f"/api/admin/catalog/services/{new_srv_id}",
            json={"price": 449, "baseAmountLabel": "per visit", "duration": "35 mins", "requiresPrescription": False},
            headers=headers,
        )
        self.assertEqual(r_cat_upd.status_code, 200)
        self.assertEqual(self.store.services[new_srv_id]["price"], 449)

        r_cat_del = self.client.delete(f"/api/admin/catalog/services/{new_srv_id}", headers=headers)
        self.assertEqual(r_cat_del.status_code, 200)
        self.assertNotIn(new_srv_id, self.store.services)

        # 11. Audit logs captured all actions including PHI view, KYC, override, user status, and catalog CRUD
        r_aud = self.client.get("/api/admin/audit-logs", headers=headers)
        self.assertEqual(r_aud.status_code, 200)
        actions = {item["action"] for item in r_aud.json()["items"]}
        self.assertIn("PATIENT_PHI_VIEWED", actions)
        self.assertIn("PROVIDER_BANK_KYC_UPDATED", actions)
        self.assertIn("PROVIDER_APPROVED", actions)
        self.assertIn("BOOKING_REASSIGNED_DIRECT", actions)
        self.assertIn("BOOKING_STATUS_OVERRIDDEN", actions)
        self.assertIn("USER_ACCOUNT_SUSPENDED", actions)
        self.assertIn("CATALOG_SERVICE_CREATED", actions)
        self.assertIn("CATALOG_SERVICE_UPDATED", actions)
        self.assertIn("CATALOG_SERVICE_DELETED", actions)


if __name__ == "__main__":
    unittest.main()
