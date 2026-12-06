from __future__ import annotations

import base64
import hashlib
import math
import re
import secrets
import time
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple

from cryptography.fernet import Fernet
from fastapi import HTTPException

from src.config import ACTIVE_PROVIDER_BOOKING_STATUSES
from src.database import execute_stmt, mysql_pool, query_all, query_one, safe_json_parse
from src.services.admin_auth import (
    ADMIN_ROLES,
    AdminPrincipal,
    _get_jwt_secret,
    hash_password,
    write_admin_audit_log,
)
from src.services.admin_schema import ensure_admin_schema
from src.services.catalog_service import _extract_doctor_and_notes, _extract_file_url_and_name
from src.services.dispatch_service import dispatch_next_provider_for_visit_in_db
from src.services.realtime import emit_realtime_event

ACTIVE_STATUS_SET = {s.lower() for s in ACTIVE_PROVIDER_BOOKING_STATUSES}
NEEDS_ATTENTION_STATUSES = (
    "requested",
    "searching",
    "assigning",
    "awaiting_provider_approval",
    "reassigning",
    "provider_cancelled",
    "no_provider_available",
    "pending",
)
VALID_PROVIDER_VERIFICATION_STATUSES = {
    "unverified",
    "pending_review",
    "under_review",
    "approved",
    "rejected",
    "suspended",
}
VALID_USER_ACCOUNT_STATUSES = {"active", "suspended", "deactivated"}


def _iso_utc(val: Any) -> Optional[str]:
    if val is None:
        return None
    if isinstance(val, datetime):
        if val.tzinfo is None:
            return val.replace(tzinfo=timezone.utc).isoformat()
        return val.astimezone(timezone.utc).isoformat()
    if isinstance(val, date):
        return val.isoformat()
    return str(val)


def _num(val: Any, default: float = 0.0) -> float:
    if val is None:
        return default
    if isinstance(val, Decimal):
        return float(val)
    try:
        return float(val)
    except Exception:
        return default


def _fernet_cipher() -> Fernet:
    digest = hashlib.sha256(_get_jwt_secret().encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def _mask_account_number(raw: str) -> str:
    clean = re.sub(r"\s+", "", raw or "")
    if len(clean) <= 4:
        return f"XXXX{clean}"
    return f"{'X' * max(4, len(clean) - 4)}{clean[-4:]}"


def _pagination(page: int, limit: int, total: int) -> Dict[str, int]:
    total_pages = max(1, math.ceil(total / limit)) if total > 0 else 1
    return {
        "page": page,
        "limit": limit,
        "total": total,
        "totalPages": total_pages,
    }


def get_overview_metrics() -> Dict[str, Any]:
    ensure_admin_schema()
    with mysql_pool.connection() as conn:
        active_row = query_one(
            conn,
            """
            SELECT COUNT(*) AS cnt
            FROM bookings
            WHERE LOWER(status) NOT IN ('completed', 'cancelled');
            """,
        )
        stuck_row = query_one(
            conn,
            """
            SELECT COUNT(*) AS cnt
            FROM bookings
            WHERE LOWER(status) IN ('requested','searching','assigning','awaiting_provider_approval','reassigning','provider_cancelled','no_provider_available','pending');
            """,
        )
        kyc_row = query_one(
            conn,
            """
            SELECT COUNT(*) AS cnt
            FROM providers
            WHERE COALESCE(verification_status, 'pending_review') IN ('unverified','pending_review','under_review');
            """,
        )
        docs_row = query_one(
            conn,
            "SELECT COUNT(*) AS cnt FROM provider_documents WHERE status = 'pending_review';",
        )
        gmv_row = query_one(
            conn,
            """
            SELECT
              COALESCE(SUM(CASE WHEN LOWER(status) <> 'cancelled' THEN total_amount ELSE 0 END), 0) AS total_gmv,
              COALESCE(SUM(CASE WHEN DATE(created_at) = CURDATE() AND LOWER(status) <> 'cancelled' THEN total_amount ELSE 0 END), 0) AS today_gmv,
              COUNT(*) AS total_bookings
            FROM bookings;
            """,
        )
        users_row = query_one(
            conn,
            """
            SELECT
              SUM(CASE WHEN role = 'patient' THEN 1 ELSE 0 END) AS patient_count,
              SUM(CASE WHEN role = 'provider' THEN 1 ELSE 0 END) AS provider_count
            FROM users;
            """,
        )
        feedback_row = query_one(
            conn,
            "SELECT COUNT(*) AS low_ratings FROM visit_reviews WHERE rating <= 2;",
        )

        stuck_bookings = query_all(
            conn,
            """
            SELECT id, patient_name, service_name, status, assignment_mode, total_amount, created_at, delivery_address
            FROM bookings
            WHERE LOWER(status) IN ('requested','searching','assigning','awaiting_provider_approval','reassigning','provider_cancelled','no_provider_available','pending')
            ORDER BY created_at ASC
            LIMIT 6;
            """,
        )

        pending_providers = query_all(
            conn,
            """
            SELECT p.id, p.title, p.verification_status, p.created_at, u.name, u.email,
                   (SELECT COUNT(*) FROM provider_documents pd WHERE pd.provider_id = p.id AND pd.status = 'pending_review') AS pending_docs
            FROM providers p
            JOIN users u ON p.user_id = u.uid
            WHERE COALESCE(p.verification_status, 'pending_review') IN ('unverified','pending_review','under_review')
               OR EXISTS (SELECT 1 FROM provider_documents pd2 WHERE pd2.provider_id = p.id AND pd2.status = 'pending_review')
            ORDER BY p.created_at DESC
            LIMIT 6;
            """,
        )

    return {
        "kpis": {
            "activeVisits": int((active_row or {}).get("cnt") or 0),
            "needsAttentionVisits": int((stuck_row or {}).get("cnt") or 0),
            "pendingProviderKyc": int((kyc_row or {}).get("cnt") or 0),
            "pendingDocuments": int((docs_row or {}).get("cnt") or 0),
            "todayGmvInr": _num((gmv_row or {}).get("today_gmv")),
            "totalGmvInr": _num((gmv_row or {}).get("total_gmv")),
            "totalBookings": int((gmv_row or {}).get("total_bookings") or 0),
            "totalPatients": int((users_row or {}).get("patient_count") or 0),
            "totalProviders": int((users_row or {}).get("provider_count") or 0),
            "lowRatingAlerts": int((feedback_row or {}).get("low_ratings") or 0),
        },
        "actionQueue": {
            "stuckBookings": [
                {
                    "id": r["id"],
                    "patientName": r.get("patient_name") or "Patient",
                    "serviceName": r.get("service_name") or "Home Care Visit",
                    "status": r.get("status"),
                    "assignmentMode": r.get("assignment_mode") or "AUTO",
                    "totalAmount": _num(r.get("total_amount")),
                    "deliveryAddress": r.get("delivery_address") or "",
                    "createdAt": _iso_utc(r.get("created_at")),
                }
                for r in stuck_bookings
            ],
            "pendingProviders": [
                {
                    "id": r["id"],
                    "name": r.get("name") or "Clinician",
                    "email": r.get("email") or "",
                    "title": r.get("title") or "",
                    "verificationStatus": r.get("verification_status") or "pending_review",
                    "pendingDocs": int(r.get("pending_docs") or 0),
                    "createdAt": _iso_utc(r.get("created_at")),
                }
                for r in pending_providers
            ],
        },
    }


def list_providers_for_verification(
    *,
    status_filter: str = "all",
    search: str = "",
    page: int = 1,
    limit: int = 20,
) -> Dict[str, Any]:
    ensure_admin_schema()
    clauses: List[str] = []
    params: List[Any] = []

    norm_status = (status_filter or "all").strip().lower()
    if norm_status and norm_status != "all":
        if norm_status == "queue":
            clauses.append("COALESCE(p.verification_status, 'pending_review') IN ('unverified','pending_review','under_review')")
        elif norm_status in VALID_PROVIDER_VERIFICATION_STATUSES:
            clauses.append("COALESCE(p.verification_status, 'pending_review') = %s")
            params.append(norm_status)

    clean_search = (search or "").strip()
    if clean_search:
        like = f"%{clean_search}%"
        clauses.append("(u.name LIKE %s OR u.email LIKE %s OR u.phone LIKE %s OR p.id LIKE %s OR p.title LIKE %s)")
        params.extend([like, like, like, like, like])

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    offset = (page - 1) * limit

    with mysql_pool.connection() as conn:
        count_row = query_one(
            conn,
            f"""
            SELECT COUNT(*) AS cnt
            FROM providers p
            JOIN users u ON p.user_id = u.uid
            {where_sql};
            """,
            tuple(params),
        )
        total = int((count_row or {}).get("cnt") or 0)

        rows = query_all(
            conn,
            f"""
            SELECT p.id, p.user_id, p.title, p.avatar, p.experience_years, p.is_available,
                   p.current_location_name, p.hourly_rate, p.bio, p.average_rating, p.total_reviews,
                   p.verification_status, p.verified_by, p.verified_at, p.rejection_reason,
                   p.license_expires_at, p.commission_rate_pct, p.cash_credit_limit_paise, p.created_at,
                   u.name, u.email, u.phone, u.account_status,
                   pp.profession, pp.licence_number, pp.issuing_body, pp.qualifications
            FROM providers p
            JOIN users u ON p.user_id = u.uid
            LEFT JOIN provider_profiles pp ON pp.user_id = p.user_id
            {where_sql}
            ORDER BY
              CASE COALESCE(p.verification_status, 'pending_review')
                WHEN 'pending_review' THEN 0
                WHEN 'under_review' THEN 1
                WHEN 'unverified' THEN 2
                WHEN 'rejected' THEN 3
                WHEN 'suspended' THEN 4
                ELSE 5
              END ASC,
              p.created_at DESC
            LIMIT %s OFFSET %s;
            """,
            tuple(params) + (limit, offset),
        )

        prov_ids = [str(r["id"]) for r in rows]
        docs_by_prov: Dict[str, List[Dict[str, Any]]] = {}
        bank_by_prov: Dict[str, Dict[str, Any]] = {}
        logs_by_prov: Dict[str, List[Dict[str, Any]]] = {}
        skills_by_prov: Dict[str, List[Dict[str, Any]]] = {}

        if prov_ids:
            ph = ", ".join(["%s"] * len(prov_ids))
            doc_rows = query_all(
                conn,
                f"""
                SELECT id, provider_id, doc_type, file_name, uploaded_at, status,
                       rejection_reason, expiry_date, document_expiry_date, reviewed_by, reviewed_at, review_notes
                FROM provider_documents
                WHERE provider_id IN ({ph})
                ORDER BY uploaded_at DESC;
                """,
                tuple(prov_ids),
            )
            for d in doc_rows:
                docs_by_prov.setdefault(d["provider_id"], []).append(
                    {
                        "id": d["id"],
                        "docType": d["doc_type"],
                        "fileName": d["file_name"],
                        "uploadedAt": _iso_utc(d.get("uploaded_at")),
                        "status": d.get("status") or "pending_review",
                        "rejectionReason": d.get("rejection_reason"),
                        "documentExpiryDate": _iso_utc(d.get("document_expiry_date") or d.get("expiry_date")),
                        "reviewedBy": d.get("reviewed_by"),
                        "reviewedAt": _iso_utc(d.get("reviewed_at")),
                        "reviewNotes": d.get("review_notes"),
                    }
                )

            bank_rows = query_all(
                conn,
                f"""
                SELECT id, provider_id, account_holder_name, account_number_masked,
                       ifsc_code, upi_id, pan_number, penny_drop_status, verified_by, verified_at, created_at
                FROM provider_bank_accounts
                WHERE provider_id IN ({ph});
                """,
                tuple(prov_ids),
            )
            for b in bank_rows:
                bank_by_prov[b["provider_id"]] = {
                    "id": b["id"],
                    "accountHolderName": b["account_holder_name"],
                    "accountNumberMasked": b["account_number_masked"],
                    "ifscCode": b["ifsc_code"],
                    "upiId": b.get("upi_id") or "",
                    "panNumber": b["pan_number"],
                    "pennyDropStatus": b.get("penny_drop_status") or "pending",
                    "verifiedBy": b.get("verified_by"),
                    "verifiedAt": _iso_utc(b.get("verified_at")),
                }

            skill_rows = query_all(
                conn,
                f"""
                SELECT ps.provider_id, ps.skill_id, ps.proficiency_level, ps.is_verified, cs.skill_name
                FROM provider_skills ps
                JOIN clinical_skills cs ON ps.skill_id = cs.id
                WHERE ps.provider_id IN ({ph});
                """,
                tuple(prov_ids),
            )
            for s in skill_rows:
                skills_by_prov.setdefault(s["provider_id"], []).append(
                    {
                        "skillId": s["skill_id"],
                        "skillName": s["skill_name"],
                        "proficiencyLevel": s.get("proficiency_level") or "experienced",
                        "isVerified": bool(s.get("is_verified")),
                    }
                )

            log_rows = query_all(
                conn,
                f"""
                SELECT pvl.id, pvl.provider_id, pvl.document_id, pvl.previous_status, pvl.new_status,
                       pvl.actor_user_id, pvl.notes, pvl.created_at, u.name AS actor_name
                FROM provider_verification_logs pvl
                LEFT JOIN users u ON pvl.actor_user_id = u.uid
                WHERE pvl.provider_id IN ({ph})
                ORDER BY pvl.created_at DESC
                LIMIT 60;
                """,
                tuple(prov_ids),
            )
            for l in log_rows:
                logs_by_prov.setdefault(l["provider_id"], []).append(
                    {
                        "id": l["id"],
                        "documentId": l.get("document_id"),
                        "previousStatus": l.get("previous_status"),
                        "newStatus": l.get("new_status"),
                        "actorUserId": l.get("actor_user_id"),
                        "actorName": l.get("actor_name") or "Admin",
                        "notes": l.get("notes"),
                        "createdAt": _iso_utc(l.get("created_at")),
                    }
                )

    items = [
        {
            "id": r["id"],
            "userId": r["user_id"],
            "name": r.get("name") or "Clinician",
            "email": r.get("email") or "",
            "phone": r.get("phone") or "",
            "title": r.get("title") or "",
            "avatar": r.get("avatar") or "",
            "experienceYears": int(r.get("experience_years") or 1),
            "isAvailable": bool(r.get("is_available")),
            "currentLocationName": r.get("current_location_name") or "",
            "hourlyRate": int(r.get("hourly_rate") or 0),
            "bio": r.get("bio") or "",
            "averageRating": _num(r.get("average_rating"), 0.0) if r.get("average_rating") is not None else None,
            "totalReviews": int(r.get("total_reviews") or 0),
            "accountStatus": r.get("account_status") or "active",
            "verificationStatus": r.get("verification_status") or "pending_review",
            "verifiedBy": r.get("verified_by"),
            "verifiedAt": _iso_utc(r.get("verified_at")),
            "rejectionReason": r.get("rejection_reason"),
            "licenseExpiresAt": _iso_utc(r.get("license_expires_at")),
            "commissionRatePct": _num(r.get("commission_rate_pct"), 15.0),
            "cashCreditLimitInr": round(int(r.get("cash_credit_limit_paise") or 500000) / 100, 2),
            "profession": r.get("profession") or "nurse",
            "licenceNumber": r.get("licence_number") or "",
            "issuingBody": r.get("issuing_body") or "",
            "qualifications": r.get("qualifications") or "",
            "documents": docs_by_prov.get(r["id"], []),
            "bankAccount": bank_by_prov.get(r["id"]),
            "skills": skills_by_prov.get(r["id"], []),
            "verificationLogs": logs_by_prov.get(r["id"], []),
            "createdAt": _iso_utc(r.get("created_at")),
        }
        for r in rows
    ]

    return {
        "items": items,
        **_pagination(page, limit, total),
    }


def verify_provider_account(
    *,
    admin: AdminPrincipal,
    provider_id: str,
    verification_status: str,
    rejection_reason: Optional[str] = None,
    license_expires_at: Optional[str] = None,
    commission_rate_pct: Optional[float] = None,
    notes: Optional[str] = None,
) -> Dict[str, Any]:
    ensure_admin_schema()
    next_status = (verification_status or "").strip().lower()
    if next_status not in VALID_PROVIDER_VERIFICATION_STATUSES:
        raise HTTPException(status_code=400, detail="Invalid verificationStatus.")
    if next_status in {"rejected", "suspended"} and not (rejection_reason or notes or "").strip():
        raise HTTPException(status_code=400, detail="A rejection or suspension reason is required.")

    parsed_expiry: Optional[str] = None
    if license_expires_at:
        try:
            parsed_expiry = datetime.strptime(license_expires_at.strip()[:10], "%Y-%m-%d").date().isoformat()
        except ValueError:
            raise HTTPException(status_code=400, detail="licenseExpiresAt must be YYYY-MM-DD format.")

    with mysql_pool.transaction() as conn:
        prov = query_one(
            conn,
            "SELECT id, user_id, verification_status, is_available, license_expires_at, commission_rate_pct FROM providers WHERE id = %s LIMIT 1 FOR UPDATE;",
            (provider_id,),
        )
        if not prov:
            raise HTTPException(status_code=404, detail="Provider not found.")

        prev_status = str(prov.get("verification_status") or "pending_review")
        reason_val = (rejection_reason or notes or "").strip() or None
        is_avail = 0 if next_status in {"rejected", "suspended"} else (1 if next_status == "approved" else prov.get("is_available"))

        execute_stmt(
            conn,
            """
            UPDATE providers
            SET verification_status = %s,
                verified_by = %s,
                verified_at = CASE WHEN %s = 'approved' THEN NOW() ELSE verified_at END,
                rejection_reason = %s,
                license_expires_at = COALESCE(%s, license_expires_at),
                commission_rate_pct = COALESCE(%s, commission_rate_pct),
                is_available = %s
            WHERE id = %s;
            """,
            (
                next_status,
                admin.uid,
                next_status,
                reason_val if next_status in {"rejected", "suspended", "under_review"} else None,
                parsed_expiry,
                commission_rate_pct,
                is_avail,
                provider_id,
            ),
        )

        if next_status == "approved":
            execute_stmt(
                conn,
                "UPDATE provider_skills SET is_verified = 1, verified_at = COALESCE(verified_at, NOW()) WHERE provider_id = %s;",
                (provider_id,),
            )

        log_id = f"pvl-{int(time.time() * 1000)}-{secrets.token_hex(3)}"
        execute_stmt(
            conn,
            """
            INSERT INTO provider_verification_logs
              (id, provider_id, previous_status, new_status, actor_user_id, notes, created_at)
            VALUES (%s, %s, %s, %s, %s, %s, NOW());
            """,
            (log_id, provider_id, prev_status, next_status, admin.uid, reason_val or f"Status set to {next_status}"),
        )

        write_admin_audit_log(
            conn,
            admin=admin,
            action=f"PROVIDER_{next_status.upper()}",
            target_type="provider",
            target_id=provider_id,
            before_state={"verification_status": prev_status, "is_available": bool(prov.get("is_available"))},
            after_state={
                "verification_status": next_status,
                "is_available": bool(is_avail),
                "license_expires_at": parsed_expiry or _iso_utc(prov.get("license_expires_at")),
            },
            reason=reason_val,
        )

    return {
        "success": True,
        "providerId": provider_id,
        "verificationStatus": next_status,
        "verifiedBy": admin.uid,
    }


def verify_provider_document_admin(
    *,
    admin: AdminPrincipal,
    provider_id: str,
    doc_id: str,
    status: str,
    rejection_reason: Optional[str] = None,
    document_expiry_date: Optional[str] = None,
    review_notes: Optional[str] = None,
) -> Dict[str, Any]:
    ensure_admin_schema()
    norm_status = (status or "").strip().lower()
    if norm_status not in {"verified", "rejected", "pending_review"}:
        raise HTTPException(status_code=400, detail="Invalid document status. Expected verified, rejected, or pending_review.")
    if norm_status == "rejected" and not (rejection_reason or review_notes or "").strip():
        raise HTTPException(status_code=400, detail="Rejection reason is required when rejecting a document.")

    parsed_expiry: Optional[str] = None
    if document_expiry_date:
        try:
            parsed_expiry = datetime.strptime(document_expiry_date.strip()[:10], "%Y-%m-%d").date().isoformat()
        except ValueError:
            raise HTTPException(status_code=400, detail="documentExpiryDate must be YYYY-MM-DD.")

    with mysql_pool.transaction() as conn:
        doc = query_one(
            conn,
            "SELECT id, provider_id, doc_type, status, rejection_reason FROM provider_documents WHERE id = %s AND provider_id = %s LIMIT 1 FOR UPDATE;",
            (doc_id, provider_id),
        )
        if not doc:
            raise HTTPException(status_code=404, detail="Provider document not found.")

        prev_status = str(doc.get("status") or "pending_review")
        reason_val = (rejection_reason or "").strip() or None
        notes_val = (review_notes or reason_val or "").strip() or None

        execute_stmt(
            conn,
            """
            UPDATE provider_documents
            SET status = %s,
                rejection_reason = %s,
                document_expiry_date = COALESCE(%s, document_expiry_date),
                expiry_date = COALESCE(%s, expiry_date),
                reviewed_by = %s,
                reviewed_at = NOW(),
                review_notes = %s
            WHERE id = %s;
            """,
            (norm_status, reason_val if norm_status == "rejected" else None, parsed_expiry, parsed_expiry, admin.uid, notes_val, doc_id),
        )

        log_id = f"pvl-{int(time.time() * 1000)}-{secrets.token_hex(3)}"
        execute_stmt(
            conn,
            """
            INSERT INTO provider_verification_logs
              (id, provider_id, document_id, previous_status, new_status, actor_user_id, notes, created_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, NOW());
            """,
            (log_id, provider_id, doc_id, prev_status, norm_status, admin.uid, notes_val),
        )

        write_admin_audit_log(
            conn,
            admin=admin,
            action=f"PROVIDER_DOC_{norm_status.upper()}",
            target_type="provider_document",
            target_id=doc_id,
            before_state={"status": prev_status, "provider_id": provider_id, "doc_type": doc.get("doc_type")},
            after_state={"status": norm_status, "document_expiry_date": parsed_expiry},
            reason=notes_val,
        )

    return {"success": True, "documentId": doc_id, "providerId": provider_id, "status": norm_status}


def upsert_and_verify_provider_bank(
    *,
    admin: AdminPrincipal,
    provider_id: str,
    account_holder_name: str,
    account_number: Optional[str] = None,
    ifsc_code: str,
    upi_id: Optional[str] = None,
    pan_number: str,
    penny_drop_status: str = "verified",
) -> Dict[str, Any]:
    ensure_admin_schema()
    holder = (account_holder_name or "").strip()
    ifsc = (ifsc_code or "").strip().upper()
    pan = (pan_number or "").strip().upper()
    pd_status = (penny_drop_status or "pending").strip().lower()

    if not holder or not ifsc or not pan:
        raise HTTPException(status_code=400, detail="Account holder name, IFSC code, and PAN number are required.")
    if not re.match(r"^[A-Z]{4}0[A-Z0-9]{6}$", ifsc):
        raise HTTPException(status_code=400, detail="Invalid IFSC code format (expected 11 chars like HDFC0001234).")
    if not re.match(r"^[A-Z]{5}[0-9]{4}[A-Z]$", pan):
        raise HTTPException(status_code=400, detail="Invalid PAN format (expected 10 chars like ABCDE1234F).")
    if pd_status not in {"pending", "verified", "failed"}:
        raise HTTPException(status_code=400, detail="Invalid pennyDropStatus.")

    with mysql_pool.transaction() as conn:
        prov = query_one(conn, "SELECT id FROM providers WHERE id = %s LIMIT 1;", (provider_id,))
        if not prov:
            raise HTTPException(status_code=404, detail="Provider not found.")

        existing = query_one(
            conn,
            "SELECT * FROM provider_bank_accounts WHERE provider_id = %s LIMIT 1 FOR UPDATE;",
            (provider_id,),
        )

        if account_number and account_number.strip():
            clean_acct = re.sub(r"\s+", "", account_number.strip())
            if len(clean_acct) < 6:
                raise HTTPException(status_code=400, detail="Bank account number is too short.")
            masked = _mask_account_number(clean_acct)
            encrypted = _fernet_cipher().encrypt(clean_acct.encode("utf-8")).decode("utf-8")
        elif existing:
            masked = str(existing["account_number_masked"])
            encrypted = existing.get("account_number_encrypted")
        else:
            raise HTTPException(status_code=400, detail="Bank account number is required for initial KYC.")

        bank_id = str(existing["id"]) if existing else f"bnk-{int(time.time() * 1000)}-{secrets.token_hex(3)}"
        if existing:
            execute_stmt(
                conn,
                """
                UPDATE provider_bank_accounts
                SET account_holder_name = %s,
                    account_number_masked = %s,
                    account_number_encrypted = %s,
                    ifsc_code = %s,
                    upi_id = %s,
                    pan_number = %s,
                    penny_drop_status = %s,
                    verified_by = CASE WHEN %s = 'verified' THEN %s ELSE verified_by END,
                    verified_at = CASE WHEN %s = 'verified' THEN NOW() ELSE verified_at END
                WHERE id = %s;
                """,
                (holder, masked, encrypted, ifsc, (upi_id or "").strip() or None, pan, pd_status, pd_status, admin.uid, pd_status, bank_id),
            )
        else:
            execute_stmt(
                conn,
                """
                INSERT INTO provider_bank_accounts
                  (id, provider_id, account_holder_name, account_number_masked, account_number_encrypted,
                   ifsc_code, upi_id, pan_number, penny_drop_status, verified_by, verified_at, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW());
                """,
                (
                    bank_id,
                    provider_id,
                    holder,
                    masked,
                    encrypted,
                    ifsc,
                    (upi_id or "").strip() or None,
                    pan,
                    pd_status,
                    admin.uid if pd_status == "verified" else None,
                    datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S") if pd_status == "verified" else None,
                ),
            )

        write_admin_audit_log(
            conn,
            admin=admin,
            action="PROVIDER_BANK_KYC_UPDATED",
            target_type="provider_bank_account",
            target_id=provider_id,
            before_state=(
                {
                    "ifsc_code": existing.get("ifsc_code"),
                    "pan_number": existing.get("pan_number"),
                    "penny_drop_status": existing.get("penny_drop_status"),
                }
                if existing
                else None
            ),
            after_state={
                "account_holder_name": holder,
                "account_number_masked": masked,
                "ifsc_code": ifsc,
                "pan_number": pan,
                "penny_drop_status": pd_status,
            },
        )

    return {
        "success": True,
        "bankAccount": {
            "id": bank_id,
            "providerId": provider_id,
            "accountHolderName": holder,
            "accountNumberMasked": masked,
            "ifscCode": ifsc,
            "upiId": (upi_id or "").strip(),
            "panNumber": pan,
            "pennyDropStatus": pd_status,
        },
    }


def list_admin_bookings(
    *,
    bucket: str = "all",
    search: str = "",
    page: int = 1,
    limit: int = 20,
) -> Dict[str, Any]:
    ensure_admin_schema()
    clauses: List[str] = []
    params: List[Any] = []

    norm_bucket = (bucket or "all").strip().lower()
    if norm_bucket == "needs_attention":
        clauses.append("LOWER(b.status) IN ('requested','searching','assigning','awaiting_provider_approval','reassigning','provider_cancelled','no_provider_available','pending')")
    elif norm_bucket == "active":
        clauses.append("LOWER(b.status) IN ('accepted','assigned','confirmed','enroute','en_route','on_the_way','arriving','arrived','in_progress','service_started','awaiting_completion_confirmation')")
    elif norm_bucket == "completed":
        clauses.append("LOWER(b.status) = 'completed'")
    elif norm_bucket == "cancelled":
        clauses.append("LOWER(b.status) = 'cancelled'")

    clean_search = (search or "").strip()
    if clean_search:
        like = f"%{clean_search}%"
        clauses.append(
            "(b.id LIKE %s OR b.patient_name LIKE %s OR b.patient_phone LIKE %s OR b.service_name LIKE %s OR COALESCE(b.provider_name, '') LIKE %s)"
        )
        params.extend([like, like, like, like, like])

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    offset = (page - 1) * limit

    with mysql_pool.connection() as conn:
        count_row = query_one(conn, f"SELECT COUNT(*) AS cnt FROM bookings b {where_sql};", tuple(params))
        total = int((count_row or {}).get("cnt") or 0)

        rows = query_all(
            conn,
            f"""
            SELECT b.*, u_prov.name AS live_provider_name, p.title AS provider_title,
                   (SELECT COUNT(*) FROM prescriptions rx WHERE rx.booking_id = b.id) AS rx_count
            FROM bookings b
            LEFT JOIN providers p ON b.provider_id = p.id
            LEFT JOIN users u_prov ON p.user_id = u_prov.uid
            {where_sql}
            ORDER BY b.created_at DESC
            LIMIT %s OFFSET %s;
            """,
            tuple(params) + (limit, offset),
        )

    items = [
        {
            "id": r["id"],
            "patientId": r.get("patient_id"),
            "patientName": r.get("patient_name") or "Patient",
            "patientPhone": r.get("patient_phone") or "",
            "providerId": r.get("provider_id"),
            "providerName": r.get("live_provider_name") or r.get("provider_name") or None,
            "providerTitle": r.get("provider_title") or None,
            "serviceName": r.get("service_name") or "Home Visit",
            "deliveryAddress": r.get("delivery_address") or "",
            "status": r.get("status") or "requested",
            "assignmentMode": r.get("assignment_mode") or "AUTO",
            "totalAmount": _num(r.get("total_amount")),
            "paymentMethod": r.get("payment_method") or "upi",
            "paymentStatus": r.get("payment_status") or "pending",
            "startServiceOtp": r.get("start_service_otp"),
            "isCompletedByPatient": bool(r.get("is_completed_by_patient")),
            "isCompletedByProvider": bool(r.get("is_completed_by_provider")),
            "rxCount": int(r.get("rx_count") or 0),
            "scheduledDate": _iso_utc(r.get("scheduled_date")),
            "timeSlot": r.get("time_slot") or "",
            "createdAt": _iso_utc(r.get("created_at")),
        }
        for r in rows
    ]

    return {"items": items, **_pagination(page, limit, total)}


def get_admin_booking_timeline(admin: AdminPrincipal, booking_id: str) -> Dict[str, Any]:
    ensure_admin_schema()
    with mysql_pool.transaction() as conn:
        b = query_one(
            conn,
            """
            SELECT b.*, u_prov.name AS live_provider_name, p.title AS provider_title, u_prov.phone AS provider_phone
            FROM bookings b
            LEFT JOIN providers p ON b.provider_id = p.id
            LEFT JOIN users u_prov ON p.user_id = u_prov.uid
            WHERE b.id = %s
            LIMIT 1;
            """,
            (booking_id,),
        )
        if not b:
            raise HTTPException(status_code=404, detail="Booking not found.")

        history = query_all(
            conn,
            """
            SELECT id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at
            FROM booking_status_history
            WHERE booking_id = %s
            ORDER BY created_at ASC, id ASC;
            """,
            (booking_id,),
        )
        attempts = query_all(
            conn,
            """
            SELECT vda.id, vda.provider_id, vda.attempt_number, vda.pass_number, vda.outcome,
                   vda.requested_at, vda.expires_at, vda.responded_at, u.name AS provider_name
            FROM visit_dispatch_attempts vda
            LEFT JOIN providers p ON vda.provider_id = p.id
            LEFT JOIN users u ON p.user_id = u.uid
            WHERE vda.visit_id = %s
            ORDER BY vda.pass_number ASC, vda.attempt_number ASC, vda.requested_at ASC;
            """,
            (booking_id,),
        )
        rx_rows = query_all(
            conn,
            """
            SELECT id, medication_name, dosage, frequency, instructions, duration_days, issued_at
            FROM prescriptions
            WHERE booking_id = %s
            ORDER BY issued_at DESC;
            """,
            (booking_id,),
        )
        vitals_rows = query_all(
            conn,
            """
            SELECT id, blood_pressure_sys, blood_pressure_dia, heart_rate, temperature_c, spo2, glucose_mg_dl, recorded_at
            FROM patient_vitals_history
            WHERE booking_id = %s
            ORDER BY recorded_at DESC;
            """,
            (booking_id,),
        )
        eligible_providers = query_all(
            conn,
            """
            SELECT p.id, u.name, p.title, p.is_available, p.verification_status, p.current_location_name
            FROM providers p
            JOIN users u ON p.user_id = u.uid
            WHERE COALESCE(p.verification_status, 'pending_review') = 'approved'
              AND COALESCE(u.account_status, 'active') = 'active'
            ORDER BY p.is_available DESC, u.name ASC
            LIMIT 50;
            """,
        )

        # Audit PHI read when viewing clinical booking details/Rx/vitals
        write_admin_audit_log(
            conn,
            admin=admin,
            action="PATIENT_PHI_VIEWED",
            target_type="booking",
            target_id=booking_id,
            after_state={"rx_count": len(rx_rows), "vitals_count": len(vitals_rows)},
            reason="Admin opened Visit Inspector Drawer",
        )

    prescriptions = []
    for r in rx_rows:
        doc, clean_notes = _extract_doctor_and_notes(r.get("instructions"))
        file_url, file_name, stripped_notes = _extract_file_url_and_name(clean_notes)
        prescriptions.append(
            {
                "id": r["id"],
                "medicationName": r.get("medication_name"),
                "doctor": doc,
                "dosage": r.get("dosage"),
                "frequency": r.get("frequency"),
                "instructions": stripped_notes or clean_notes,
                "fileUrl": file_url,
                "fileName": file_name,
                "issuedAt": _iso_utc(r.get("issued_at")),
            }
        )

    return {
        "booking": {
            "id": b["id"],
            "patientId": b.get("patient_id"),
            "patientName": b.get("patient_name") or "Patient",
            "patientPhone": b.get("patient_phone") or "",
            "deliveryAddress": b.get("delivery_address") or "",
            "providerId": b.get("provider_id"),
            "providerName": b.get("live_provider_name") or b.get("provider_name"),
            "providerTitle": b.get("provider_title"),
            "serviceName": b.get("service_name"),
            "status": b.get("status"),
            "assignmentMode": b.get("assignment_mode") or "AUTO",
            "totalAmount": _num(b.get("total_amount")),
            "subtotal": _num(b.get("subtotal")),
            "platformFee": _num(b.get("platform_fee")),
            "discount": _num(b.get("discount")),
            "paymentMethod": b.get("payment_method"),
            "paymentStatus": b.get("payment_status"),
            "medicalNotes": b.get("medical_notes") or "",
            "startServiceOtp": b.get("start_service_otp"),
            "isCompletedByPatient": bool(b.get("is_completed_by_patient")),
            "isCompletedByProvider": bool(b.get("is_completed_by_provider")),
            "cancelReason": b.get("cancel_reason"),
            "cancelledBy": b.get("cancelled_by"),
            "bookingItems": safe_json_parse(b.get("booking_items")) or [],
            "createdAt": _iso_utc(b.get("created_at")),
        },
        "statusHistory": [
            {
                "id": h["id"],
                "fromStatus": h.get("from_status"),
                "toStatus": h.get("to_status"),
                "changedByUserId": h.get("changed_by_user_id"),
                "changedByRole": h.get("changed_by_role"),
                "reasonNotes": h.get("reason_notes"),
                "createdAt": _iso_utc(h.get("created_at")),
            }
            for h in history
        ],
        "dispatchAttempts": [
            {
                "id": a["id"],
                "providerId": a.get("provider_id"),
                "providerName": a.get("provider_name") or a.get("provider_id"),
                "attemptNumber": int(a.get("attempt_number") or 1),
                "passNumber": int(a.get("pass_number") or 1),
                "outcome": a.get("outcome"),
                "requestedAt": _iso_utc(a.get("requested_at")),
                "respondedAt": _iso_utc(a.get("responded_at")),
            }
            for a in attempts
        ],
        "prescriptions": prescriptions,
        "vitalsHistory": [
            {
                "id": v["id"],
                "bpSystolic": v.get("blood_pressure_sys"),
                "bpDiastolic": v.get("blood_pressure_dia"),
                "heartRateBpm": v.get("heart_rate"),
                "temperatureCelsius": _num(v.get("temperature_c")) if v.get("temperature_c") is not None else None,
                "spo2Pct": v.get("spo2"),
                "bloodGlucoseMgdl": v.get("glucose_mg_dl"),
                "recordedAt": _iso_utc(v.get("recorded_at")),
            }
            for v in vitals_rows
        ],
        "eligibleProviders": [
            {
                "id": ep["id"],
                "name": ep["name"],
                "title": ep.get("title") or "",
                "isAvailable": bool(ep.get("is_available")),
                "location": ep.get("current_location_name") or "",
            }
            for ep in eligible_providers
        ],
    }


async def reassign_booking_provider_admin(
    *,
    admin: AdminPrincipal,
    booking_id: str,
    provider_id: Optional[str] = None,
    mode: str = "MANUAL",
    reason: str = "Admin operational reassignment",
) -> Dict[str, Any]:
    ensure_admin_schema()
    norm_mode = (mode or "MANUAL").strip().upper()
    if norm_mode not in {"AUTO", "MANUAL"}:
        raise HTTPException(status_code=400, detail="mode must be AUTO or MANUAL.")
    if norm_mode == "MANUAL" and not (provider_id or "").strip():
        raise HTTPException(status_code=400, detail="providerId is required for manual reassignment.")

    with mysql_pool.transaction() as conn:
        b = query_one(conn, "SELECT * FROM bookings WHERE id = %s LIMIT 1 FOR UPDATE;", (booking_id,))
        if not b:
            raise HTTPException(status_code=404, detail="Booking not found.")
        cur_status = str(b.get("status") or "").lower()
        if cur_status in {"completed", "cancelled"}:
            raise HTTPException(status_code=409, detail=f"Cannot reassign a {cur_status} booking.")

        prev_prov_id = b.get("provider_id")
        execute_stmt(
            conn,
            "UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = COALESCE(responded_at, NOW()) WHERE visit_id = %s AND outcome = 'pending';",
            (booking_id,),
        )
        execute_stmt(
            conn,
            "UPDATE booking_requests SET status = 'EXPIRED', responded_at = COALESCE(responded_at, NOW()) WHERE booking_id = %s AND status = 'PENDING';",
            (booking_id,),
        )

        if norm_mode == "MANUAL" and provider_id:
            prov = query_one(
                conn,
                """
                SELECT p.id, u.name, p.verification_status, u.account_status
                FROM providers p
                JOIN users u ON p.user_id = u.uid
                WHERE p.id = %s
                LIMIT 1;
                """,
                (provider_id,),
            )
            if not prov:
                raise HTTPException(status_code=404, detail="Target provider not found.")
            if (prov.get("verification_status") or "pending_review") != "approved" or (prov.get("account_status") or "active") != "active":
                raise HTTPException(status_code=409, detail="Target provider must be approved and active before assignment.")

            otp_val = b.get("start_service_otp") or str(1000 + secrets.randbelow(9000))
            execute_stmt(
                conn,
                """
                UPDATE bookings
                SET provider_id = %s,
                    provider_name = %s,
                    assignment_mode = 'MANUAL',
                    status = 'accepted',
                    start_service_otp = %s
                WHERE id = %s;
                """,
                (provider_id, prov.get("name"), otp_val, booking_id),
            )
            execute_stmt(
                conn,
                """
                INSERT INTO booking_status_history
                  (booking_id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at)
                VALUES (%s, %s, 'accepted', %s, 'admin', %s, NOW());
                """,
                (booking_id, cur_status, admin.uid, reason),
            )
            write_admin_audit_log(
                conn,
                admin=admin,
                action="BOOKING_REASSIGNED_DIRECT",
                target_type="booking",
                target_id=booking_id,
                before_state={"status": cur_status, "provider_id": prev_prov_id},
                after_state={"status": "accepted", "provider_id": provider_id, "provider_name": prov.get("name")},
                reason=reason,
            )
            emit_res = {
                "success": True,
                "bookingId": booking_id,
                "status": "accepted",
                "providerId": provider_id,
                "providerName": prov.get("name"),
            }
        else:
            execute_stmt(
                conn,
                """
                UPDATE bookings
                SET assignment_mode = 'AUTO',
                    status = 'requested',
                    provider_id = NULL,
                    provider_name = NULL
                WHERE id = %s;
                """,
                (booking_id,),
            )
            execute_stmt(
                conn,
                """
                INSERT INTO booking_status_history
                  (booking_id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at)
                VALUES (%s, %s, 'requested', %s, 'admin', %s, NOW());
                """,
                (booking_id, cur_status, admin.uid, reason),
            )
            write_admin_audit_log(
                conn,
                admin=admin,
                action="BOOKING_REASSIGNED_AUTO",
                target_type="booking",
                target_id=booking_id,
                before_state={"status": cur_status, "provider_id": prev_prov_id},
                after_state={"status": "requested", "assignment_mode": "AUTO"},
                reason=reason,
            )
            emit_res = None

    if norm_mode == "AUTO":
        dispatch_res = dispatch_next_provider_for_visit_in_db(booking_id, ignore_prior_timeouts=True)
        emit_realtime_event("booking_updated", bookingId=booking_id, status=dispatch_res.get("bookingStatus") or "requested")
        return {"success": True, "bookingId": booking_id, "dispatch": dispatch_res}

    emit_realtime_event("booking_updated", bookingId=booking_id, status="accepted", providerId=provider_id)
    return emit_res or {"success": True, "bookingId": booking_id}


async def override_booking_status_admin(
    *,
    admin: AdminPrincipal,
    booking_id: str,
    new_status: str,
    reason: str,
) -> Dict[str, Any]:
    ensure_admin_schema()
    clean_status = (new_status or "").strip().lower()
    clean_reason = (reason or "").strip()
    allowed_override_statuses = {
        "requested",
        "accepted",
        "enroute",
        "arrived",
        "in_progress",
        "completed",
        "cancelled",
    }
    if clean_status not in allowed_override_statuses:
        raise HTTPException(status_code=400, detail=f"Unsupported status '{clean_status}'.")
    if not clean_reason:
        raise HTTPException(status_code=400, detail="An administrative reason is mandatory for status overrides.")

    with mysql_pool.transaction() as conn:
        b = query_one(conn, "SELECT id, status, provider_id, patient_id FROM bookings WHERE id = %s LIMIT 1 FOR UPDATE;", (booking_id,))
        if not b:
            raise HTTPException(status_code=404, detail="Booking not found.")
        prev_status = str(b.get("status") or "")

        if clean_status == "cancelled":
            execute_stmt(
                conn,
                """
                UPDATE bookings
                SET status = 'cancelled',
                    cancelled_by = 'admin',
                    cancelled_at = NOW(),
                    cancel_reason = %s
                WHERE id = %s;
                """,
                (clean_reason, booking_id),
            )
            execute_stmt(
                conn,
                "UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = NOW() WHERE visit_id = %s AND outcome = 'pending';",
                (booking_id,),
            )
        elif clean_status == "completed":
            execute_stmt(
                conn,
                """
                UPDATE bookings
                SET status = 'completed',
                    is_completed_by_patient = 1,
                    is_completed_by_provider = 1,
                    completed_by_patient_at = COALESCE(completed_by_patient_at, NOW()),
                    completed_by_provider_at = COALESCE(completed_by_provider_at, NOW())
                WHERE id = %s;
                """,
                (booking_id,),
            )
        else:
            execute_stmt(
                conn,
                "UPDATE bookings SET status = %s WHERE id = %s;",
                (clean_status, booking_id),
            )

        execute_stmt(
            conn,
            """
            INSERT INTO booking_status_history
              (booking_id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at)
            VALUES (%s, %s, %s, %s, 'admin', %s, NOW());
            """,
            (booking_id, prev_status, clean_status, admin.uid, clean_reason),
        )

        write_admin_audit_log(
            conn,
            admin=admin,
            action="BOOKING_STATUS_OVERRIDDEN",
            target_type="booking",
            target_id=booking_id,
            before_state={"status": prev_status},
            after_state={"status": clean_status},
            reason=clean_reason,
        )

    emit_realtime_event("booking_updated", bookingId=booking_id, status=clean_status)
    return {"success": True, "bookingId": booking_id, "previousStatus": prev_status, "status": clean_status}


def list_admin_users(
    *,
    role_filter: str = "all",
    status_filter: str = "all",
    search: str = "",
    page: int = 1,
    limit: int = 20,
) -> Dict[str, Any]:
    ensure_admin_schema()
    clauses: List[str] = []
    params: List[Any] = []

    norm_role = (role_filter or "all").strip().lower()
    if norm_role in {"patient", "provider", "admin"}:
        clauses.append("u.role = %s")
        params.append(norm_role)

    norm_status = (status_filter or "all").strip().lower()
    if norm_status in VALID_USER_ACCOUNT_STATUSES:
        clauses.append("COALESCE(u.account_status, 'active') = %s")
        params.append(norm_status)

    clean_search = (search or "").strip()
    if clean_search:
        like = f"%{clean_search}%"
        clauses.append("(u.name LIKE %s OR u.email LIKE %s OR COALESCE(u.phone, '') LIKE %s OR u.uid LIKE %s)")
        params.extend([like, like, like, like])

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    offset = (page - 1) * limit

    with mysql_pool.connection() as conn:
        count_row = query_one(conn, f"SELECT COUNT(*) AS cnt FROM users u {where_sql};", tuple(params))
        total = int((count_row or {}).get("cnt") or 0)

        rows = query_all(
            conn,
            f"""
            SELECT u.uid, u.email, u.name, u.phone, u.role, u.admin_role, u.account_status,
                   u.is_2fa_enabled, u.suspended_reason, u.suspended_at, u.last_login_at, u.created_at,
                   p.id AS provider_id, p.verification_status, p.title AS provider_title,
                   (SELECT COUNT(*) FROM bookings b WHERE b.patient_id = u.uid OR b.patient_id IN (SELECT id FROM patients pt WHERE pt.user_id = u.uid)) AS patient_bookings_cnt,
                   (SELECT COUNT(*) FROM bookings b2 WHERE b2.provider_id = p.id) AS provider_bookings_cnt
            FROM users u
            LEFT JOIN providers p ON p.user_id = u.uid
            {where_sql}
            ORDER BY u.created_at DESC
            LIMIT %s OFFSET %s;
            """,
            tuple(params) + (limit, offset),
        )

    items = [
        {
            "uid": r["uid"],
            "name": r.get("name") or "",
            "email": r.get("email") or "",
            "phone": r.get("phone") or "",
            "role": r.get("role") or "patient",
            "adminRole": r.get("admin_role"),
            "accountStatus": r.get("account_status") or "active",
            "is2faEnabled": bool(r.get("is_2fa_enabled")),
            "suspendedReason": r.get("suspended_reason"),
            "suspendedAt": _iso_utc(r.get("suspended_at")),
            "lastLoginAt": _iso_utc(r.get("last_login_at")),
            "providerId": r.get("provider_id"),
            "providerVerificationStatus": r.get("verification_status"),
            "providerTitle": r.get("provider_title"),
            "bookingsCount": int(r.get("provider_bookings_cnt") or 0) if r.get("role") == "provider" else int(r.get("patient_bookings_cnt") or 0),
            "createdAt": _iso_utc(r.get("created_at")),
        }
        for r in rows
    ]

    return {"items": items, **_pagination(page, limit, total)}


def update_user_account_status(
    *,
    admin: AdminPrincipal,
    target_uid: str,
    account_status: str,
    reason: Optional[str] = None,
) -> Dict[str, Any]:
    ensure_admin_schema()
    next_status = (account_status or "").strip().lower()
    if next_status not in VALID_USER_ACCOUNT_STATUSES:
        raise HTTPException(status_code=400, detail="Invalid accountStatus.")
    if target_uid == admin.uid and next_status != "active":
        raise HTTPException(status_code=400, detail="You cannot suspend or deactivate your own active admin session.")
    if next_status in {"suspended", "deactivated"} and not (reason or "").strip():
        raise HTTPException(status_code=400, detail="A suspension or deactivation reason is required.")

    clean_reason = (reason or "").strip() or None

    with mysql_pool.transaction() as conn:
        user = query_one(conn, "SELECT uid, role, account_status FROM users WHERE uid = %s LIMIT 1 FOR UPDATE;", (target_uid,))
        if not user:
            raise HTTPException(status_code=404, detail="User not found.")
        prev_status = str(user.get("account_status") or "active")

        execute_stmt(
            conn,
            """
            UPDATE users
            SET account_status = %s,
                suspended_reason = %s,
                suspended_at = CASE WHEN %s IN ('suspended','deactivated') THEN NOW() ELSE NULL END
            WHERE uid = %s;
            """,
            (next_status, clean_reason if next_status != "active" else None, next_status, target_uid),
        )

        if user.get("role") == "provider" and next_status != "active":
            execute_stmt(
                conn,
                "UPDATE providers SET is_available = 0 WHERE user_id = %s;",
                (target_uid,),
            )

        write_admin_audit_log(
            conn,
            admin=admin,
            action=f"USER_ACCOUNT_{next_status.upper()}",
            target_type="user",
            target_id=target_uid,
            before_state={"account_status": prev_status},
            after_state={"account_status": next_status},
            reason=clean_reason,
        )

    return {"success": True, "uid": target_uid, "accountStatus": next_status}


def create_or_update_admin_staff(
    *,
    admin: AdminPrincipal,
    name: str,
    email: str,
    admin_role: str,
    password: Optional[str] = None,
) -> Dict[str, Any]:
    ensure_admin_schema()
    clean_name = (name or "").strip()
    clean_email = (email or "").strip().lower()
    clean_role = (admin_role or "").strip().lower()
    if not clean_name or not clean_email or "@" not in clean_email:
        raise HTTPException(status_code=400, detail="Valid staff name and email are required.")
    if clean_role not in ADMIN_ROLES:
        raise HTTPException(status_code=400, detail=f"Invalid adminRole. Allowed: {', '.join(ADMIN_ROLES)}")

    with mysql_pool.transaction() as conn:
        existing = query_one(conn, "SELECT uid, role, admin_role FROM users WHERE LOWER(email) = %s LIMIT 1;", (clean_email,))
        if existing:
            uid = str(existing["uid"])
            pw_clause = ""
            pw_params: Tuple[Any, ...] = ()
            if password and password.strip():
                pw_clause = ", password_hash = %s"
                pw_params = (hash_password(password.strip()),)
            execute_stmt(
                conn,
                f"UPDATE users SET name = %s, role = 'admin', admin_role = %s, account_status = 'active'{pw_clause} WHERE uid = %s;",
                (clean_name, clean_role) + pw_params + (uid,),
            )
            action = "ADMIN_STAFF_UPDATED"
        else:
            if not password or len(password.strip()) < 8:
                raise HTTPException(status_code=400, detail="Initial password (min 8 characters) is required for new staff.")
            uid = f"adm-{int(time.time() * 1000)}-{secrets.token_hex(3)}"
            pw_hash = hash_password(password.strip())
            execute_stmt(
                conn,
                """
                INSERT INTO users (uid, email, name, role, admin_role, account_status, password_hash, created_at)
                VALUES (%s, %s, %s, 'admin', %s, 'active', %s, NOW());
                """,
                (uid, clean_email, clean_name, clean_role, pw_hash),
            )
            action = "ADMIN_STAFF_CREATED"

        write_admin_audit_log(
            conn,
            admin=admin,
            action=action,
            target_type="user",
            target_id=uid,
            after_state={"email": clean_email, "admin_role": clean_role},
        )

    return {"success": True, "staff": {"uid": uid, "name": clean_name, "email": clean_email, "adminRole": clean_role}}


def list_admin_catalog(
    *,
    category: str = "all",
    search: str = "",
    page: int = 1,
    limit: int = 50,
) -> Dict[str, Any]:
    ensure_admin_schema()
    clauses: List[str] = []
    params: List[Any] = []

    if category and category.lower() != "all":
        clauses.append("sc.category_code = %s")
        params.append(category.strip())
    if search and search.strip():
        like = f"%{search.strip()}%"
        clauses.append("(s.name LIKE %s OR COALESCE(s.layman_title,'') LIKE %s OR s.id LIKE %s)")
        params.extend([like, like, like])

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    offset = (page - 1) * limit

    with mysql_pool.connection() as conn:
        count_row = query_one(
            conn,
            f"SELECT COUNT(*) AS cnt FROM service_pricing s JOIN service_categories sc ON s.category_id = sc.id {where_sql};",
            tuple(params),
        )
        total = int((count_row or {}).get("cnt") or 0)
        rows = query_all(
            conn,
            f"""
            SELECT s.*, sc.category_code, sc.sub_category_name
            FROM service_pricing s
            JOIN service_categories sc ON s.category_id = sc.id
            {where_sql}
            ORDER BY sc.id ASC, s.name ASC
            LIMIT %s OFFSET %s;
            """,
            tuple(params) + (limit, offset),
        )
        categories = query_all(conn, "SELECT id, category_code, sub_category_name, consumer_group_title FROM service_categories ORDER BY id ASC;")

    items = [
        {
            "id": r["id"],
            "categoryId": r["category_id"],
            "categoryCode": r.get("category_code"),
            "subCategoryName": r.get("sub_category_name"),
            "name": r["name"],
            "laymanTitle": r.get("layman_title") or r["name"],
            "price": int(r.get("price") or 0),
            "baseAmountLabel": r.get("base_amount_label") or "per visit",
            "duration": r.get("duration") or "45 mins",
            "serviceType": r.get("service_type") or "Home Visit",
            "description": r.get("description") or "",
            "requiresPrescription": bool(r.get("requires_prescription")),
            "popular": bool(r.get("popular")),
        }
        for r in rows
    ]
    return {
        "items": items,
        "categories": [
            {
                "id": c["id"],
                "categoryCode": c["category_code"],
                "subCategoryName": c["sub_category_name"],
                "consumerGroupTitle": c.get("consumer_group_title") or c["sub_category_name"],
            }
            for c in categories
        ],
        **_pagination(page, limit, total),
    }


def create_admin_service(admin: AdminPrincipal, payload: Dict[str, Any]) -> Dict[str, Any]:
    ensure_admin_schema()
    name = (payload.get("name") or payload.get("title") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Service name is required.")
    price = int(float(payload.get("price") or 0))
    if price < 0:
        raise HTTPException(status_code=400, detail="Price cannot be negative.")

    sid = (payload.get("id") or f"srv-{int(time.time() * 1000)}-{secrets.token_hex(2)}").strip()
    category_id = payload.get("categoryId")

    with mysql_pool.transaction() as conn:
        if not category_id:
            cat_code = (payload.get("category") or payload.get("categoryCode") or "").strip()
            cat_row = (
                query_one(conn, "SELECT id FROM service_categories WHERE category_code = %s LIMIT 1;", (cat_code,))
                if cat_code
                else None
            )
            if not cat_row:
                cat_row = query_one(conn, "SELECT id FROM service_categories ORDER BY id ASC LIMIT 1;")
            category_id = int(cat_row["id"]) if cat_row else 1

        execute_stmt(
            conn,
            """
            INSERT INTO service_pricing
              (id, category_id, name, layman_title, layman_subtitle, price, base_amount_label,
               duration, service_type, description, popular, requires_prescription)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s);
            """,
            (
                sid,
                int(category_id),
                name,
                (payload.get("laymanTitle") or name).strip(),
                (payload.get("laymanSubtitle") or "Home Visit").strip(),
                price,
                (payload.get("baseAmountLabel") or "per visit").strip(),
                (payload.get("duration") or "45 mins").strip(),
                (payload.get("serviceType") or "Home Visit").strip(),
                (payload.get("description") or "Clinical home care procedure.").strip(),
                1 if payload.get("popular") else 0,
                1 if payload.get("requiresPrescription") else 0,
            ),
        )
        write_admin_audit_log(
            conn,
            admin=admin,
            action="CATALOG_SERVICE_CREATED",
            target_type="service_pricing",
            target_id=sid,
            after_state={"name": name, "price": price, "category_id": category_id},
        )

    return {"success": True, "id": sid, "name": name, "price": price}


def update_admin_service(admin: AdminPrincipal, service_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    ensure_admin_schema()
    with mysql_pool.transaction() as conn:
        existing = query_one(conn, "SELECT * FROM service_pricing WHERE id = %s LIMIT 1 FOR UPDATE;", (service_id,))
        if not existing:
            raise HTTPException(status_code=404, detail="Service not found.")

        next_price = int(float(payload["price"])) if payload.get("price") is not None else int(existing["price"])
        if next_price < 0:
            raise HTTPException(status_code=400, detail="Price cannot be negative.")
        next_label = (payload.get("baseAmountLabel") or existing.get("base_amount_label") or "per visit").strip()
        next_duration = (payload.get("duration") or existing.get("duration") or "45 mins").strip()
        next_rx = 1 if payload.get("requiresPrescription") else (0 if "requiresPrescription" in payload else int(existing.get("requires_prescription") or 0))

        execute_stmt(
            conn,
            """
            UPDATE service_pricing
            SET price = %s,
                base_amount_label = %s,
                duration = %s,
                requires_prescription = %s
            WHERE id = %s;
            """,
            (next_price, next_label, next_duration, next_rx, service_id),
        )
        write_admin_audit_log(
            conn,
            admin=admin,
            action="CATALOG_SERVICE_UPDATED",
            target_type="service_pricing",
            target_id=service_id,
            before_state={
                "price": int(existing["price"]),
                "base_amount_label": existing.get("base_amount_label"),
                "duration": existing.get("duration"),
                "requires_prescription": bool(existing.get("requires_prescription")),
            },
            after_state={
                "price": next_price,
                "base_amount_label": next_label,
                "duration": next_duration,
                "requires_prescription": bool(next_rx),
            },
        )

    return {
        "success": True,
        "id": service_id,
        "price": next_price,
        "baseAmountLabel": next_label,
        "duration": next_duration,
        "requiresPrescription": bool(next_rx),
    }


def delete_admin_service(admin: AdminPrincipal, service_id: str) -> Dict[str, Any]:
    ensure_admin_schema()
    with mysql_pool.transaction() as conn:
        existing = query_one(conn, "SELECT id, name, price FROM service_pricing WHERE id = %s LIMIT 1 FOR UPDATE;", (service_id,))
        if not existing:
            raise HTTPException(status_code=404, detail="Service not found.")
        execute_stmt(conn, "DELETE FROM service_pricing WHERE id = %s;", (service_id,))
        write_admin_audit_log(
            conn,
            admin=admin,
            action="CATALOG_SERVICE_DELETED",
            target_type="service_pricing",
            target_id=service_id,
            before_state={"name": existing.get("name"), "price": int(existing.get("price") or 0)},
        )
    return {"success": True, "id": service_id, "deleted": True}


def list_admin_audit_logs(
    *,
    target_type: str = "all",
    action_filter: str = "",
    search: str = "",
    page: int = 1,
    limit: int = 30,
) -> Dict[str, Any]:
    ensure_admin_schema()
    clauses: List[str] = []
    params: List[Any] = []

    if target_type and target_type.lower() != "all":
        clauses.append("l.target_type = %s")
        params.append(target_type.strip())
    if action_filter and action_filter.strip():
        clauses.append("l.action LIKE %s")
        params.append(f"%{action_filter.strip()}%")
    if search and search.strip():
        like = f"%{search.strip()}%"
        clauses.append("(l.target_id LIKE %s OR l.action LIKE %s OR COALESCE(l.reason,'') LIKE %s OR COALESCE(u.email,'') LIKE %s OR COALESCE(u.name,'') LIKE %s)")
        params.extend([like, like, like, like, like])

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    offset = (page - 1) * limit

    with mysql_pool.connection() as conn:
        count_row = query_one(
            conn,
            f"SELECT COUNT(*) AS cnt FROM admin_audit_logs l LEFT JOIN users u ON l.actor_user_id = u.uid {where_sql};",
            tuple(params),
        )
        total = int((count_row or {}).get("cnt") or 0)
        rows = query_all(
            conn,
            f"""
            SELECT l.*, u.name AS actor_name, u.email AS actor_email
            FROM admin_audit_logs l
            LEFT JOIN users u ON l.actor_user_id = u.uid
            {where_sql}
            ORDER BY l.created_at DESC
            LIMIT %s OFFSET %s;
            """,
            tuple(params) + (limit, offset),
        )

    items = [
        {
            "id": r["id"],
            "actorUserId": r.get("actor_user_id"),
            "actorName": r.get("actor_name") or "System",
            "actorEmail": r.get("actor_email") or "",
            "actorRole": r.get("actor_role") or "system",
            "action": r.get("action"),
            "targetType": r.get("target_type"),
            "targetId": r.get("target_id"),
            "beforeState": safe_json_parse(r.get("before_state")),
            "afterState": safe_json_parse(r.get("after_state")),
            "reason": r.get("reason"),
            "ipAddress": r.get("ip_address"),
            "createdAt": _iso_utc(r.get("created_at")),
        }
        for r in rows
    ]

    return {"items": items, **_pagination(page, limit, total)}
