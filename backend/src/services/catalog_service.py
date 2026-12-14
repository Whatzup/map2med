import json
import random
import re
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
import httpx
import pymysql

from src.database import execute_stmt, mysql_pool, query_all, query_one, run_parallel_queries
from src.services.dispatch_service import (
    PROVIDER_EXCLUSIVITY_SQL,
    map_booking_row,
    maybe_sweep_expired_dispatches_sync,
    process_expired_dispatches,
    query_eligible_providers_in_db,
    redact_and_enrich_booking,
)
from src.services.realtime import emit_realtime_event


def _base36_now() -> str:
    chars = "0123456789abcdefghijklmnopqrstuvwxyz"
    num = int(time.time() * 1000)
    out = []
    while num:
        num, rem = divmod(num, 36)
        out.append(chars[rem])
    return "".join(reversed(out)) or "0"


def get_all_categories() -> List[Dict[str, Any]]:
    with mysql_pool.connection() as conn:
        rows = query_all(conn, "SELECT * FROM service_categories ORDER BY id ASC;")
        return [
            {
                "id": c["id"],
                "categoryCode": c.get("category_code"),
                "subCategoryName": c.get("sub_category_name"),
                "consumerGroupTitle": c.get("consumer_group_title"),
                "consumerGroupSubtitle": c.get("consumer_group_subtitle"),
                "iconSlug": c.get("icon_slug"),
                "name": c.get("consumer_group_title"),
                "title": c.get("consumer_group_title"),
                "description": c.get("consumer_group_subtitle"),
            }
            for c in rows
        ]


def get_all_care_durations() -> List[Dict[str, Any]]:
    with mysql_pool.connection() as conn:
        rows = query_all(conn, "SELECT * FROM care_duration_plans ORDER BY sort_order ASC;")
        return [
            {
                "id": d["id"],
                "durationName": d.get("duration_name"),
                "laymanLabel": d.get("layman_label"),
                "useCaseBadge": d.get("use_case_badge"),
                "pricingMode": d.get("pricing_mode"),
                "surchargeInr": float(d.get("surcharge_inr") or 0),
                "discountPct": float(d.get("discount_pct") or 0),
                "billingDaysMultiplier": d.get("billing_days_multiplier"),
                "sortOrder": d.get("sort_order"),
                "isActive": bool(d.get("is_active")),
            }
            for d in rows
        ]


def get_all_services() -> List[Dict[str, Any]]:
    with mysql_pool.connection() as conn:
        rows = query_all(
            conn,
            """
            SELECT s.*, sc.category_code, sc.sub_category_name,
                   sc.consumer_group_title, sc.consumer_group_subtitle, sc.icon_slug
            FROM service_pricing s
            JOIN service_categories sc ON s.category_id = sc.id
            ORDER BY sc.id ASC, s.popular DESC;
            """,
        )
        includes_map: Dict[str, List[str]] = {}
        inc_rows = query_all(conn, "SELECT service_id, included_item FROM service_includes ORDER BY id ASC;")
        for ir in inc_rows:
            includes_map.setdefault(ir["service_id"], []).append(ir["included_item"])

        return [
            {
                "id": r["id"],
                "name": r["name"],
                "laymanTitle": r.get("layman_title") or r["name"],
                "laymanSubtitle": r.get("layman_subtitle") or r.get("sub_category_name"),
                "title": r.get("layman_title") or r["name"],
                "subtitle": r.get("layman_subtitle") or r.get("sub_category_name"),
                "price": float(r["price"]),
                "baseAmountLabel": r.get("base_amount_label"),
                "duration": r.get("duration"),
                "serviceType": r.get("service_type"),
                "description": r.get("description"),
                "categoryId": r.get("category_id"),
                "categoryCode": r.get("category_code"),
                "category": r.get("category_code"),
                "subCategoryName": r.get("sub_category_name"),
                "consumerGroupTitle": r.get("consumer_group_title"),
                "consumerGroupSubtitle": r.get("consumer_group_subtitle"),
                "iconSlug": r.get("icon_slug"),
                "searchSynonyms": r.get("search_synonyms") or "",
                "popular": bool(r.get("popular")),
                "requiresPrescription": bool(r.get("requires_prescription")),
                "isPriceOnRequest": bool(r.get("is_price_on_request")),
                "priority": r.get("priority") or "Normal",
                "includes": includes_map.get(r["id"], []),
            }
            for r in rows
        ]


def get_service_by_id(service_id: str) -> Optional[Dict[str, Any]]:
    with mysql_pool.connection() as conn:
        r = query_one(
            conn,
            """
            SELECT s.*, sc.category_code, sc.sub_category_name,
                   sc.consumer_group_title, sc.consumer_group_subtitle, sc.icon_slug
            FROM service_pricing s
            JOIN service_categories sc ON s.category_id = sc.id
            WHERE s.id = %s
            LIMIT 1;
            """,
            (service_id,),
        )
        if not r:
            return None
        inc_rows = query_all(
            conn,
            "SELECT included_item FROM service_includes WHERE service_id = %s ORDER BY id ASC;",
            (service_id,),
        )
        includes = [ir["included_item"] for ir in inc_rows if ir.get("included_item")]
        return {
            "id": r["id"],
            "name": r["name"],
            "laymanTitle": r.get("layman_title") or r["name"],
            "laymanSubtitle": r.get("layman_subtitle") or r.get("sub_category_name"),
            "title": r.get("layman_title") or r["name"],
            "subtitle": r.get("layman_subtitle") or r.get("sub_category_name"),
            "price": float(r["price"]),
            "baseAmountLabel": r.get("base_amount_label"),
            "duration": r.get("duration"),
            "serviceType": r.get("service_type"),
            "description": r.get("description"),
            "categoryId": r.get("category_id"),
            "categoryCode": r.get("category_code"),
            "category": r.get("category_code"),
            "subCategoryName": r.get("sub_category_name"),
            "consumerGroupTitle": r.get("consumer_group_title"),
            "consumerGroupSubtitle": r.get("consumer_group_subtitle"),
            "iconSlug": r.get("icon_slug"),
            "searchSynonyms": r.get("search_synonyms") or "",
            "popular": bool(r.get("popular")),
            "requiresPrescription": bool(r.get("requires_prescription")),
            "isPriceOnRequest": bool(r.get("is_price_on_request")),
            "priority": r.get("priority") or "Normal",
            "includes": includes,
        }


def insert_service(payload: Dict[str, Any]) -> Dict[str, Any]:
    sid = payload.get("id") or f"srv-{_base36_now()}"
    with mysql_pool.connection() as conn:
        execute_stmt(
            conn,
            """
            INSERT INTO service_pricing
              (id, category_id, name, layman_title, layman_subtitle, price, base_amount_label, duration, service_type, description, popular)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE price = VALUES(price), name = VALUES(name);
            """,
            (
                sid,
                payload.get("categoryId") or "cat_nursing",
                payload.get("name") or payload.get("title") or "Home Care Service",
                payload.get("laymanTitle") or payload.get("title") or payload.get("name"),
                payload.get("laymanSubtitle") or payload.get("subtitle") or "At Home",
                float(payload.get("price") or 0),
                payload.get("baseAmountLabel") or "per visit",
                payload.get("duration") or "30 mins",
                payload.get("serviceType") or "Home Visit",
                payload.get("description") or "",
                1 if payload.get("popular") else 0,
            ),
        )
    return {**payload, "id": sid}


def update_service_rate(service_id: str, price: float, label: Optional[str] = None) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        execute_stmt(
            conn,
            "UPDATE service_pricing SET price = %s, base_amount_label = COALESCE(%s, base_amount_label) WHERE id = %s;",
            (float(price), label, service_id),
        )
    return {"id": service_id, "price": price, "baseAmountLabel": label}


def delete_service(service_id: str) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        execute_stmt(conn, "DELETE FROM service_pricing WHERE id = %s;", (service_id,))
    return {"id": service_id, "deleted": True}


def get_database_stats() -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        srv = query_one(conn, "SELECT COUNT(*) AS cnt FROM service_pricing;")
        prov = query_one(conn, "SELECT COUNT(*) AS cnt FROM providers;")
        return {
            "services": int((srv or {}).get("cnt") or 0),
            "providers": int((prov or {}).get("cnt") or 0),
        }


def get_all_providers_sync(available_only: bool = False) -> List[Dict[str, Any]]:
    if available_only:
        maybe_sweep_expired_dispatches_sync(3.0)
    with mysql_pool.connection() as conn:
        where_clause = f"WHERE {PROVIDER_EXCLUSIVITY_SQL}" if available_only else ""
        rows = query_all(
            conn,
            f"""
            SELECT p.id, p.user_id, p.title, p.avatar, p.experience_years, p.distance_km,
                   p.eta_minutes, p.is_available, p.current_location_name, p.hourly_rate,
                   p.bio, p.date_of_birth,
                   loc.latitude AS live_lat, loc.longitude AS live_lng,
                   u.name, u.phone, u.email,
                   CASE WHEN ({PROVIDER_EXCLUSIVITY_SQL}) THEN 1 ELSE 0 END AS effective_available
            FROM providers p
            LEFT JOIN users u ON p.user_id = u.uid
            LEFT JOIN provider_live_locations loc ON loc.provider_id = p.id
            {where_clause};
            """,
        )

        if not rows:
            return []

        prov_ids = tuple(str(p["id"]) for p in rows if p.get("id"))
        ph = ", ".join(["%s"] * len(prov_ids))

        def _load_docs(c: Any):
            return query_all(
                c,
                f"SELECT id, provider_id, doc_type, file_name, uploaded_at, status, rejection_reason, expiry_date FROM provider_documents WHERE provider_id IN ({ph}) ORDER BY uploaded_at DESC;",
                prov_ids,
            )

        def _load_badges(c: Any):
            return query_all(
                c,
                f"SELECT provider_id, badge_name FROM provider_badges WHERE provider_id IN ({ph}) ORDER BY id ASC;",
                prov_ids,
            )

        def _load_skills(c: Any):
            return query_all(
                c,
                f"""
                SELECT ps.provider_id, cs.skill_name
                FROM provider_skills ps
                JOIN clinical_skills cs ON ps.skill_id = cs.id
                WHERE ps.provider_id IN ({ph}) AND ps.is_verified = 1;
                """,
                prov_ids,
            )

        def _load_stats(c: Any):
            return query_all(
                c,
                f"""
                SELECT provider_id,
                       COUNT(*) AS completed_cnt,
                       COALESCE(SUM(total_amount), 0) AS total_earned
                FROM bookings
                WHERE provider_id IN ({ph}) AND status = 'completed'
                GROUP BY provider_id;
                """,
                prov_ids,
            )

        def _load_reviews(c: Any):
            return query_all(
                c,
                f"""
                SELECT p.id AS provider_id,
                       COALESCE(
                         (SELECT ROUND(AVG(vr.rating), 2) FROM visit_reviews vr WHERE vr.provider_id = p.id),
                         p.average_rating,
                         (SELECT ROUND(AVG(r.rating), 2) FROM reviews r JOIN bookings b2 ON r.booking_id = b2.id WHERE b2.provider_id = p.id)
                       ) AS avg_rating,
                       GREATEST(
                         COALESCE(p.total_reviews, 0),
                         (SELECT COUNT(*) FROM visit_reviews vr WHERE vr.provider_id = p.id),
                         (SELECT COUNT(*) FROM reviews r JOIN bookings b2 ON r.booking_id = b2.id WHERE b2.provider_id = p.id)
                       ) AS review_count
                FROM providers p
                WHERE p.id IN ({ph});
                """,
                prov_ids,
            )

        fetched = run_parallel_queries(
            {
                "docs": _load_docs,
                "badges": _load_badges,
                "skills": _load_skills,
                "stats": _load_stats,
                "reviews": _load_reviews,
            }
        )

        docs_by_prov: Dict[str, List[Dict[str, Any]]] = {}
        for dr in fetched.get("docs") or []:
            pid = dr.get("provider_id")
            if pid:
                docs_by_prov.setdefault(str(pid), []).append(
                    {
                        "id": dr["id"],
                        "docType": dr.get("doc_type") or "Medical License",
                        "fileName": dr.get("file_name") or "Credential.pdf",
                        "uploadedAt": dr["uploaded_at"].isoformat()[:10] if dr.get("uploaded_at") else "",
                        "status": dr.get("status") or "pending_review",
                        "rejectionReason": dr.get("rejection_reason"),
                        "expiryDate": dr["expiry_date"].isoformat()[:10] if dr.get("expiry_date") else None,
                    }
                )

        badges_by_prov: Dict[str, List[str]] = {}
        for br in fetched.get("badges") or []:
            pid = br.get("provider_id")
            if pid and br.get("badge_name"):
                badges_by_prov.setdefault(str(pid), []).append(br["badge_name"])

        skills_by_prov: Dict[str, List[str]] = {}
        for sr in fetched.get("skills") or []:
            pid = sr.get("provider_id")
            if pid and sr.get("skill_name"):
                skills_by_prov.setdefault(str(pid), []).append(sr["skill_name"])

        stats_by_prov: Dict[str, Dict[str, Any]] = {}
        for st in fetched.get("stats") or []:
            pid = st.get("provider_id")
            if pid:
                stats_by_prov[str(pid)] = {
                    "completedVisits": int(st.get("completed_cnt") or 0),
                    "totalEarningsMonth": float(st.get("total_earned") or 0),
                }

        reviews_by_prov: Dict[str, Dict[str, Any]] = {}
        for rr in fetched.get("reviews") or []:
            pid = rr.get("provider_id")
            if pid:
                reviews_by_prov[str(pid)] = {
                    "rating": float(rr["avg_rating"]) if rr.get("avg_rating") is not None else None,
                    "reviewCount": int(rr.get("review_count") or 0),
                }

        results: List[Dict[str, Any]] = []
        for p in rows:
            pid = str(p["id"])
            combined_badges = list(dict.fromkeys((badges_by_prov.get(pid) or []) + (skills_by_prov.get(pid) or [])))
            p_stats = stats_by_prov.get(pid, {"completedVisits": 0, "totalEarningsMonth": 0.0})
            p_rev = reviews_by_prov.get(pid, {"rating": None, "reviewCount": 0})
            results.append(
                {
                    "id": pid,
                    "userId": p.get("user_id") or "",
                    "name": p.get("name") or "Care Specialist",
                    "title": p.get("title") or "Registered Nurse (RN)",
                    "rating": p_rev["rating"],
                    "reviewCount": p_rev["reviewCount"],
                    "experienceYears": int(p.get("experience_years") or 0),
                    "phone": p.get("phone") or "",
                    "email": p.get("email") or "",
                    "isAvailable": bool(p.get("effective_available")),
                    "avatar": p.get("avatar") or "",
                    "vehicle": p.get("vehicle"),
                    "plateNumber": p.get("plate_number"),
                    "distanceKm": float(p["distance_km"]) if p.get("distance_km") is not None else None,
                    "etaMinutes": int(p["eta_minutes"]) if p.get("eta_minutes") is not None else None,
                    "currentLocationName": p.get("current_location_name") or "",
                    "latitude": float(p["live_lat"]) if p.get("live_lat") is not None else None,
                    "longitude": float(p["live_lng"]) if p.get("live_lng") is not None else None,
                    "hourlyRate": float(p.get("hourly_rate") or 0),
                    "bio": p.get("bio") or "",
                    "dateOfBirth": p["date_of_birth"].isoformat()[:10] if p.get("date_of_birth") else None,
                    "badges": combined_badges,
                    "skills": skills_by_prov.get(pid, []),
                    "documents": docs_by_prov.get(pid, []),
                    "completedVisits": p_stats["completedVisits"],
                    "pendingPayout": 0.0,
                    "totalEarningsMonth": p_stats["totalEarningsMonth"],
                }
            )
        return results


async def get_all_providers(available_only: bool = False) -> List[Dict[str, Any]]:
    await process_expired_dispatches()
    return get_all_providers_sync(available_only=available_only)


def toggle_provider_availability(provider_id: str, is_available: bool) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        execute_stmt(
            conn,
            "UPDATE providers SET is_available = %s WHERE id = %s;",
            (1 if is_available else 0, provider_id),
        )
        execute_stmt(
            conn,
            """
            UPDATE provider_live_locations
            SET duty_status = %s
            WHERE provider_id = %s
              AND duty_status IN ('offline', 'online_idle');
            """,
            ("online_idle" if is_available else "offline", provider_id),
        )
    return {"id": provider_id, "isAvailable": is_available}


def clean_operational_database() -> Dict[str, Any]:
    """Reset transactional visits/dispatches/notifications in MySQL while preserving core catalog & user accounts."""
    cleared_tables: Dict[str, int] = {}
    operational_tables = [
        "visit_dispatch_attempts",
        "booking_requests",
        "booking_items",
        "booking_otp_logs",
        "booking_status_history",
        "booking_checklist_items",
        "patient_vitals_history",
        "care_messages",
        "visit_reviews",
        "reviews",
        "payment_transactions",
        "notifications",
        "payouts",
        "cart_items",
        "bookings",
    ]
    with mysql_pool.transaction() as conn:
        for table in operational_tables:
            row = query_one(conn, f"SELECT COUNT(*) AS cnt FROM {table};")
            cleared_tables[table] = int((row or {}).get("cnt") or 0)
            execute_stmt(conn, f"DELETE FROM {table};")
        execute_stmt(conn, "UPDATE providers SET is_available = 1, average_rating = NULL, total_reviews = 0;")
        execute_stmt(
            conn,
            "UPDATE provider_live_locations SET active_booking_id = NULL, duty_status = CASE WHEN duty_status = 'offline' THEN 'offline' ELSE 'online_idle' END;",
        )
    return {
        "success": True,
        "clearedTables": cleared_tables,
        "message": "Operational bookings, dispatch logs, notifications, and payouts cleared from Hostinger MySQL.",
    }


def update_document_status(doc_id: str, status: str, rejection_reason: Optional[str] = None) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        execute_stmt(
            conn,
            "UPDATE provider_documents SET status = %s, rejection_reason = %s WHERE id = %s;",
            (status, rejection_reason, doc_id),
        )
    return {"id": doc_id, "status": status, "rejectionReason": rejection_reason}


def get_best_available_provider() -> Optional[Dict[str, Any]]:
    with mysql_pool.connection() as conn:
        eligible = query_eligible_providers_in_db(conn, [])
        return eligible[0] if eligible else None


def update_provider_profile(provider_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        prov_row = query_one(conn, "SELECT user_id FROM providers WHERE id = %s LIMIT 1;", (provider_id,))
        execute_stmt(
            conn,
            """
            UPDATE providers
            SET title = COALESCE(%s, title),
                bio = COALESCE(%s, bio),
                hourly_rate = COALESCE(%s, hourly_rate),
                current_location_name = COALESCE(%s, current_location_name),
                avatar = COALESCE(%s, avatar)
            WHERE id = %s;
            """,
            (
                payload.get("title"),
                payload.get("bio"),
                payload.get("hourlyRate"),
                payload.get("currentLocationName"),
                payload.get("avatar"),
                provider_id,
            ),
        )
        if prov_row and prov_row.get("user_id"):
            if payload.get("name") or payload.get("phone") or payload.get("email"):
                execute_stmt(
                    conn,
                    """
                    UPDATE users
                    SET name = COALESCE(%s, name),
                        phone = COALESCE(%s, phone),
                        email = COALESCE(%s, email)
                    WHERE uid = %s;
                    """,
                    (
                        payload.get("name"),
                        payload.get("phone"),
                        payload.get("email"),
                        prov_row["user_id"],
                    ),
                )
        if isinstance(payload.get("badges"), list):
            execute_stmt(conn, "DELETE FROM provider_badges WHERE provider_id = %s;", (provider_id,))
            for bname in payload["badges"]:
                if bname and str(bname).strip():
                    execute_stmt(
                        conn,
                        "INSERT INTO provider_badges (provider_id, badge_name) VALUES (%s, %s);",
                        (provider_id, str(bname).strip()),
                    )
    return {"id": provider_id, **payload}


def add_provider_document(provider_id: str, doc_type: str, file_name: str) -> Dict[str, Any]:
    doc_id = f"doc-{_base36_now()}"
    with mysql_pool.connection() as conn:
        execute_stmt(
            conn,
            """
            INSERT INTO provider_documents (id, provider_id, doc_type, file_name, status, uploaded_at, created_at)
            VALUES (%s, %s, %s, %s, 'pending_review', NOW(), NOW());
            """,
            (doc_id, provider_id, doc_type, file_name),
        )
    return {
        "id": doc_id,
        "providerId": provider_id,
        "docType": doc_type,
        "fileName": file_name,
        "status": "pending_review",
        "uploadedAt": time.strftime("%Y-%m-%d"),
    }


def get_reviews_for_provider(provider_id: str) -> List[Dict[str, Any]]:
    with mysql_pool.connection() as conn:
        return query_all(
            conn,
            """
            SELECT r.id, r.booking_id, r.rating, r.comment, r.created_at, b.provider_id, b.patient_name
            FROM reviews r
            JOIN bookings b ON r.booking_id = b.id
            WHERE b.provider_id = %s
            ORDER BY r.created_at DESC;
            """,
            (provider_id,),
        )


def create_review(payload: Dict[str, Any]) -> Dict[str, Any]:
    rev_id = f"rev-{_base36_now()}"
    booking_id = payload.get("bookingId") or payload.get("booking_id")
    if not booking_id:
        raise ValueError("bookingId is required to submit a review.")
    rating = max(1, min(5, int(payload.get("rating") or 5)))
    comment = payload.get("comment") or ""
    with mysql_pool.connection() as conn:
        execute_stmt(
            conn,
            """
            INSERT INTO reviews (id, booking_id, rating, comment, created_at)
            VALUES (%s, %s, %s, %s, NOW())
            ON DUPLICATE KEY UPDATE rating = VALUES(rating), comment = VALUES(comment);
            """,
            (rev_id, booking_id, rating, comment),
        )
    return {"id": rev_id, "bookingId": booking_id, "rating": rating, "comment": comment}


def _resolve_patient_record_id(conn: Any, patient_or_user_id: Optional[str], booking_id: Optional[str] = None) -> Optional[str]:
    if patient_or_user_id:
        prow = query_one(
            conn,
            "SELECT id FROM patients WHERE id = %s OR user_id = %s ORDER BY CASE WHEN id = %s THEN 0 ELSE 1 END ASC, is_primary_profile DESC, CASE WHEN relationship_to_user = 'self' THEN 0 ELSE 1 END ASC, created_at ASC LIMIT 1;",
            (patient_or_user_id, patient_or_user_id, patient_or_user_id),
        )
        if prow and prow.get("id"):
            return str(prow["id"])
        urow = query_one(
            conn,
            "SELECT uid, name, phone FROM users WHERE uid = %s LIMIT 1;",
            (patient_or_user_id,),
        )
        if urow and urow.get("uid"):
            new_pat_id = f"pat-{urow['uid']}"
            execute_stmt(
                conn,
                """
                INSERT INTO patients (id, user_id, relationship_to_user, patient_full_name, emergency_contact_phone, is_primary_profile, created_at)
                VALUES (%s, %s, 'self', %s, NULL, 1, NOW())
                ON DUPLICATE KEY UPDATE user_id = VALUES(user_id);
                """,
                (new_pat_id, urow["uid"], urow.get("name") or "Patient"),
            )
            return new_pat_id
    if booking_id:
        brow = query_one(conn, "SELECT patient_id FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
        if brow and brow.get("patient_id"):
            return str(brow["patient_id"])
    return None


def _iso_utc(val: Any) -> Optional[str]:
    if not val:
        return None
    if isinstance(val, datetime):
        if val.tzinfo is None:
            return val.replace(tzinfo=timezone.utc).isoformat().replace("+00:00", "Z")
        return val.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    s = str(val).strip()
    return s or None


def _extract_doctor_and_notes(raw_instructions: Optional[str], provider_name: Optional[str] = None) -> tuple[str, str]:
    text = (raw_instructions or "").strip()
    doctor = (provider_name or "").strip()
    notes = text
    if text.startswith("Physician:"):
        body = text[len("Physician:"):].strip()
        if "|" in body:
            doc_part, note_part = body.split("|", 1)
            doctor = doctor or doc_part.strip()
            notes = note_part.strip()
        else:
            doctor = doctor or body
            notes = ""
    return (doctor or "Attending Physician"), notes


def _extract_file_url_and_name(notes: str) -> tuple[Optional[str], Optional[str], str]:
    m = re.search(r"\[File:\s*([^|\]]+)(?:\|([^\]]+))?\]", notes)
    if m:
        f_url = m.group(1).strip()
        f_name = (m.group(2) or "").strip() or None
        cleaned = re.sub(r"\[File:\s*[^\]]+\]", "", notes).strip()
        return f_url, f_name, cleaned
    return None, None, notes


def _format_prescription_row(r: Dict[str, Any]) -> Dict[str, Any]:
    issued_iso = _iso_utc(r.get("issued_at"))
    doctor, notes = _extract_doctor_and_notes(r.get("instructions"), r.get("provider_name"))
    raw_f_url, raw_f_name, cleaned_notes = _extract_file_url_and_name(notes)
    f_url = r.get("file_url") or raw_f_url
    f_name = r.get("file_name") or raw_f_name
    relationship = r.get("relationship_to_user") or "self"
    is_primary_prof = bool(r.get("is_primary_profile")) if r.get("is_primary_profile") is not None else (relationship == "self")
    is_self = is_primary_prof or relationship == "self"
    return {
        "id": r["id"],
        "bookingId": r.get("booking_id"),
        "patientId": r.get("patient_id"),
        "familyMemberId": None if is_self else r.get("patient_id"),
        "patientName": r.get("patient_full_name") or "",
        "relationship": relationship,
        "isSelf": is_self,
        "providerId": r.get("provider_id"),
        "medicationName": r.get("medication_name"),
        "name": r.get("medication_name"),
        "dosage": r.get("dosage") or "As directed",
        "frequency": r.get("frequency") or "Once daily",
        "doctor": doctor,
        "instructions": cleaned_notes,
        "fileUrl": f_url,
        "fileName": f_name,
        "durationDays": int(r.get("duration_days") or 7),
        "issuedAt": issued_iso,
        "date": issued_iso[:10] if issued_iso else datetime.now(timezone.utc).strftime("%Y-%m-%d"),
    }


def get_prescriptions(patient_id: str, family_member_id: Optional[str] = None) -> List[Dict[str, Any]]:
    with mysql_pool.connection() as conn:
        if family_member_id and family_member_id.strip():
            rows = query_all(
                conn,
                """
                SELECT pr.id, pr.booking_id, pr.patient_id, pr.provider_id,
                       pr.medication_name, pr.dosage, pr.frequency,
                       pr.instructions, pr.file_url, pr.file_name, pr.duration_days, pr.issued_at,
                       pt.patient_full_name, pt.relationship_to_user, pt.is_primary_profile,
                       pvu.name AS provider_name
                FROM prescriptions pr
                JOIN patients pt ON pr.patient_id = pt.id
                LEFT JOIN providers pv ON pr.provider_id = pv.id
                LEFT JOIN users pvu ON pv.user_id = pvu.uid
                WHERE (pt.id = %s OR pt.user_id = %s) AND pr.patient_id = %s
                ORDER BY pr.issued_at DESC;
                """,
                (patient_id, patient_id, family_member_id.strip()),
            )
        else:
            rows = query_all(
                conn,
                """
                SELECT pr.id, pr.booking_id, pr.patient_id, pr.provider_id,
                       pr.medication_name, pr.dosage, pr.frequency,
                       pr.instructions, pr.file_url, pr.file_name, pr.duration_days, pr.issued_at,
                       pt.patient_full_name, pt.relationship_to_user, pt.is_primary_profile,
                       pvu.name AS provider_name
                FROM prescriptions pr
                JOIN patients pt ON pr.patient_id = pt.id
                LEFT JOIN providers pv ON pr.provider_id = pv.id
                LEFT JOIN users pvu ON pv.user_id = pvu.uid
                WHERE pt.id = %s OR pt.user_id = %s
                ORDER BY pr.issued_at DESC;
                """,
                (patient_id, patient_id),
            )
        return [_format_prescription_row(r) for r in rows]


def create_prescription(payload: Dict[str, Any]) -> Dict[str, Any]:
    rx_id = f"rx-{_base36_now()}-{random.randint(100, 999)}"
    raw_patient_id = payload.get("familyMemberId") or payload.get("family_member_id") or payload.get("patientId") or payload.get("patient_id")
    booking_id = payload.get("bookingId") or payload.get("booking_id")
    provider_id = payload.get("providerId") or payload.get("provider_id")
    medication_name = str(payload.get("medicationName") or payload.get("medication_name") or payload.get("name") or "").strip()
    if not medication_name:
        raise ValueError("medicationName is required.")
    dosage = str(payload.get("dosage") or "As directed").strip()
    frequency = str(payload.get("frequency") or "Once daily").strip()
    doctor = str(payload.get("doctor") or payload.get("orderingPhysician") or "").strip()
    raw_notes = str(payload.get("instructions") or payload.get("notes") or "").strip()
    file_url = str(payload.get("fileUrl") or payload.get("file_url") or "").strip()
    file_name = str(payload.get("fileName") or payload.get("file_name") or "").strip()
    if file_url:
        file_tag = f"[File: {file_url}|{file_name}]" if file_name else f"[File: {file_url}]"
        raw_notes = f"{file_tag} {raw_notes}".strip()
    if doctor:
        instructions = f"Physician: {doctor} | {raw_notes}" if raw_notes else f"Physician: {doctor}"
    else:
        instructions = raw_notes
    duration_days = int(payload.get("durationDays") or payload.get("duration_days") or 7)

    with mysql_pool.transaction() as conn:
        resolved_patient_id = _resolve_patient_record_id(conn, raw_patient_id, booking_id)
        if not resolved_patient_id:
            raise ValueError("Valid patientId (existing patient or user) is required.")

        valid_booking_id: Optional[str] = None
        if booking_id:
            brow = query_one(conn, "SELECT id FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
            if brow:
                valid_booking_id = brow["id"]

        valid_provider_id: Optional[str] = None
        if provider_id:
            pvrow = query_one(conn, "SELECT id FROM providers WHERE id = %s LIMIT 1;", (provider_id,))
            if pvrow:
                valid_provider_id = pvrow["id"]

        execute_stmt(
            conn,
            """
            INSERT INTO prescriptions
              (id, booking_id, patient_id, provider_id, medication_name, dosage, frequency, instructions, file_url, file_name, duration_days, issued_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW());
            """,
            (
                rx_id,
                valid_booking_id,
                resolved_patient_id,
                valid_provider_id,
                medication_name,
                dosage,
                frequency,
                instructions,
                file_url or None,
                file_name or None,
                duration_days,
            ),
        )
        saved = query_one(
            conn,
            """
            SELECT pr.id, pr.booking_id, pr.patient_id, pr.provider_id,
                   pr.medication_name, pr.dosage, pr.frequency,
                   pr.instructions, pr.file_url, pr.file_name, pr.duration_days, pr.issued_at,
                   pt.patient_full_name, pt.relationship_to_user, pt.is_primary_profile,
                   pvu.name AS provider_name
            FROM prescriptions pr
            LEFT JOIN patients pt ON pr.patient_id = pt.id
            LEFT JOIN providers pv ON pr.provider_id = pv.id
            LEFT JOIN users pvu ON pv.user_id = pvu.uid
            WHERE pr.id = %s LIMIT 1;
            """,
            (rx_id,),
        )
    if saved:
        return _format_prescription_row(saved)
    today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    return {
        "id": rx_id,
        "bookingId": valid_booking_id,
        "patientId": resolved_patient_id,
        "patientName": "",
        "relationship": "self",
        "isSelf": True,
        "providerId": valid_provider_id,
        "medicationName": medication_name,
        "name": medication_name,
        "dosage": dosage,
        "frequency": frequency,
        "doctor": doctor or "Attending Physician",
        "instructions": raw_notes,
        "fileUrl": file_url or None,
        "fileName": file_name or None,
        "durationDays": duration_days,
        "issuedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "date": today_str,
    }


def delete_prescription(rx_id: str, requester_uid: Optional[str] = None) -> Dict[str, Any]:
    with mysql_pool.transaction() as conn:
        row = query_one(
            conn,
            "SELECT pr.id, pr.file_url, pr.instructions, pt.user_id FROM prescriptions pr JOIN patients pt ON pr.patient_id = pt.id WHERE pr.id = %s LIMIT 1;",
            (rx_id,),
        )
        if not row:
            return {"deleted": False, "fileUrl": None}
        if requester_uid and str(row.get("user_id") or "") != requester_uid:
            raise PermissionError("Forbidden: You are not authorized to delete this prescription.")
        f_url = row.get("file_url")
        if not f_url:
            f_url, _, _ = _extract_file_url_and_name(str(row.get("instructions") or ""))
        affected = execute_stmt(conn, "DELETE FROM prescriptions WHERE id = %s;", (rx_id,))
        return {"deleted": affected > 0, "fileUrl": f_url}


def _format_vitals_row(r: Dict[str, Any]) -> Dict[str, Any]:
    bp_sys = int(r["blood_pressure_sys"]) if r.get("blood_pressure_sys") is not None else None
    bp_dia = int(r["blood_pressure_dia"]) if r.get("blood_pressure_dia") is not None else None
    temp_c = float(r["temperature_c"]) if r.get("temperature_c") is not None else None
    temp_f = round(temp_c * 9.0 / 5.0 + 32.0, 1) if temp_c is not None else None
    return {
        "id": r["id"],
        "patientId": r.get("patient_id"),
        "bookingId": r.get("booking_id"),
        "bloodPressureSys": bp_sys,
        "bloodPressureDia": bp_dia,
        "bloodPressure": f"{bp_sys}/{bp_dia}" if (bp_sys is not None and bp_dia is not None) else (str(bp_sys) if bp_sys is not None else None),
        "heartRate": int(r["heart_rate"]) if r.get("heart_rate") is not None else None,
        "temperatureC": temp_c,
        "temperatureF": temp_f,
        "spO2": int(r["spo2"]) if r.get("spo2") is not None else None,
        "glucoseMgDl": int(r["glucose_mg_dl"]) if r.get("glucose_mg_dl") is not None else None,
        "notes": r.get("notes") or "",
        "recordedAt": _iso_utc(r.get("recorded_at")),
    }


def get_vitals_history(patient_id: str) -> List[Dict[str, Any]]:
    with mysql_pool.connection() as conn:
        rows = query_all(
            conn,
            """
            SELECT vh.*
            FROM patient_vitals_history vh
            LEFT JOIN patients pt ON vh.patient_id = pt.id
            WHERE vh.patient_id = %s OR pt.user_id = %s
            ORDER BY vh.recorded_at DESC;
            """,
            (patient_id, patient_id),
        )
        return [_format_vitals_row(r) for r in rows]


def record_vitals(payload: Dict[str, Any]) -> Dict[str, Any]:
    vit_id = f"vit-{_base36_now()}-{random.randint(100, 999)}"
    raw_patient_id = payload.get("patientId") or payload.get("patient_id")
    booking_id = payload.get("bookingId") or payload.get("booking_id")
    with mysql_pool.transaction() as conn:
        resolved_patient_id = _resolve_patient_record_id(conn, raw_patient_id, booking_id)
        if not resolved_patient_id:
            raise ValueError("Valid patientId is required to record vitals.")
        execute_stmt(
            conn,
            """
            INSERT INTO patient_vitals_history
              (id, patient_id, booking_id, blood_pressure_sys, blood_pressure_dia, heart_rate, temperature_c, spo2, glucose_mg_dl, notes, recorded_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW());
            """,
            (
                vit_id,
                resolved_patient_id,
                booking_id,
                payload.get("bloodPressureSys"),
                payload.get("bloodPressureDia"),
                payload.get("heartRate"),
                payload.get("temperatureC"),
                payload.get("spO2"),
                payload.get("glucoseMgDl"),
                payload.get("notes") or "",
            ),
        )
    return {"id": vit_id, "patientId": resolved_patient_id, **payload}


def get_schedules(provider_id: str) -> List[Dict[str, Any]]:
    with mysql_pool.connection() as conn:
        return query_all(conn, "SELECT * FROM provider_schedules WHERE provider_id = %s;", (provider_id,))


def update_schedule(payload: Dict[str, Any]) -> Dict[str, Any]:
    sched_id = payload.get("id") or f"sch-{_base36_now()}"
    with mysql_pool.connection() as conn:
        execute_stmt(
            conn,
            """
            INSERT INTO provider_schedules (id, provider_id, day_of_week, start_time, end_time, is_active, created_at)
            VALUES (%s, %s, %s, %s, %s, %s, NOW())
            ON DUPLICATE KEY UPDATE start_time = VALUES(start_time), end_time = VALUES(end_time), is_active = VALUES(is_active);
            """,
            (
                sched_id,
                payload.get("providerId"),
                int(payload.get("dayOfWeek") or 1),
                payload.get("startTime") or "08:00:00",
                payload.get("endTime") or "20:00:00",
                1 if payload.get("isActive", True) else 0,
            ),
        )
    return {"id": sched_id, **payload}


def get_payouts(provider_id: str) -> List[Dict[str, Any]]:
    with mysql_pool.connection() as conn:
        return query_all(conn, "SELECT * FROM payouts WHERE provider_id = %s ORDER BY payout_date DESC;", (provider_id,))


def create_payout(payload: Dict[str, Any]) -> Dict[str, Any]:
    pay_id = f"pay-{_base36_now()}"
    with mysql_pool.connection() as conn:
        execute_stmt(
            conn,
            """
            INSERT INTO payouts (id, provider_id, amount, status, payout_method, payout_date, transaction_ref)
            VALUES (%s, %s, %s, %s, %s, NOW(), %s);
            """,
            (
                pay_id,
                payload.get("providerId"),
                int(float(payload.get("amount") or 0)),
                payload.get("status") or "pending",
                payload.get("payoutMethod") or "direct_deposit",
                payload.get("transactionRef") or pay_id.upper(),
            ),
        )
    return {"id": pay_id, **payload}


def get_messages(booking_id: str) -> List[Dict[str, Any]]:
    with mysql_pool.connection() as conn:
        return query_all(conn, "SELECT * FROM care_messages WHERE booking_id = %s ORDER BY created_at ASC;", (booking_id,))


def send_message(payload: Dict[str, Any]) -> Dict[str, Any]:
    msg_id = f"msg-{_base36_now()}"
    with mysql_pool.connection() as conn:
        execute_stmt(
            conn,
            """
            INSERT INTO care_messages (id, booking_id, sender_id, receiver_id, message, is_read, created_at)
            VALUES (%s, %s, %s, %s, %s, 0, NOW());
            """,
            (
                msg_id,
                payload.get("bookingId"),
                payload.get("senderId") or "usr-default",
                payload.get("receiverId") or "usr-default",
                payload.get("message") or "",
            ),
        )
    return {"id": msg_id, **payload}


def _resolve_notification_user_ids(conn: Any, user_or_provider_id: str) -> List[str]:
    ids = [user_or_provider_id]
    if user_or_provider_id.startswith("prov-"):
        prow = query_one(conn, "SELECT user_id FROM providers WHERE id = %s LIMIT 1;", (user_or_provider_id,))
        if prow and prow.get("user_id"):
            ids.append(str(prow["user_id"]))
    else:
        prow = query_one(conn, "SELECT id FROM providers WHERE user_id = %s LIMIT 1;", (user_or_provider_id,))
        if prow and prow.get("id"):
            ids.append(str(prow["id"]))
    return list(dict.fromkeys(ids))


def get_notifications(user_id: str) -> List[Dict[str, Any]]:
    with mysql_pool.connection() as conn:
        target_ids = _resolve_notification_user_ids(conn, user_id)
        placeholders = ", ".join(["%s"] * len(target_ids))
        rows = query_all(
            conn,
            f"""
            SELECT id, user_id, title, body, type, is_read, created_at
            FROM notifications
            WHERE user_id IN ({placeholders})
            ORDER BY created_at DESC
            LIMIT 60;
            """,
            tuple(target_ids),
        )
        notifs: List[Dict[str, Any]] = [
            {
                "id": r["id"],
                "userId": r.get("user_id"),
                "title": r.get("title") or "Notification",
                "body": r.get("body") or "",
                "type": r.get("type") or "general",
                "isRead": bool(r.get("is_read")),
                "createdAt": r["created_at"].isoformat() if r.get("created_at") else None,
            }
            for r in rows
        ]

        # If provider, also reflect real-time dispatch & recent assigned visit events from MySQL if not already notified
        prov_ids = [tid for tid in target_ids if tid.startswith("prov-")]
        if prov_ids:
            prov_id = prov_ids[0]
            offer_rows = query_all(
                conn,
                """
                SELECT vda.id, vda.visit_id, vda.outcome, vda.requested_at, vda.responded_at,
                       b.service_name, b.patient_name, b.total_amount
                FROM visit_dispatch_attempts vda
                JOIN bookings b ON b.id = vda.visit_id
                WHERE vda.provider_id = %s
                ORDER BY vda.requested_at DESC
                LIMIT 15;
                """,
                (prov_id,),
            )
            for orow in offer_rows:
                vid = orow["visit_id"]
                outcome = str(orow.get("outcome") or "pending").lower()
                if outcome == "pending":
                    title = f"Urgent Dispatch Offer · #{vid}"
                    body = f"{orow.get('service_name') or 'Care Visit'} for {orow.get('patient_name') or 'Patient'} (₹{int(float(orow.get('total_amount') or 0))}). Accept within 20s."
                    is_read = False
                elif outcome == "accepted":
                    title = f"Visit Accepted · #{vid}"
                    body = f"You accepted {orow.get('service_name') or 'Care Visit'} for {orow.get('patient_name') or 'Patient'}."
                    is_read = True
                elif outcome == "declined":
                    title = f"Offer Declined · #{vid}"
                    body = f"Dispatch offer for {orow.get('service_name') or 'Care Visit'} was declined and rerouted."
                    is_read = True
                else:
                    title = f"Dispatch Timed Out · #{vid}"
                    body = f"20-second acceptance window expired for {orow.get('service_name') or 'Care Visit'}."
                    is_read = True

                notifs.append(
                    {
                        "id": f"vda-notif-{orow['id']}",
                        "userId": prov_id,
                        "bookingId": vid,
                        "title": title,
                        "body": body,
                        "type": "dispatch" if outcome in {"pending", "accepted"} else "booking",
                        "isRead": is_read,
                        "createdAt": (orow.get("responded_at") or orow.get("requested_at")).isoformat()
                        if (orow.get("responded_at") or orow.get("requested_at"))
                        else None,
                    }
                )

        notifs.sort(key=lambda n: n.get("createdAt") or "", reverse=True)
        return notifs


def create_notification(payload: Dict[str, Any]) -> Dict[str, Any]:
    notif_id = f"notif-{_base36_now()}-{random.randint(100, 999)}"
    uid = payload.get("userId") or "usr-default"
    title = payload.get("title") or "Alert"
    body = payload.get("body") or ""
    ntype = payload.get("type") or "general"
    with mysql_pool.connection() as conn:
        resolved = _resolve_notification_user_ids(conn, uid)
        target_uid = next((x for x in resolved if x.startswith("usr-")), uid)
        execute_stmt(
            conn,
            """
            INSERT INTO notifications (id, user_id, title, body, type, is_read, created_at)
            VALUES (%s, %s, %s, %s, %s, 0, NOW());
            """,
            (notif_id, target_uid, title, body, ntype),
        )
    return {
        "id": notif_id,
        "userId": uid,
        "title": title,
        "body": body,
        "type": ntype,
        "isRead": False,
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


def mark_notification_read(notif_id: str) -> Dict[str, Any]:
    if not notif_id.startswith("vda-notif-"):
        with mysql_pool.connection() as conn:
            execute_stmt(conn, "UPDATE notifications SET is_read = 1 WHERE id = %s;", (notif_id,))
    return {"id": notif_id, "isRead": True}


def mark_all_notifications_read(user_id: str) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        target_ids = _resolve_notification_user_ids(conn, user_id)
        placeholders = ", ".join(["%s"] * len(target_ids))
        execute_stmt(conn, f"UPDATE notifications SET is_read = 1 WHERE user_id IN ({placeholders});", tuple(target_ids))
    return {"success": True}


def clear_notifications(user_id: str) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        target_ids = _resolve_notification_user_ids(conn, user_id)
        placeholders = ", ".join(["%s"] * len(target_ids))
        execute_stmt(conn, f"DELETE FROM notifications WHERE user_id IN ({placeholders});", tuple(target_ids))
    return {"success": True}


def _format_cart_row(r: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": r["id"],
        "userId": r["user_id"],
        "serviceId": r["service_id"],
        "quantity": int(r.get("quantity") or 1),
        "name": r.get("service_name") or r.get("layman_title") or "",
        "laymanTitle": r.get("layman_title") or r.get("service_name") or "",
        "laymanSubtitle": r.get("layman_subtitle") or "Home Visit",
        "subtitle": r.get("layman_subtitle") or "Home Visit",
        "category": r.get("category_code") or "injections",
        "price": float(r["price"]) if r.get("price") is not None else 0.0,
        "duration": r.get("duration") or "",
        "baseAmountLabel": r.get("base_amount_label") or "per visit",
        "createdAt": r["created_at"].isoformat() if r.get("created_at") else None,
    }


def get_cart(user_id: str) -> List[Dict[str, Any]]:
    with mysql_pool.connection() as conn:
        rows = query_all(
            conn,
            """
            SELECT ci.id, ci.user_id, ci.service_id, ci.quantity, ci.created_at,
                   sp.name AS service_name, sp.layman_title, sp.layman_subtitle,
                   sp.price, sp.duration, sp.base_amount_label,
                   sc.category_code
            FROM cart_items ci
            JOIN service_pricing sp ON ci.service_id = sp.id
            LEFT JOIN service_categories sc ON sp.category_id = sc.id
            WHERE ci.user_id = %s
            ORDER BY ci.created_at ASC;
            """,
            (user_id,),
        )
        return [_format_cart_row(r) for r in rows]


def add_cart_item(item: Dict[str, Any]) -> Dict[str, Any]:
    uid = str(item.get("userId") or item.get("user_id") or "").strip()
    service_id = str(item.get("serviceId") or item.get("service_id") or "").strip()
    if not service_id:
        raise ValueError("serviceId is required.")
    qty = max(1, int(item.get("quantity") or 1))
    item_id = str(item.get("id") or f"cart-{_base36_now()}-{random.randint(100, 999)}")

    with mysql_pool.transaction() as conn:
        if not uid:
            first_patient = query_one(conn, "SELECT uid FROM users WHERE role = 'patient' ORDER BY created_at ASC LIMIT 1;")
            if not first_patient:
                raise ValueError("userId is required.")
            uid = str(first_patient["uid"])
        else:
            u_row = query_one(conn, "SELECT uid FROM users WHERE uid = %s LIMIT 1;", (uid,))
            if not u_row:
                execute_stmt(
                    conn,
                    "INSERT INTO users (uid, email, name, phone, role, created_at) VALUES (%s, %s, 'Patient User', '', 'patient', NOW());",
                    (uid, f"{uid}@map2medic.local"),
                )

        svc_row = query_one(conn, "SELECT id FROM service_pricing WHERE id = %s LIMIT 1;", (service_id,))
        if not svc_row:
            raise ValueError(f"Service '{service_id}' does not exist.")

        execute_stmt(
            conn,
            """
            INSERT INTO cart_items (id, user_id, service_id, quantity, created_at)
            VALUES (%s, %s, %s, %s, NOW())
            ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity);
            """,
            (item_id, uid, service_id, qty),
        )
        saved = query_one(
            conn,
            """
            SELECT ci.id, ci.user_id, ci.service_id, ci.quantity, ci.created_at,
                   sp.name AS service_name, sp.layman_title, sp.layman_subtitle,
                   sp.price, sp.duration, sp.base_amount_label,
                   sc.category_code
            FROM cart_items ci
            JOIN service_pricing sp ON ci.service_id = sp.id
            LEFT JOIN service_categories sc ON sp.category_id = sc.id
            WHERE ci.user_id = %s AND ci.service_id = %s
            LIMIT 1;
            """,
            (uid, service_id),
        )
    return _format_cart_row(saved) if saved else {"id": item_id, "userId": uid, "serviceId": service_id, "quantity": qty}


def update_cart_item_quantity(
    item_id: str,
    delta: Optional[int] = None,
    quantity: Optional[int] = None,
    user_id: Optional[str] = None,
) -> Dict[str, Any]:
    with mysql_pool.transaction() as conn:
        if user_id:
            existing = query_one(
                conn,
                "SELECT id, quantity FROM cart_items WHERE user_id = %s AND (id = %s OR service_id = %s) LIMIT 1 FOR UPDATE;",
                (user_id, item_id, item_id),
            )
        else:
            existing = query_one(
                conn,
                "SELECT id, quantity FROM cart_items WHERE id = %s OR service_id = %s LIMIT 1 FOR UPDATE;",
                (item_id, item_id),
            )
        if not existing:
            raise LookupError(f"Cart item '{item_id}' not found.")
        actual_id = existing["id"]
        if quantity is not None:
            new_qty = max(1, int(quantity))
        elif delta is not None:
            new_qty = max(1, int(existing.get("quantity") or 1) + int(delta))
        else:
            new_qty = max(1, int(existing.get("quantity") or 1) + 1)
        execute_stmt(conn, "UPDATE cart_items SET quantity = %s WHERE id = %s;", (new_qty, actual_id))
        updated = query_one(
            conn,
            """
            SELECT ci.id, ci.user_id, ci.service_id, ci.quantity, ci.created_at,
                   sp.name AS service_name, sp.layman_title, sp.layman_subtitle,
                   sp.price, sp.duration, sp.base_amount_label,
                   sc.category_code
            FROM cart_items ci
            JOIN service_pricing sp ON ci.service_id = sp.id
            LEFT JOIN service_categories sc ON sp.category_id = sc.id
            WHERE ci.id = %s
            LIMIT 1;
            """,
            (actual_id,),
        )
    return _format_cart_row(updated) if updated else {"id": actual_id, "quantity": new_qty}


def remove_cart_item(item_id: str, user_id: Optional[str] = None) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        if user_id:
            affected = execute_stmt(
                conn,
                "DELETE FROM cart_items WHERE user_id = %s AND (id = %s OR service_id = %s);",
                (user_id, item_id, item_id),
            )
        else:
            affected = execute_stmt(
                conn,
                "DELETE FROM cart_items WHERE id = %s OR service_id = %s;",
                (item_id, item_id),
            )
    return {"success": True, "id": item_id, "deleted": affected > 0}


def clear_cart(user_id: str) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        affected = execute_stmt(conn, "DELETE FROM cart_items WHERE user_id = %s;", (user_id,))
    return {"success": True, "deletedCount": affected}


def _decode_config_value(raw_val: Any) -> Any:
    if raw_val is None:
        return None
    s = str(raw_val).strip()
    if s == "true":
        return True
    if s == "false":
        return False
    if s.startswith("{") or s.startswith("["):
        try:
            return json.loads(s)
        except Exception:
            return raw_val
    return raw_val


def _encode_config_value(val: Any) -> str:
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, (dict, list)):
        return json.dumps(val)
    return "" if val is None else str(val)


def get_app_config() -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        rows = query_all(
            conn,
            "SELECT config_key, config_value FROM app_config ORDER BY config_key ASC;",
        )
        config: Dict[str, Any] = {
            r["config_key"]: _decode_config_value(r["config_value"])
            for r in rows
            if r.get("config_key")
        }
        if "maintenanceMode" not in config:
            config["maintenanceMode"] = False
        return config


def update_app_config(key: str, value: Any) -> Dict[str, Any]:
    encoded = _encode_config_value(value)
    with mysql_pool.connection() as conn:
        execute_stmt(
            conn,
            """
            INSERT INTO app_config (config_key, config_value, updated_at)
            VALUES (%s, %s, NOW())
            ON DUPLICATE KEY UPDATE config_value = VALUES(config_value), updated_at = NOW();
            """,
            (key, encoded),
        )
    return {"success": True, "key": key, "value": value}


async def ip_geocode() -> Dict[str, Any]:
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            r = await client.get("https://ipwho.is/")
            if r.status_code == 200:
                d = r.json()
                if d.get("success"):
                    return {
                        "success": True,
                        "latitude": d.get("latitude"),
                        "longitude": d.get("longitude"),
                        "city": d.get("city"),
                        "region": d.get("region"),
                        "postal": d.get("postal"),
                        "country": d.get("country"),
                    }
            r2 = await client.get("https://ipapi.co/json/")
            if r2.status_code == 200:
                d = r2.json()
                if d.get("latitude"):
                    return {
                        "success": True,
                        "latitude": d.get("latitude"),
                        "longitude": d.get("longitude"),
                        "city": d.get("city"),
                        "region": d.get("region"),
                        "postal": d.get("postal"),
                        "country": d.get("country_name"),
                    }
    except Exception:
        pass

    return {
        "success": False,
        "error": "Unable to determine location from IP address",
    }


def get_my_app_feedback(user_id: str, user_role: Optional[str] = None) -> Optional[Dict[str, Any]]:
    clean_uid = str(user_id or "").strip()
    if not clean_uid:
        return None
    clean_role = str(user_role or "").strip().lower()
    with mysql_pool.connection() as conn:
        if clean_role in {"patient", "provider"}:
            row = query_one(
                conn,
                """
                SELECT af.id, af.user_id, af.user_role, af.rating, af.category,
                       af.comment, af.app_version, af.created_at, af.updated_at,
                       u.name AS user_name
                FROM app_feedback af
                LEFT JOIN users u ON af.user_id = u.uid
                WHERE af.user_id = %s AND af.user_role = %s
                ORDER BY af.created_at DESC
                LIMIT 1;
                """,
                (clean_uid, clean_role),
            )
        else:
            row = query_one(
                conn,
                """
                SELECT af.id, af.user_id, af.user_role, af.rating, af.category,
                       af.comment, af.app_version, af.created_at, af.updated_at,
                       u.name AS user_name
                FROM app_feedback af
                LEFT JOIN users u ON af.user_id = u.uid
                WHERE af.user_id = %s
                ORDER BY COALESCE(af.updated_at, af.created_at) DESC
                LIMIT 1;
                """,
                (clean_uid,),
            )
    if not row:
        return None
    return {
        "id": row["id"],
        "userId": row["user_id"],
        "userRole": row["user_role"],
        "userName": row.get("user_name") or "",
        "rating": int(row.get("rating") or 0),
        "category": row.get("category") or "Other",
        "comment": row.get("comment") or "",
        "appVersion": row.get("app_version") or "",
        "createdAt": _iso_utc(row.get("created_at")),
        "updatedAt": _iso_utc(row.get("updated_at")) or _iso_utc(row.get("created_at")),
    }


def submit_app_feedback(payload: Dict[str, Any]) -> Dict[str, Any]:
    user_id = str(payload.get("userId") or payload.get("user_id") or "").strip()
    user_role = str(payload.get("userRole") or payload.get("user_role") or "").strip().lower()
    category = str(payload.get("category") or "").strip()
    comment = str(payload.get("comment") or "").strip() or None
    app_version = str(payload.get("appVersion") or payload.get("app_version") or "1.0.0").strip()[:32] or None

    if not user_id:
        raise ValueError("userId is required.")
    if user_role not in {"patient", "provider"}:
        raise ValueError("userRole must be 'patient' or 'provider'.")
    if not category or len(category) > 50:
        raise ValueError("category is required and must be 50 characters or fewer.")

    raw_rating = payload.get("rating")
    try:
        rating = int(raw_rating)
    except (TypeError, ValueError):
        raise ValueError("rating must be an integer between 1 and 5.")
    if rating < 1 or rating > 5:
        raise ValueError("rating must be between 1 and 5.")

    fb_id = f"afb-{_base36_now()}-{random.randint(100, 999)}"
    with mysql_pool.transaction() as conn:
        u_row = query_one(conn, "SELECT uid, name, email, phone, role FROM users WHERE uid = %s LIMIT 1;", (user_id,))
        if not u_row:
            raise LookupError(f"User '{user_id}' not found.")
        existing = query_one(conn, "SELECT id FROM app_feedback WHERE user_id = %s AND user_role = %s LIMIT 1;", (user_id, user_role))
        is_updated = bool(existing and existing.get("id"))
        execute_stmt(
            conn,
            """
            INSERT INTO app_feedback (id, user_id, user_role, rating, category, comment, app_version, created_at, updated_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, NOW(), NOW())
            ON DUPLICATE KEY UPDATE
              rating = VALUES(rating),
              category = VALUES(category),
              comment = VALUES(comment),
              app_version = VALUES(app_version),
              updated_at = NOW();
            """,
            (fb_id, user_id, user_role, rating, category, comment, app_version),
        )
        saved = query_one(
            conn,
            "SELECT id, user_id, user_role, rating, category, comment, app_version, created_at, updated_at FROM app_feedback WHERE user_id = %s AND user_role = %s LIMIT 1;",
            (user_id, user_role),
        )
    return {
        "id": (saved or {}).get("id") or fb_id,
        "userId": user_id,
        "userRole": user_role,
        "userName": (u_row or {}).get("name") or "",
        "rating": rating,
        "category": category,
        "comment": comment or "",
        "appVersion": app_version or "",
        "isUpdated": is_updated,
        "createdAt": _iso_utc((saved or {}).get("created_at")) or datetime.now(timezone.utc).isoformat(),
        "updatedAt": _iso_utc((saved or {}).get("updated_at")) or _iso_utc((saved or {}).get("created_at")) or datetime.now(timezone.utc).isoformat(),
    }


def list_admin_app_feedback(
    role: Optional[str] = None,
    rating: Optional[int] = None,
) -> Dict[str, Any]:
    clauses: List[str] = []
    params: List[Any] = []
    if role and str(role).strip().lower() in {"patient", "provider"}:
        clauses.append("af.user_role = %s")
        params.append(str(role).strip().lower())
    elif role and str(role).strip().lower() not in {"", "all"}:
        raise ValueError("role filter must be 'patient' or 'provider'.")

    if rating is not None:
        if rating < 1 or rating > 5:
            raise ValueError("rating filter must be between 1 and 5.")
        clauses.append("af.rating = %s")
        params.append(int(rating))

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with mysql_pool.connection() as conn:
        rows = query_all(
            conn,
            f"""
            SELECT af.id, af.user_id, af.user_role, af.rating, af.category,
                   af.comment, af.app_version, af.created_at,
                   u.name AS user_name, u.email AS user_email, u.phone AS user_phone
            FROM app_feedback af
            LEFT JOIN users u ON af.user_id = u.uid
            {where_sql}
            ORDER BY af.created_at DESC
            LIMIT 200;
            """,
            tuple(params),
        )
        stats_row = query_one(
            conn,
            f"""
            SELECT COUNT(*) AS total_count,
                   ROUND(AVG(af.rating), 2) AS avg_rating,
                   SUM(CASE WHEN af.user_role = 'patient' THEN 1 ELSE 0 END) AS patient_count,
                   SUM(CASE WHEN af.user_role = 'provider' THEN 1 ELSE 0 END) AS provider_count
            FROM app_feedback af
            {where_sql};
            """,
            tuple(params),
        )

    items = [
        {
            "id": r.get("id"),
            "userId": r.get("user_id"),
            "userRole": r.get("user_role"),
            "userName": r.get("user_name") or "User",
            "userEmail": r.get("user_email") or "",
            "userPhone": r.get("user_phone") or "",
            "rating": int(r.get("rating") or 0),
            "category": r.get("category") or "Other",
            "comment": r.get("comment") or "",
            "appVersion": r.get("app_version") or "",
            "createdAt": _iso_utc(r.get("created_at")),
        }
        for r in rows
    ]
    total_count = int((stats_row or {}).get("total_count") or 0)
    avg_rating = float(stats_row["avg_rating"]) if (stats_row or {}).get("avg_rating") is not None else None
    patient_count = int((stats_row or {}).get("patient_count") or 0)
    provider_count = int((stats_row or {}).get("provider_count") or 0)
    return {
        "feedback": items,
        "total": total_count,
        "averageRating": avg_rating,
        "byRole": {
            "patient": patient_count,
            "provider": provider_count,
        },
        "summary": {
            "total": total_count,
            "averageRating": avg_rating,
            "patientCount": patient_count,
            "providerCount": provider_count,
        },
    }


def submit_visit_review(
    booking_id: str,
    payload: Dict[str, Any],
    requester_id: Optional[str] = None,
) -> Dict[str, Any]:
    raw_rating = payload.get("rating")
    try:
        rating = int(raw_rating)
    except (TypeError, ValueError):
        return {"success": False, "httpStatus": 400, "error": "rating must be an integer between 1 and 5."}
    if rating < 1 or rating > 5:
        return {"success": False, "httpStatus": 400, "error": "rating must be between 1 and 5."}

    raw_tags = payload.get("tags") or []
    if isinstance(raw_tags, str):
        tags_list = [t.strip()[:40] for t in raw_tags.split(",") if t.strip()][:12]
    elif isinstance(raw_tags, list):
        tags_list = [str(t).strip()[:40] for t in raw_tags if str(t).strip()][:12]
    else:
        tags_list = []

    review_text = str(payload.get("reviewText") or payload.get("review_text") or payload.get("comment") or "").strip() or None
    req_actor = str(
        requester_id
        or payload.get("patientId")
        or payload.get("patient_id")
        or payload.get("userId")
        or payload.get("user_id")
        or ""
    ).strip()

    with mysql_pool.transaction() as conn:
        booking = query_one(conn, "SELECT * FROM bookings WHERE id = %s FOR UPDATE;", (booking_id,))
        if not booking:
            conn.rollback()
            return {"success": False, "httpStatus": 404, "error": f"Booking '{booking_id}' not found."}

        status_lower = str(booking.get("status") or "").lower()
        if status_lower != "completed":
            conn.rollback()
            return {
                "success": False,
                "httpStatus": 409,
                "error": "Visit reviews can only be submitted after the visit is completed.",
            }

        provider_id = booking.get("provider_id")
        if not provider_id:
            conn.rollback()
            return {
                "success": False,
                "httpStatus": 409,
                "error": "Cannot review a visit without an assigned care specialist.",
            }

        booking_patient_id = booking.get("patient_id")
        if booking_patient_id:
            if not req_actor:
                conn.rollback()
                return {"success": False, "httpStatus": 403, "error": "You are not authorized to review this visit."}
            matches = booking_patient_id in {req_actor, f"pat-{req_actor}"}
            if not matches:
                pat_row = query_one(
                    conn,
                    "SELECT id FROM patients WHERE id = %s AND (id = %s OR user_id = %s) LIMIT 1;",
                    (booking_patient_id, req_actor, req_actor),
                )
                if pat_row:
                    matches = True
            if not matches and booking.get("patient_phone"):
                norm_row = re.sub(r"\D", "", str(booking["patient_phone"]))[-10:]
                norm_req = re.sub(r"\D", "", req_actor)[-10:]
                if norm_row and norm_req and norm_row == norm_req:
                    matches = True
                elif norm_row:
                    u_row = query_one(conn, "SELECT phone FROM users WHERE uid = %s LIMIT 1;", (req_actor,))
                    norm_u = re.sub(r"\D", "", str((u_row or {}).get("phone") or ""))[-10:]
                    if norm_u and norm_u == norm_row:
                        matches = True
            if not matches:
                conn.rollback()
                return {"success": False, "httpStatus": 403, "error": "You are not authorized to review this visit."}

        existing = query_one(conn, "SELECT id FROM visit_reviews WHERE booking_id = %s FOR UPDATE;", (booking_id,))
        if existing:
            conn.rollback()
            return {
                "success": False,
                "httpStatus": 409,
                "error": "A review has already been submitted for this visit.",
            }

        resolved_patient_id = booking_patient_id or _resolve_patient_record_id(conn, req_actor, booking_id)
        if not resolved_patient_id:
            conn.rollback()
            return {"success": False, "httpStatus": 400, "error": "Unable to resolve patient profile for this review."}

        rev_id = f"vrev-{_base36_now()}-{random.randint(100, 999)}"
        try:
            execute_stmt(
                conn,
                """
                INSERT INTO visit_reviews (id, booking_id, patient_id, provider_id, rating, tags, review_text, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, NOW());
                """,
                (rev_id, booking_id, resolved_patient_id, provider_id, rating, json.dumps(tags_list), review_text),
            )
        except pymysql.err.IntegrityError:
            conn.rollback()
            return {
                "success": False,
                "httpStatus": 409,
                "error": "A review has already been submitted for this visit.",
            }

        stats_row = query_one(
            conn,
            "SELECT ROUND(AVG(rating), 2) AS avg_rating, COUNT(*) AS cnt FROM visit_reviews WHERE provider_id = %s;",
            (provider_id,),
        )
        avg_rating = float(stats_row["avg_rating"]) if (stats_row or {}).get("avg_rating") is not None else float(rating)
        total_reviews = int((stats_row or {}).get("cnt") or 1)
        execute_stmt(
            conn,
            "UPDATE providers SET average_rating = %s, total_reviews = %s WHERE id = %s;",
            (avg_rating, total_reviews, provider_id),
        )

        created_rev = query_one(conn, "SELECT * FROM visit_reviews WHERE id = %s LIMIT 1;", (rev_id,))
        updated_booking_row = query_one(conn, "SELECT * FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
        enriched_booking = (
            redact_and_enrich_booking(conn, map_booking_row(updated_booking_row))
            if updated_booking_row
            else None
        )

    review_dto = {
        "id": rev_id,
        "bookingId": booking_id,
        "patientId": resolved_patient_id,
        "providerId": provider_id,
        "rating": rating,
        "tags": tags_list,
        "reviewText": review_text or "",
        "createdAt": _iso_utc((created_rev or {}).get("created_at")) or datetime.now(timezone.utc).isoformat(),
    }
    emit_realtime_event(
        "booking_reviewed",
        bookingId=booking_id,
        providerId=provider_id,
        patientId=resolved_patient_id,
        rating=rating,
        review=review_dto,
        providerStats={
            "providerId": provider_id,
            "averageRating": avg_rating,
            "totalReviews": total_reviews,
        },
        booking=enriched_booking,
    )
    return {
        "success": True,
        "httpStatus": 201,
        "review": review_dto,
        "providerStats": {
            "providerId": provider_id,
            "averageRating": avg_rating,
            "totalReviews": total_reviews,
        },
        "booking": enriched_booking,
    }
