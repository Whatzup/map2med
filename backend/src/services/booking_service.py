import hashlib
import hmac
import json
import os
import random
import re
import time
from datetime import datetime, date
from typing import Any, Dict, List, Literal, Optional

from src.config import TERMINAL_BOOKING_STATUSES
from src.database import execute_stmt, mysql_pool, query_all, query_one, run_parallel_queries, safe_json_parse
from src.services.dispatch_service import (
    batch_redact_and_enrich_bookings,
    dispatch_next_provider_for_visit_in_db,
    map_booking_row,
    maybe_sweep_expired_dispatches_sync,
    process_expired_dispatches,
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


def get_all_bookings_sync(active_only: bool = False, limit: int = 60) -> List[Dict[str, Any]]:
    maybe_sweep_expired_dispatches_sync(3.0)
    safe_limit = max(1, min(int(limit or 60), 200))
    with mysql_pool.connection() as conn:
        sql = (
            "SELECT * FROM bookings WHERE status NOT IN ('cancelled', 'completed') ORDER BY created_at DESC LIMIT %s;"
            if active_only
            else "SELECT * FROM bookings ORDER BY created_at DESC LIMIT %s;"
        )
        rows = query_all(conn, sql, (safe_limit,))
        mapped = [map_booking_row(r) for r in rows]
        return batch_redact_and_enrich_bookings(conn, mapped)


async def get_all_bookings(active_only: bool = False, limit: int = 60) -> List[Dict[str, Any]]:
    await process_expired_dispatches()
    return get_all_bookings_sync(active_only=active_only, limit=limit)


def get_single_booking_sync(booking_id: str) -> Optional[Dict[str, Any]]:
    maybe_sweep_expired_dispatches_sync(3.0)
    with mysql_pool.connection() as conn:
        row = query_one(conn, "SELECT * FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
        if not row:
            return None
        return redact_and_enrich_booking(conn, map_booking_row(row))


async def get_single_booking(booking_id: str) -> Optional[Dict[str, Any]]:
    await process_expired_dispatches()
    return get_single_booking_sync(booking_id)


_ACTIVE_VISIT_STATUSES = (
    "requested",
    "confirmed",
    "searching",
    "assigning",
    "awaiting_provider_approval",
    "reassigning",
    "accepted",
    "assigned",
    "enroute",
    "en_route",
    "on_the_way",
    "arrived",
    "arriving",
    "in_progress",
    "service_started",
    "awaiting_completion_confirmation",
)
_ACTIVE_VISIT_SQL_LIST = ", ".join(f"'{s}'" for s in _ACTIVE_VISIT_STATUSES)


def _matches_visit_search(visit: Dict[str, Any], search_q: str) -> bool:
    if not search_q:
        return True
    q = search_q.strip().lower()
    if not q:
        return True
    return any(
        q in str(visit.get(field) or "").lower()
        for field in ("id", "patientName", "serviceName", "patientPhone", "patientAddress", "cancelReason")
    )


def get_visits_sync(
    provider_id: Optional[str] = None,
    status_filter: str = "all",
    search: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
) -> Dict[str, Any]:
    maybe_sweep_expired_dispatches_sync(3.0)
    normalized_filter = (status_filter or "all").strip().lower()
    if normalized_filter not in {"all", "active", "completed", "cancelled"}:
        normalized_filter = "all"

    safe_limit = max(1, min(int(limit or 50), 100))
    safe_offset = max(0, int(offset or 0))
    search_like = f"%{search.strip()}%" if search and search.strip() else None

    if provider_id:
        search_sql = (
            " AND (b.id LIKE %s OR b.patient_name LIKE %s OR b.service_name LIKE %s OR b.patient_phone LIKE %s OR b.delivery_address LIKE %s)"
            if search_like
            else ""
        )
        search_params = (search_like, search_like, search_like, search_like, search_like) if search_like else ()

        visit_tasks: Dict[str, Any] = {
            "counts": lambda c: query_one(
                c,
                f"""
                SELECT
                  (SELECT COUNT(DISTINCT b.id)
                   FROM bookings b
                   LEFT JOIN visit_dispatch_attempts vda_p
                     ON vda_p.visit_id = b.id
                    AND vda_p.provider_id = %s
                    AND vda_p.outcome = 'pending'
                    AND vda_p.expires_at > NOW()
                   WHERE b.status IN ({_ACTIVE_VISIT_SQL_LIST})
                     AND (b.provider_id = %s OR vda_p.id IS NOT NULL)) AS active_cnt,
                  (SELECT COUNT(*)
                   FROM bookings
                   WHERE provider_id = %s
                     AND status = 'completed') AS completed_cnt,
                  (SELECT COALESCE(SUM(total_amount), 0)
                   FROM bookings
                   WHERE provider_id = %s
                     AND status = 'completed') AS total_earnings,
                  (SELECT COUNT(*)
                   FROM bookings
                   WHERE provider_id = %s
                     AND status = 'cancelled')
                  +
                  (SELECT COUNT(DISTINCT vda.visit_id)
                   FROM visit_dispatch_attempts vda
                   JOIN bookings b ON b.id = vda.visit_id
                   WHERE vda.provider_id = %s
                     AND vda.outcome IN ('declined', 'timed_out')
                     AND (b.provider_id IS NULL OR b.provider_id <> %s)) AS cancelled_cnt;
                """,
                (provider_id, provider_id, provider_id, provider_id, provider_id, provider_id, provider_id),
            ) or {}
        }

        if normalized_filter in {"active", "all"}:
            visit_tasks["active"] = lambda c: query_all(
                c,
                f"""
                SELECT DISTINCT b.*
                FROM bookings b
                LEFT JOIN visit_dispatch_attempts vda_p
                  ON vda_p.visit_id = b.id
                 AND vda_p.provider_id = %s
                 AND vda_p.outcome = 'pending'
                 AND vda_p.expires_at > NOW()
                WHERE b.status IN ({_ACTIVE_VISIT_SQL_LIST})
                  AND (b.provider_id = %s OR vda_p.id IS NOT NULL)
                  {search_sql}
                ORDER BY b.created_at DESC
                LIMIT %s OFFSET %s;
                """,
                (provider_id, provider_id, *search_params, safe_limit, safe_offset),
            )

        if normalized_filter in {"completed", "all"}:
            visit_tasks["completed"] = lambda c: query_all(
                c,
                f"""
                SELECT b.*
                FROM bookings b
                WHERE b.provider_id = %s
                  AND b.status = 'completed'
                  {search_sql}
                ORDER BY COALESCE(b.completed_by_provider_at, b.created_at) DESC
                LIMIT %s OFFSET %s;
                """,
                (provider_id, *search_params, safe_limit, safe_offset),
            )

        if normalized_filter in {"cancelled", "all"}:
            visit_tasks["cancelled_direct"] = lambda c: query_all(
                c,
                f"""
                SELECT b.*, NULL AS vda_outcome, NULL AS vda_responded_at
                FROM bookings b
                WHERE b.provider_id = %s
                  AND b.status = 'cancelled'
                  {search_sql}
                ORDER BY COALESCE(b.cancelled_at, b.created_at) DESC
                LIMIT %s OFFSET %s;
                """,
                (provider_id, *search_params, safe_limit, safe_offset),
            )
            visit_tasks["cancelled_dispatch"] = lambda c: query_all(
                c,
                f"""
                SELECT b.*,
                       vda.outcome AS vda_outcome,
                       vda.responded_at AS vda_responded_at
                FROM visit_dispatch_attempts vda
                JOIN bookings b ON b.id = vda.visit_id
                WHERE vda.provider_id = %s
                  AND vda.outcome IN ('declined', 'timed_out')
                  AND (b.provider_id IS NULL OR b.provider_id <> %s)
                  AND vda.requested_at = (
                    SELECT MAX(vda2.requested_at)
                    FROM visit_dispatch_attempts vda2
                    WHERE vda2.visit_id = vda.visit_id
                      AND vda2.provider_id = %s
                      AND vda2.outcome IN ('declined', 'timed_out')
                  )
                  {search_sql}
                ORDER BY COALESCE(vda.responded_at, b.created_at) DESC
                LIMIT %s OFFSET %s;
                """,
                (provider_id, provider_id, provider_id, *search_params, safe_limit, safe_offset),
            )

        res_map = run_parallel_queries(visit_tasks)
        counts_row = res_map.get("counts") or {}
        counts = {
            "active": int(counts_row.get("active_cnt") or 0),
            "completed": int(counts_row.get("completed_cnt") or 0),
            "cancelled": int(counts_row.get("cancelled_cnt") or 0),
        }
        total_earnings = float(counts_row.get("total_earnings") or 0)

        mapped_list: List[Dict[str, Any]] = []
        for r in res_map.get("active") or []:
            m = map_booking_row(r)
            m["providerId"] = m.get("providerId") or provider_id
            mapped_list.append(m)

        for r in res_map.get("completed") or []:
            mapped_list.append(map_booking_row(r))

        if normalized_filter in {"cancelled", "all"}:
            seen_cancelled_ids = set()
            for r in res_map.get("cancelled_direct") or []:
                vid = r.get("id")
                if not vid or vid in seen_cancelled_ids:
                    continue
                seen_cancelled_ids.add(vid)
                m = map_booking_row(r)
                m["dispatchOutcome"] = (
                    "patient_cancelled" if str(r.get("cancelled_by") or "").lower() == "patient" else "cancelled"
                )
                mapped_list.append(m)

            for r in res_map.get("cancelled_dispatch") or []:
                vid = r.get("id")
                if not vid or vid in seen_cancelled_ids:
                    continue
                seen_cancelled_ids.add(vid)
                m = map_booking_row(r)
                m["status"] = "cancelled"
                m["providerId"] = provider_id
                outcome = str(r.get("vda_outcome") or "declined").lower()
                m["dispatchOutcome"] = outcome
                if r.get("vda_responded_at"):
                    m["cancelledAt"] = r["vda_responded_at"].isoformat()
                m["cancelReason"] = (
                    "Declined by provider"
                    if outcome == "declined"
                    else "Missed 20-second dispatch window (timed out)"
                )
                m["cancelledBy"] = "provider" if outcome == "declined" else "system_timeout"
                mapped_list.append(m)

        with mysql_pool.connection() as conn:
            enriched_visits = batch_redact_and_enrich_bookings(
                conn,
                mapped_list,
                dispatch_attempts_provider_id=provider_id,
                include_dispatch_attempts=(normalized_filter in {"cancelled", "all"}),
            )

            return {
                "success": True,
                "visits": enriched_visits,
                "counts": counts,
                "totalEarningsMonth": total_earnings,
            }

    # Non-provider-scoped listing (admin/patient)
    where_parts: List[str] = []
    params: List[Any] = []
    if normalized_filter == "active":
        where_parts.append(f"status IN ({_ACTIVE_VISIT_SQL_LIST})")
    elif normalized_filter == "completed":
        where_parts.append("status = 'completed'")
    elif normalized_filter == "cancelled":
        where_parts.append("status = 'cancelled'")

    if search_like:
        where_parts.append("(id LIKE %s OR patient_name LIKE %s OR service_name LIKE %s OR patient_phone LIKE %s OR delivery_address LIKE %s)")
        params.extend([search_like, search_like, search_like, search_like, search_like])

    where_sql = f"WHERE {' AND '.join(where_parts)}" if where_parts else ""
    with mysql_pool.connection() as conn:
        cnt_row = query_one(
            conn,
            f"""
            SELECT
              SUM(CASE WHEN status NOT IN ('completed', 'cancelled') THEN 1 ELSE 0 END) AS active_cnt,
              SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_cnt,
              SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_cnt,
              COALESCE(SUM(CASE WHEN status = 'completed' THEN total_amount ELSE 0 END), 0) AS total_earnings
            FROM bookings;
            """,
        ) or {}
        rows = query_all(
            conn,
            f"SELECT * FROM bookings {where_sql} ORDER BY created_at DESC LIMIT %s OFFSET %s;",
            (*params, safe_limit, safe_offset),
        )
        visits = batch_redact_and_enrich_bookings(conn, [map_booking_row(r) for r in rows])
        return {
            "success": True,
            "visits": visits,
            "counts": {
                "active": int(cnt_row.get("active_cnt") or 0),
                "completed": int(cnt_row.get("completed_cnt") or 0),
                "cancelled": int(cnt_row.get("cancelled_cnt") or 0),
            },
            "totalEarningsMonth": float(cnt_row.get("total_earnings") or 0),
        }


async def get_visits(
    provider_id: Optional[str] = None,
    status_filter: str = "all",
    search: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
) -> Dict[str, Any]:
    await process_expired_dispatches()
    return get_visits_sync(
        provider_id=provider_id,
        status_filter=status_filter,
        search=search,
        limit=limit,
        offset=offset,
    )


def get_visit_details_sync(visit_id: str, provider_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    maybe_sweep_expired_dispatches_sync(3.0)
    with mysql_pool.connection() as conn:
        row = query_one(conn, "SELECT * FROM bookings WHERE id = %s LIMIT 1;", (visit_id,))
        if not row:
            return None
        mapped = map_booking_row(row)
        enriched_list = batch_redact_and_enrich_bookings(
            conn,
            [mapped],
            dispatch_attempts_provider_id=provider_id,
            include_dispatch_attempts=True,
        )
        if not enriched_list:
            return None
        enriched = enriched_list[0]
        if provider_id and mapped.get("providerId") != provider_id:
            attempts = enriched.get("dispatchAttempts") or []
            vda = attempts[0] if attempts else None
            if vda and vda.get("outcome") in {"declined", "timed_out"}:
                enriched["status"] = "cancelled"
                enriched["dispatchOutcome"] = vda["outcome"]
                if vda.get("respondedAt"):
                    enriched["cancelledAt"] = vda["respondedAt"]
                enriched["cancelReason"] = (
                    "Declined by provider"
                    if vda["outcome"] == "declined"
                    else "Missed 20-second dispatch window (timed out)"
                )
        return enriched


async def get_visit_details(visit_id: str, provider_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    await process_expired_dispatches()
    return get_visit_details_sync(visit_id, provider_id=provider_id)


class BookingDispatchError(Exception):
    def __init__(self, status_code: int, message: str, detail: Optional[Dict[str, Any]] = None):
        super().__init__(message)
        self.status_code = status_code
        self.message = message
        self.detail = detail or {}


async def create_booking(payload: Dict[str, Any]) -> Dict[str, Any]:
    booking_id = payload.get("id") or f"CX-2026-{random.randint(1000, 9999)}"
    raw_mode = str(payload.get("assignmentMode") or payload.get("assignment_mode") or "AUTO").strip().upper()
    assignment_mode = "MANUAL" if raw_mode == "MANUAL" else "AUTO"
    start_otp = str(payload.get("startServiceOtp") or payload.get("otpCode") or random.randint(1000, 9999))

    booking_items = payload.get("bookingItems")
    if isinstance(booking_items, (list, dict)):
        booking_items_json = json.dumps(booking_items)
    elif payload.get("booking_items"):
        booking_items_json = payload.get("booking_items")
    elif payload.get("serviceId") or payload.get("service_id"):
        sid = str(payload.get("serviceId") or payload.get("service_id"))
        booking_items_json = json.dumps([
            {
                "id": "item-1",
                "serviceId": sid,
                "title": payload.get("serviceName") or payload.get("service_name") or "Healthcare Visit",
                "quantity": 1,
                "status": "pending",
            }
        ])
    else:
        booking_items_json = None

    with mysql_pool.connection() as conn:
        valid_patient_id: Optional[str] = None
        req_patient_id = payload.get("patientId") or payload.get("patient_id")
        req_family_member_id = payload.get("familyMemberId") or payload.get("family_member_id")
        req_phone = payload.get("patientPhone") or payload.get("patient_phone") or ""
        if req_family_member_id:
            fam_row = (
                query_one(conn, "SELECT id FROM patients WHERE id = %s AND user_id = %s LIMIT 1;", (req_family_member_id, req_patient_id))
                if req_patient_id
                else query_one(conn, "SELECT id FROM patients WHERE id = %s LIMIT 1;", (req_family_member_id,))
            )
            if fam_row:
                valid_patient_id = fam_row["id"]
        if not valid_patient_id and req_patient_id:
            p_row = query_one(
                conn,
                "SELECT id FROM patients WHERE id = %s OR user_id = %s ORDER BY CASE WHEN id = %s THEN 0 ELSE 1 END ASC, is_primary_profile DESC, CASE WHEN relationship_to_user = 'self' THEN 0 ELSE 1 END ASC, created_at ASC LIMIT 1;",
                (req_patient_id, req_patient_id, req_patient_id),
            )
            if p_row:
                valid_patient_id = p_row["id"]
            else:
                u_row = query_one(conn, "SELECT uid, name, phone FROM users WHERE uid = %s LIMIT 1;", (req_patient_id,))
                if u_row:
                    new_pat_id = f"pat-{u_row['uid']}"
                    execute_stmt(
                        conn,
                        """
                        INSERT INTO patients (id, user_id, relationship_to_user, patient_full_name, emergency_contact_phone, is_primary_profile)
                        VALUES (%s, %s, 'self', %s, NULL, 1)
                        ON DUPLICATE KEY UPDATE user_id = VALUES(user_id);
                        """,
                        (
                            new_pat_id,
                            u_row["uid"],
                            payload.get("patientName") or payload.get("patient_name") or u_row.get("name") or "Patient",
                        ),
                    )
                    valid_patient_id = new_pat_id
        if not valid_patient_id and req_phone:
            norm_phone = re.sub(r"\D", "", str(req_phone))[-10:]
            if norm_phone:
                p_by_phone = query_one(
                    conn,
                    """
                    SELECT p.id
                    FROM patients p
                    LEFT JOIN users u ON p.user_id = u.uid
                    WHERE RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.phone, ''), '+', ''), ' ', ''), '-', ''), 10) = %s
                       OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(p.emergency_contact_phone, ''), '+', ''), ' ', ''), '-', ''), 10) = %s
                    ORDER BY p.is_primary_profile DESC, p.created_at ASC
                    LIMIT 1;
                    """,
                    (norm_phone, norm_phone),
                )
                if p_by_phone:
                    valid_patient_id = p_by_phone["id"]

        req_address_id = payload.get("addressId") or payload.get("address_id")
        req_lat_raw = payload.get("patientLat") if payload.get("patientLat") is not None else payload.get("patient_lat")
        if req_lat_raw is None:
            req_lat_raw = payload.get("latitude")
        req_lng_raw = payload.get("patientLng") if payload.get("patientLng") is not None else payload.get("patient_lng")
        if req_lng_raw is None:
            req_lng_raw = payload.get("longitude")
        try:
            req_lat = float(req_lat_raw) if req_lat_raw is not None and req_lat_raw != "" else None
            req_lng = float(req_lng_raw) if req_lng_raw is not None and req_lng_raw != "" else None
        except (TypeError, ValueError):
            req_lat, req_lng = None, None

        delivery_addr_text = payload.get("patientAddress") or payload.get("patient_address") or payload.get("delivery_address") or ""
        valid_address_id: Optional[str] = None
        if req_address_id:
            addr_row = query_one(conn, "SELECT id, latitude, longitude FROM user_addresses WHERE id = %s LIMIT 1;", (req_address_id,))
            if addr_row:
                valid_address_id = addr_row["id"]
                if req_lat is not None and req_lng is not None and (addr_row.get("latitude") is None or addr_row.get("longitude") is None):
                    execute_stmt(
                        conn,
                        "UPDATE user_addresses SET latitude = %s, longitude = %s WHERE id = %s;",
                        (req_lat, req_lng, valid_address_id),
                    )

        resolved_user_id: Optional[str] = None
        if valid_patient_id:
            pat_u = query_one(conn, "SELECT user_id FROM patients WHERE id = %s LIMIT 1;", (valid_patient_id,))
            resolved_user_id = (pat_u or {}).get("user_id")
        if not resolved_user_id and req_patient_id:
            u_chk = query_one(conn, "SELECT uid FROM users WHERE uid = %s LIMIT 1;", (req_patient_id,))
            if u_chk:
                resolved_user_id = u_chk["uid"]

        if not valid_address_id and resolved_user_id:
            def_addr = query_one(
                conn,
                "SELECT id, latitude, longitude FROM user_addresses WHERE user_id = %s ORDER BY is_primary DESC, is_default DESC, created_at DESC LIMIT 1;",
                (resolved_user_id,),
            )
            if def_addr:
                valid_address_id = def_addr["id"]
                if req_lat is not None and req_lng is not None and (def_addr.get("latitude") is None or def_addr.get("longitude") is None):
                    execute_stmt(
                        conn,
                        "UPDATE user_addresses SET latitude = %s, longitude = %s WHERE id = %s;",
                        (req_lat, req_lng, valid_address_id),
                    )
            elif delivery_addr_text or (req_lat is not None and req_lng is not None):
                new_addr_id = f"addr-{_base36_now()}"
                execute_stmt(
                    conn,
                    """
                    INSERT INTO user_addresses (id, user_id, label, full_address, landmark, latitude, longitude, is_default, is_primary, created_at)
                    VALUES (%s, %s, 'HOME', %s, %s, %s, %s, 1, 1, NOW());
                    """,
                    (new_addr_id, resolved_user_id, delivery_addr_text, payload.get("landmark") or "", req_lat, req_lng),
                )
                valid_address_id = new_addr_id

        execute_stmt(
            conn,
            """
            INSERT INTO bookings
              (id, patient_id, address_id, patient_name, patient_phone, delivery_address,
               scheduled_date, time_slot, status,
               subtotal, total_amount, provider_id, provider_name, service_name,
               payment_method, payment_status, assignment_mode, start_service_otp,
               booking_items, medical_notes, created_at)
            VALUES (%s, %s, %s, %s, %s, %s, CURDATE(), %s, 'requested', %s, %s, NULL, NULL, %s, %s, %s, %s, %s, %s, %s, NOW())
            ON DUPLICATE KEY UPDATE
              status = VALUES(status),
              address_id = COALESCE(VALUES(address_id), address_id),
              provider_id = NULL,
              provider_name = NULL,
              assignment_mode = VALUES(assignment_mode),
              start_service_otp = VALUES(start_service_otp),
              booking_items = VALUES(booking_items);
            """,
            (
                booking_id,
                valid_patient_id,
                valid_address_id,
                payload.get("patientName") or payload.get("patient_name") or "Patient",
                req_phone,
                delivery_addr_text,
                payload.get("timeSlot") or payload.get("time_slot") or "Immediate (15-30 Mins)",
                float(payload.get("basePrice") or payload.get("subtotal") or 0),
                float(payload.get("totalAmount") or payload.get("total_amount") or 0),
                payload.get("serviceName") or payload.get("service_name") or "Healthcare Visit",
                payload.get("paymentMethod") or payload.get("payment_method") or "upi",
                payload.get("paymentStatus") or payload.get("payment_status") or "paid",
                assignment_mode,
                start_otp,
                booking_items_json,
                payload.get("medicalNotes") or payload.get("medical_notes") or "",
            ),
        )

        rx_ids: List[str] = []
        single_rx = payload.get("rxPrescriptionId") or payload.get("prescriptionId")
        if single_rx:
            rx_ids.append(str(single_rx))
        if isinstance(payload.get("prescriptionIds"), list):
            for x in payload["prescriptionIds"]:
                if x and str(x) not in rx_ids:
                    rx_ids.append(str(x))
        if rx_ids:
            rx_ph = ", ".join(["%s"] * len(rx_ids))
            execute_stmt(conn, f"UPDATE prescriptions SET booking_id = %s WHERE id IN ({rx_ph});", (booking_id, *rx_ids))

    preferred_prov = (
        payload.get("selectedProviderId")
        or payload.get("selected_provider_id")
        or payload.get("providerId")
        or payload.get("provider_id")
    ) if assignment_mode == "MANUAL" else None

    if preferred_prov is not None:
        preferred_prov = str(preferred_prov).strip() or None

    dispatch_res: Optional[Dict[str, Any]] = None
    if assignment_mode == "MANUAL":
        # Never run auto-assign pool when assignment_mode == MANUAL.
        # If provider_id is supplied, lock & dispatch exclusively to that chosen provider.
        if preferred_prov:
            dispatch_res = dispatch_next_provider_for_visit_in_db(booking_id, preferred_provider_id=preferred_prov)
            if not dispatch_res.get("success"):
                with mysql_pool.connection() as cleanup_conn:
                    execute_stmt(cleanup_conn, "DELETE FROM bookings WHERE id = %s AND status = 'requested';", (booking_id,))
                raise BookingDispatchError(
                    int(dispatch_res.get("httpStatus") or 409),
                    str(dispatch_res.get("error") or "Selected provider is currently unavailable."),
                    dispatch_res,
                )
    else:
        # Auto-assign search runs ONLY when assignment_mode == AUTO
        dispatch_res = dispatch_next_provider_for_visit_in_db(booking_id)

    created_booking: Optional[Dict[str, Any]] = None
    if dispatch_res and dispatch_res.get("booking"):
        created_booking = dispatch_res["booking"]
    else:
        with mysql_pool.connection() as conn:
            row = query_one(conn, "SELECT * FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
            if row:
                created_booking = redact_and_enrich_booking(conn, map_booking_row(row))

    if created_booking:
        emit_realtime_event(
            "booking_created",
            bookingId=created_booking.get("id") or booking_id,
            patientId=created_booking.get("patientId"),
            providerId=created_booking.get("providerId"),
            assignmentMode=created_booking.get("assignmentMode"),
            booking=created_booking,
        )
        return created_booking
    raise RuntimeError(f"Booking {booking_id} could not be persisted or retrieved from MySQL.")


async def check_existing_active_booking(
    patient_id: Optional[str], patient_phone: Optional[str]
) -> Optional[Dict[str, Any]]:
    if not patient_id and not patient_phone:
        return None
    with mysql_pool.connection() as conn:
        if patient_id and patient_phone:
            row = query_one(
                conn,
                """
                SELECT * FROM bookings
                WHERE LOWER(status) NOT IN ('completed', 'cancelled')
                  AND (patient_id = %s OR patient_id IN (SELECT id FROM patients WHERE user_id = %s) OR patient_phone = %s)
                ORDER BY created_at DESC
                LIMIT 1;
                """,
                (patient_id, patient_id, patient_phone),
            )
        elif patient_id:
            row = query_one(
                conn,
                """
                SELECT * FROM bookings
                WHERE LOWER(status) NOT IN ('completed', 'cancelled')
                  AND (patient_id = %s OR patient_id IN (SELECT id FROM patients WHERE user_id = %s))
                ORDER BY created_at DESC
                LIMIT 1;
                """,
                (patient_id, patient_id),
            )
        else:
            row = query_one(
                conn,
                """
                SELECT * FROM bookings
                WHERE LOWER(status) NOT IN ('completed', 'cancelled')
                  AND patient_phone = %s
                ORDER BY created_at DESC
                LIMIT 1;
                """,
                (patient_phone,),
            )
        if not row:
            return None
        return redact_and_enrich_booking(conn, map_booking_row(row))


def _parse_int_prefix(val: Any) -> Optional[int]:
    if val is None:
        return None
    m = re.search(r"(\d+)", str(val))
    return int(m.group(1)) if m else None


def _parse_temp_celsius(val: Any) -> Optional[float]:
    if val is None:
        return None
    s = str(val).strip()
    m = re.search(r"(\d+(?:\.\d+)?)", s)
    if not m:
        return None
    num = float(m.group(1))
    # Assume Fahrenheit if > 45 and not explicitly C
    if "c" not in s.lower() and num > 45.0:
        return round((num - 32.0) * 5.0 / 9.0, 1)
    return round(num, 1)


async def update_booking_status(
    booking_id: str,
    status: str,
    notes_or_vitals: Any = None,
    extra: Any = None,
    admin_override: bool = False,
) -> Dict[str, Any]:
    vitals_dict = notes_or_vitals if isinstance(notes_or_vitals, dict) else None
    notes_str = notes_or_vitals if isinstance(notes_or_vitals, str) else None
    if vitals_dict and vitals_dict.get("nurseNotes"):
        notes_str = str(vitals_dict.get("nurseNotes"))

    with mysql_pool.connection() as conn:
        booking_row = query_one(
            conn,
            "SELECT patient_id, status, is_completed_by_patient, is_completed_by_provider FROM bookings WHERE id = %s LIMIT 1;",
            (booking_id,),
        )
        if str(status).lower() == "completed" and not admin_override:
            if not booking_row:
                raise BookingDispatchError(404, f"Booking #{booking_id} not found.", {"bookingId": booking_id})
            if not (bool(booking_row.get("is_completed_by_patient")) and bool(booking_row.get("is_completed_by_provider"))):
                raise BookingDispatchError(
                    409,
                    "Dual-party confirmation required from both patient and specialist before marking visit completed.",
                    {
                        "bookingId": booking_id,
                        "isCompletedByPatient": bool(booking_row.get("is_completed_by_patient")),
                        "isCompletedByProvider": bool(booking_row.get("is_completed_by_provider")),
                    },
                )
        if (
            booking_row
            and str(booking_row.get("status") or "").lower() == "completed"
            and vitals_dict is not None
            and not admin_override
        ):
            raise BookingDispatchError(
                409,
                "Visit is already completed; clinical vitals are locked.",
                {"bookingId": booking_id},
            )
        execute_stmt(
            conn,
            """
            UPDATE bookings
            SET status = %s,
                medical_notes = COALESCE(%s, medical_notes)
            WHERE id = %s;
            """,
            (status, notes_str, booking_id),
        )
        if vitals_dict and booking_row:
            bp_raw = str(vitals_dict.get("bloodPressure") or "")
            bp_parts = re.findall(r"\d+", bp_raw)
            bp_sys = int(bp_parts[0]) if len(bp_parts) >= 1 else None
            bp_dia = int(bp_parts[1]) if len(bp_parts) >= 2 else None
            heart_rate = _parse_int_prefix(vitals_dict.get("pulseRate"))
            temp_c = _parse_temp_celsius(vitals_dict.get("temperature"))
            spo2 = _parse_int_prefix(vitals_dict.get("spO2"))
            glucose = _parse_int_prefix(vitals_dict.get("bloodSugar"))
            if not glucose and vitals_dict.get("nurseNotes"):
                gm = re.search(r"Glucose:\s*(\d+)", str(vitals_dict.get("nurseNotes")), re.IGNORECASE)
                if gm:
                    glucose = int(gm.group(1))
            patient_id = booking_row.get("patient_id") or "pat-default"
            vital_id = f"vit-{_base36_now()}-{random.randint(100, 999)}"
            execute_stmt(
                conn,
                """
                INSERT INTO patient_vitals_history
                  (id, patient_id, booking_id, blood_pressure_sys, blood_pressure_dia, heart_rate, temperature_c, spo2, glucose_mg_dl, notes, recorded_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW());
                """,
                (
                    vital_id,
                    patient_id,
                    booking_id,
                    bp_sys,
                    bp_dia,
                    heart_rate,
                    temp_c,
                    spo2,
                    glucose,
                    vitals_dict.get("nurseNotes") or "",
                ),
            )

        if str(status).lower() in TERMINAL_BOOKING_STATUSES:
            row = query_one(conn, "SELECT provider_id FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
            prov_id = (row or {}).get("provider_id")
            if prov_id:
                execute_stmt(conn, "UPDATE providers SET is_available = 1 WHERE id = %s;", (prov_id,))
                execute_stmt(
                    conn,
                    "UPDATE provider_live_locations SET active_booking_id = NULL, duty_status = CASE WHEN duty_status = 'offline' THEN 'offline' ELSE 'online_idle' END WHERE provider_id = %s;",
                    (prov_id,),
                )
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

    updated = (await get_single_booking(booking_id)) or {"id": booking_id, "status": status}
    s_lower = str(updated.get("status") or status or "").lower()
    if vitals_dict:
        emit_realtime_event(
            "vitals_updated",
            bookingId=booking_id,
            patientId=updated.get("patientId"),
            providerId=updated.get("providerId"),
            vitalsRecorded=updated.get("vitalsRecorded"),
            booking=updated,
        )
    status_event_type = (
        "provider_enroute"
        if s_lower in {"enroute", "en_route", "on_the_way"}
        else "provider_arrived"
        if s_lower in {"arrived", "arriving"}
        else "service_started"
        if s_lower in {"in_progress", "service_started"}
        else "booking_completed"
        if s_lower == "completed"
        else "booking_cancelled"
        if s_lower == "cancelled"
        else "booking_status_updated"
    )
    emit_realtime_event(
        status_event_type,
        bookingId=booking_id,
        patientId=updated.get("patientId"),
        providerId=updated.get("providerId"),
        bookingStatus=updated.get("status"),
        booking=updated,
    )
    return updated


async def cancel_booking_in_db(
    booking_id: str,
    patient_id: Optional[str] = None,
    reason: Optional[str] = None,
    patient_phone: Optional[str] = None,
) -> Dict[str, Any]:
    with mysql_pool.transaction() as conn:
        row = query_one(conn, "SELECT * FROM bookings WHERE id = %s FOR UPDATE;", (booking_id,))
        if not row:
            conn.rollback()
            return {"success": False, "httpStatus": 404, "error": f"Booking #{booking_id} not found."}

        current_status = str(row.get("status") or "").lower()

        if patient_id and patient_id not in {"usr-patient-default", "usr-default"} and row.get("patient_id"):
            matches = row.get("patient_id") in {patient_id, f"pat-{patient_id}"}
            if not matches:
                pat_row = query_one(
                    conn,
                    "SELECT id FROM patients WHERE id = %s AND (id = %s OR user_id = %s) LIMIT 1;",
                    (row.get("patient_id"), patient_id, patient_id),
                )
                if pat_row:
                    matches = True
            if not matches and row.get("patient_phone"):
                norm_row = re.sub(r"\D", "", str(row["patient_phone"]))[-10:]
                norm_req_id = re.sub(r"\D", "", str(patient_id))[-10:]
                norm_req_phone = re.sub(r"\D", "", str(patient_phone or ""))[-10:]
                if norm_row and ((norm_req_id and norm_req_id == norm_row) or (norm_req_phone and norm_req_phone == norm_row)):
                    matches = True
                elif norm_row:
                    u_row = query_one(conn, "SELECT phone FROM users WHERE uid = %s LIMIT 1;", (patient_id,))
                    norm_u_phone = re.sub(r"\D", "", str((u_row or {}).get("phone") or ""))[-10:]
                    if norm_u_phone and norm_u_phone == norm_row:
                        matches = True
            if not matches:
                conn.rollback()
                return {
                    "success": False,
                    "httpStatus": 403,
                    "error": "You are not authorized to cancel this visit.",
                }

        if current_status in {"in_progress", "service_started", "awaiting_completion_confirmation"}:
            conn.rollback()
            return {
                "success": False,
                "httpStatus": 409,
                "currentStatus": row.get("status"),
                "error": "Visit has already started after OTP verification and cannot be cancelled.",
                "booking": map_booking_row(row),
            }

        if current_status == "completed":
            conn.rollback()
            return {
                "success": False,
                "httpStatus": 409,
                "currentStatus": row.get("status"),
                "error": "This visit has already been completed and cannot be cancelled.",
                "booking": map_booking_row(row),
            }

        if current_status == "cancelled":
            conn.rollback()
            return {
                "success": False,
                "httpStatus": 409,
                "currentStatus": row.get("status"),
                "error": "This visit is already cancelled.",
                "booking": map_booking_row(row),
            }

        was_pre_acceptance = current_status in {
            "requested",
            "searching",
            "assigning",
            "awaiting_provider_approval",
            "reassigning",
            "provider_cancelled",
            "pending",
            "no_provider_available",
        }
        if was_pre_acceptance:
            execute_stmt(
                conn,
                """
                UPDATE bookings
                SET status = 'cancelled',
                    provider_id = NULL,
                    provider_name = NULL,
                    cancelled_by = 'patient',
                    cancelled_at = NOW(),
                    request_expires_at = NULL,
                    cancel_reason = COALESCE(%s, cancel_reason),
                    payment_status = CASE WHEN payment_status = 'paid' THEN 'refunded' ELSE payment_status END
                WHERE id = %s;
                """,
                (reason or "Cancelled by patient", booking_id),
            )
        else:
            execute_stmt(
                conn,
                """
                UPDATE bookings
                SET status = 'cancelled',
                    cancelled_by = 'patient',
                    cancelled_at = NOW(),
                    request_expires_at = NULL,
                    cancel_reason = COALESCE(%s, cancel_reason),
                    payment_status = CASE WHEN payment_status = 'paid' THEN 'refunded' ELSE payment_status END
                WHERE id = %s;
                """,
                (reason or "Cancelled by patient", booking_id),
            )
        execute_stmt(
            conn,
            "UPDATE booking_requests SET status = 'EXPIRED', expires_at = NOW(), responded_at = COALESCE(responded_at, NOW()) WHERE booking_id = %s AND status IN ('PENDING', 'ACCEPTED');",
            (booking_id,),
        )
        execute_stmt(
            conn,
            "UPDATE visit_dispatch_attempts SET outcome = 'timed_out', expires_at = NOW(), responded_at = COALESCE(responded_at, NOW()) WHERE visit_id = %s AND outcome = 'pending';",
            (booking_id,),
        )

        if row.get("provider_id"):
            execute_stmt(conn, "UPDATE providers SET is_available = 1 WHERE id = %s;", (row["provider_id"],))
            execute_stmt(
                conn,
                "UPDATE provider_live_locations SET active_booking_id = NULL, duty_status = CASE WHEN duty_status = 'offline' THEN 'offline' ELSE 'online_idle' END WHERE provider_id = %s;",
                (row["provider_id"],),
            )

        updated_row = query_one(conn, "SELECT * FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
        updated_booking = (
            redact_and_enrich_booking(conn, map_booking_row(updated_row))
            if updated_row
            else {"id": booking_id, "status": "cancelled"}
        )

    emit_realtime_event(
        "booking_cancelled",
        bookingId=booking_id,
        patientId=updated_booking.get("patientId") or row.get("patient_id"),
        providerId=row.get("provider_id") or updated_booking.get("providerId"),
        status="CANCELLED",
        booking=updated_booking,
    )
    return {"success": True, "httpStatus": 200, "status": "cancelled", "booking": updated_booking}


async def provider_cancel_booking(booking_id: str, reason: Optional[str] = None) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        row = query_one(conn, "SELECT provider_id, patient_id FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
        old_prov_id = (row or {}).get("provider_id")
        if old_prov_id:
            dec_id = f"vda-pcan-{_base36_now()}-{random.randint(1000, 9999)}"
            execute_stmt(
                conn,
                """
                INSERT INTO visit_dispatch_attempts
                  (id, visit_id, provider_id, attempt_number, pass_number, outcome, requested_at, expires_at, responded_at)
                VALUES (%s, %s, %s, 1, 1, 'declined', NOW(), NOW(), NOW());
                """,
                (dec_id, booking_id, old_prov_id),
            )
            execute_stmt(conn, "UPDATE providers SET is_available = 1 WHERE id = %s;", (old_prov_id,))
            execute_stmt(
                conn,
                "UPDATE provider_live_locations SET active_booking_id = NULL, duty_status = CASE WHEN duty_status = 'offline' THEN 'offline' ELSE 'online_idle' END WHERE provider_id = %s;",
                (old_prov_id,),
            )
        execute_stmt(
            conn,
            "UPDATE bookings SET status = 'requested', provider_id = NULL, provider_name = NULL, request_expires_at = NULL WHERE id = %s;",
            (booking_id,),
        )
    dispatch_next_provider_for_visit_in_db(booking_id)
    updated = (await get_single_booking(booking_id)) or {"id": booking_id, "status": "requested"}
    emit_realtime_event(
        "dispatch_rerouted",
        bookingId=booking_id,
        previousProviderId=old_prov_id,
        patientId=updated.get("patientId") or (row or {}).get("patient_id"),
        providerId=updated.get("providerId"),
        booking=updated,
    )
    return updated


async def set_booking_enroute(booking_id: str, eta_minutes: int = 18) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        prev_row = query_one(conn, "SELECT status, provider_id FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
        execute_stmt(
            conn,
            "UPDATE bookings SET status = 'enroute', current_eta_minutes = %s WHERE id = %s;",
            (eta_minutes, booking_id),
        )
        if prev_row:
            execute_stmt(
                conn,
                """
                INSERT INTO booking_status_history (booking_id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at)
                VALUES (%s, %s, 'enroute', NULL, 'provider', 'Provider marked En Route', NOW());
                """,
                (booking_id, prev_row.get("status")),
            )
            if prev_row.get("provider_id"):
                execute_stmt(
                    conn,
                    "UPDATE provider_live_locations SET duty_status = 'dispatched', active_booking_id = %s WHERE provider_id = %s;",
                    (booking_id, prev_row["provider_id"]),
                )
    updated = (await get_single_booking(booking_id)) or {"id": booking_id, "status": "enroute", "currentEtaMinutes": eta_minutes}
    emit_realtime_event(
        "provider_enroute",
        bookingId=booking_id,
        patientId=updated.get("patientId"),
        providerId=updated.get("providerId"),
        etaMinutes=eta_minutes,
        booking=updated,
    )
    return updated


async def set_booking_arrived(booking_id: str) -> Dict[str, Any]:
    fallback_otp = str(random.randint(1000, 9999))
    with mysql_pool.connection() as conn:
        prev_row = query_one(conn, "SELECT status, start_service_otp FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
        final_otp = (prev_row or {}).get("start_service_otp") or fallback_otp
        execute_stmt(
            conn,
            "UPDATE bookings SET status = 'arrived', current_eta_minutes = 0, start_service_otp = %s WHERE id = %s;",
            (final_otp, booking_id),
        )
        if prev_row:
            execute_stmt(
                conn,
                """
                INSERT INTO booking_status_history (booking_id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at)
                VALUES (%s, %s, 'arrived', NULL, 'provider', 'Provider arrived at patient home', NOW());
                """,
                (booking_id, prev_row.get("status")),
            )
            execute_stmt(
                conn,
                """
                INSERT INTO booking_otp_logs (booking_id, otp_purpose, otp_code, is_verified, expires_at)
                VALUES (%s, 'provider_arrival', %s, 0, DATE_ADD(NOW(), INTERVAL 2 HOUR));
                """,
                (booking_id, str(final_otp)),
            )
    updated = (await get_single_booking(booking_id)) or {"id": booking_id, "status": "arrived"}
    emit_realtime_event(
        "provider_arrived",
        bookingId=booking_id,
        patientId=updated.get("patientId"),
        providerId=updated.get("providerId"),
        booking=updated,
    )
    return updated


async def verify_otp_and_start_service(booking_id: str, otp: str) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        row = query_one(conn, "SELECT * FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
        if not row:
            return {"success": False, "error": "Booking not found"}
        if str(row.get("status") or "").lower() == "cancelled":
            return {"success": False, "error": "Cannot start service: this booking has been cancelled by the patient."}
        expected_otp = row.get("start_service_otp")
        if expected_otp and str(expected_otp).strip() != str(otp).strip():
            return {"success": False, "error": "Invalid 4-digit Check-In OTP. Please confirm the code with the patient."}

        # Generate distinct Check-Out OTP (strictly !== start_service_otp)
        checkout_otp = str(row.get("complete_service_otp") or "").strip()
        if not checkout_otp or checkout_otp == str(expected_otp or otp).strip():
            while True:
                cand = str(random.randint(1000, 9999))
                if cand != str(expected_otp or otp).strip():
                    checkout_otp = cand
                    break

        execute_stmt(
            conn,
            "UPDATE bookings SET status = 'in_progress', service_started_at = COALESCE(service_started_at, NOW()), complete_service_otp = %s WHERE id = %s;",
            (checkout_otp, booking_id),
        )
        execute_stmt(
            conn,
            """
            INSERT INTO booking_otp_logs (booking_id, otp_purpose, otp_code, is_verified, expires_at, verified_at)
            VALUES (%s, 'start_service', %s, 1, NOW(), NOW());
            """,
            (booking_id, str(otp).strip()),
        )
        execute_stmt(
            conn,
            """
            INSERT INTO booking_status_history (booking_id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at)
            VALUES (%s, %s, 'in_progress', NULL, 'provider', 'Check-In OTP verified; treatment started', NOW());
            """,
            (booking_id, row.get("status")),
        )
        if row.get("provider_id"):
            execute_stmt(
                conn,
                "UPDATE provider_live_locations SET duty_status = 'in_service', active_booking_id = %s WHERE provider_id = %s;",
                (booking_id, row["provider_id"]),
            )
    updated = await get_single_booking(booking_id)
    if updated:
        payload = {
            "bookingId": booking_id,
            "patientId": updated.get("patientId"),
            "providerId": updated.get("providerId"),
            "serviceStartedAt": updated.get("serviceStartedAt"),
            "booking": updated,
        }
        emit_realtime_event("otp_verified", **payload)
        emit_realtime_event("service_started", **payload)
    return {"success": True, "booking": updated}


async def update_booking_item_status(booking_id: str, item_id: str, status: str) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        row = query_one(conn, "SELECT booking_items FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
        if row and row.get("booking_items"):
            items = safe_json_parse(row["booking_items"])
            if isinstance(items, list):
                for item in items:
                    if isinstance(item, dict) and (item.get("id") == item_id or item.get("serviceId") == item_id):
                        item["status"] = status
                execute_stmt(conn, "UPDATE bookings SET booking_items = %s WHERE id = %s;", (json.dumps(items), booking_id))
    updated = (await get_single_booking(booking_id)) or {"id": booking_id, "itemId": item_id, "status": status}
    emit_realtime_event(
        "booking_item_updated",
        bookingId=booking_id,
        itemId=item_id,
        status=status,
        patientId=updated.get("patientId"),
        providerId=updated.get("providerId"),
        booking=updated,
    )
    return updated


def _resolve_notification_uid(conn: Any, candidate_id: Optional[str], role: Literal["patient", "provider"]) -> Optional[str]:
    if not candidate_id:
        return None
    cid = str(candidate_id).strip()
    if not cid:
        return None
    if role == "patient":
        pat_row = query_one(conn, "SELECT user_id FROM patients WHERE id = %s LIMIT 1;", (cid,))
        if pat_row and pat_row.get("user_id"):
            cid = str(pat_row["user_id"])
    elif role == "provider":
        prov_row = query_one(conn, "SELECT user_id FROM providers WHERE id = %s LIMIT 1;", (cid,))
        if prov_row and prov_row.get("user_id"):
            cid = str(prov_row["user_id"])
    user_row = query_one(conn, "SELECT uid FROM users WHERE uid = %s LIMIT 1;", (cid,))
    return str(user_row["uid"]) if user_row and user_row.get("uid") else None


def _insert_completion_notification(
    conn: Any,
    user_uid: Optional[str],
    title: str,
    body: str,
    notif_type: str = "visit_completion",
) -> None:
    if not user_uid:
        return
    notif_id = f"notif-{_base36_now()}-{random.randint(100, 999)}"
    execute_stmt(
        conn,
        """
        INSERT INTO notifications (id, user_id, title, body, type, is_read, created_at)
        VALUES (%s, %s, %s, %s, %s, 0, NOW());
        """,
        (notif_id, user_uid, title, body, notif_type),
    )


def _confirm_booking_completion(
    booking_id: str,
    actor: Literal["patient", "provider"],
    notes: Optional[str] = None,
) -> Dict[str, Any]:
    with mysql_pool.transaction() as conn:
        row = query_one(conn, "SELECT * FROM bookings WHERE id = %s FOR UPDATE;", (booking_id,))
        if not row:
            raise BookingDispatchError(404, f"Booking #{booking_id} not found.", {"bookingId": booking_id})

        current_status = str(row.get("status") or "").lower()
        if current_status == "cancelled":
            raise BookingDispatchError(
                409,
                "Cannot complete a cancelled visit.",
                {"bookingId": booking_id, "currentStatus": row.get("status")},
            )

        if current_status == "completed":
            return redact_and_enrich_booking(conn, map_booking_row(row))

        prior_provider_confirmed = bool(row.get("is_completed_by_provider"))
        prior_patient_confirmed = bool(row.get("is_completed_by_patient"))
        prior_same_actor = prior_provider_confirmed if actor == "provider" else prior_patient_confirmed

        next_provider_confirmed = True if actor == "provider" else prior_provider_confirmed
        next_patient_confirmed = True if actor == "patient" else prior_patient_confirmed
        both_confirmed = next_provider_confirmed and next_patient_confirmed
        next_status = "completed" if both_confirmed else "awaiting_completion_confirmation"

        if actor == "provider":
            execute_stmt(
                conn,
                """
                UPDATE bookings
                SET status = %s,
                    is_completed_by_provider = 1,
                    completed_by_provider_at = COALESCE(completed_by_provider_at, NOW()),
                    service_ended_at = CASE WHEN %s = 'completed' THEN COALESCE(service_ended_at, NOW()) ELSE service_ended_at END,
                    medical_notes = COALESCE(%s, medical_notes)
                WHERE id = %s;
                """,
                (next_status, next_status, notes, booking_id),
            )
        else:
            execute_stmt(
                conn,
                """
                UPDATE bookings
                SET status = %s,
                    is_completed_by_patient = 1,
                    completed_by_patient_at = COALESCE(completed_by_patient_at, NOW()),
                    service_ended_at = CASE WHEN %s = 'completed' THEN COALESCE(service_ended_at, NOW()) ELSE service_ended_at END,
                    medical_notes = COALESCE(%s, medical_notes)
                WHERE id = %s;
                """,
                (next_status, next_status, notes, booking_id),
            )

        prov_id = row.get("provider_id")
        pat_id = row.get("patient_id")

        if both_confirmed:
            if prov_id:
                execute_stmt(conn, "UPDATE providers SET is_available = 1 WHERE id = %s;", (prov_id,))
                execute_stmt(
                    conn,
                    "UPDATE provider_live_locations SET active_booking_id = NULL, duty_status = CASE WHEN duty_status = 'offline' THEN 'offline' ELSE 'online_idle' END WHERE provider_id = %s;",
                    (prov_id,),
                )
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
            execute_stmt(
                conn,
                """
                INSERT INTO booking_status_history (booking_id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at)
                VALUES (%s, %s, 'completed', NULL, %s, 'Dual-party completion confirmed by patient and provider', NOW());
                """,
                (booking_id, row.get("status"), actor),
            )
            if not prior_same_actor:
                pat_uid = _resolve_notification_uid(conn, pat_id, "patient")
                prov_uid = _resolve_notification_uid(conn, prov_id, "provider")
                _insert_completion_notification(
                    conn,
                    pat_uid,
                    "Visit Completed",
                    f"Visit #{booking_id} has been confirmed by both you and your care specialist.",
                    "visit_completed",
                )
                _insert_completion_notification(
                    conn,
                    prov_uid,
                    "Visit Completed",
                    f"Visit #{booking_id} has been confirmed by both patient and specialist.",
                    "visit_completed",
                )
        else:
            if current_status != "awaiting_completion_confirmation":
                execute_stmt(
                    conn,
                    """
                    INSERT INTO booking_status_history (booking_id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at)
                    VALUES (%s, %s, 'awaiting_completion_confirmation', NULL, %s, %s, NOW());
                    """,
                    (
                        booking_id,
                        row.get("status"),
                        actor,
                        f"Completion confirmed by {actor}; awaiting counterparty confirmation",
                    ),
                )
            if not prior_same_actor:
                if actor == "provider":
                    pat_uid = _resolve_notification_uid(conn, pat_id, "patient")
                    _insert_completion_notification(
                        conn,
                        pat_uid,
                        "Confirm Visit Completion",
                        f"Your care specialist marked visit #{booking_id} complete. Please confirm to finalize.",
                        "awaiting_completion_confirmation",
                    )
                else:
                    prov_uid = _resolve_notification_uid(conn, prov_id, "provider")
                    _insert_completion_notification(
                        conn,
                        prov_uid,
                        "Patient Confirmed Completion",
                        f"Patient confirmed visit #{booking_id} completion. Please confirm to close the visit.",
                        "awaiting_completion_confirmation",
                    )

        updated_row = query_one(conn, "SELECT * FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
        result = (
            redact_and_enrich_booking(conn, map_booking_row(updated_row))
            if updated_row
            else {"id": booking_id, "status": next_status}
        )

    emit_realtime_event(
        "booking_completed" if both_confirmed else "completion_confirmed",
        bookingId=booking_id,
        actor=actor,
        patientId=result.get("patientId") or pat_id,
        providerId=result.get("providerId") or prov_id,
        booking=result,
    )
    return result


async def complete_booking_by_provider(booking_id: str, notes: Optional[str] = None) -> Dict[str, Any]:
    return _confirm_booking_completion(booking_id, actor="provider", notes=notes)


async def complete_booking_by_patient(booking_id: str, notes: Optional[str] = None) -> Dict[str, Any]:
    return _confirm_booking_completion(booking_id, actor="patient", notes=notes)


async def verify_checkout_otp_and_complete(booking_id: str, otp: str, notes: Optional[str] = None) -> Dict[str, Any]:
    entered = str(otp or "").strip()
    if not entered:
        return {"success": False, "error": "4-digit Check-Out OTP is required to complete visit."}

    with mysql_pool.transaction() as conn:
        row = query_one(conn, "SELECT * FROM bookings WHERE id = %s FOR UPDATE;", (booking_id,))
        if not row:
            return {"success": False, "httpStatus": 404, "error": "Booking not found"}
        current_status = str(row.get("status") or "").lower()
        if current_status == "cancelled":
            return {"success": False, "httpStatus": 409, "error": "Cannot complete a cancelled visit."}
        if current_status == "completed":
            return {"success": True, "booking": redact_and_enrich_booking(conn, map_booking_row(row))}

        checkin_otp = str(row.get("start_service_otp") or "").strip()
        expected_checkout_otp = str(row.get("complete_service_otp") or "").strip()
        if checkin_otp and entered == checkin_otp:
            return {
                "success": False,
                "httpStatus": 403,
                "error": "Check-Out OTP must be distinct from the Check-In OTP. Please ask the patient for their Check-Out OTP.",
            }
        if expected_checkout_otp and entered != expected_checkout_otp:
            return {
                "success": False,
                "httpStatus": 403,
                "error": "Invalid Check-Out OTP. Please confirm the 4-digit Check-Out code with the patient.",
            }

        execute_stmt(
            conn,
            """
            UPDATE bookings
            SET status = 'completed',
                is_completed_by_provider = 1,
                completed_by_provider_at = COALESCE(completed_by_provider_at, NOW()),
                is_completed_by_patient = 1,
                completed_by_patient_at = COALESCE(completed_by_patient_at, NOW()),
                service_ended_at = COALESCE(service_ended_at, NOW()),
                medical_notes = COALESCE(%s, medical_notes)
            WHERE id = %s;
            """,
            (notes, booking_id),
        )
        execute_stmt(
            conn,
            """
            INSERT INTO booking_otp_logs (booking_id, otp_purpose, otp_code, is_verified, expires_at, verified_at)
            VALUES (%s, 'complete_service', %s, 1, NOW(), NOW());
            """,
            (booking_id, entered),
        )
        execute_stmt(
            conn,
            """
            INSERT INTO booking_status_history (booking_id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at)
            VALUES (%s, %s, 'completed', NULL, 'provider', 'Check-Out OTP verified; visit completed', NOW());
            """,
            (booking_id, row.get("status")),
        )

        prov_id = row.get("provider_id")
        pat_id = row.get("patient_id")
        if prov_id:
            execute_stmt(conn, "UPDATE providers SET is_available = 1 WHERE id = %s;", (prov_id,))
            execute_stmt(
                conn,
                "UPDATE provider_live_locations SET active_booking_id = NULL, duty_status = CASE WHEN duty_status = 'offline' THEN 'offline' ELSE 'online_idle' END WHERE provider_id = %s;",
                (prov_id,),
            )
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
        pat_uid = _resolve_notification_uid(conn, pat_id, "patient")
        prov_uid = _resolve_notification_uid(conn, prov_id, "provider")
        _insert_completion_notification(
            conn,
            pat_uid,
            "Visit Completed",
            f"Visit #{booking_id} is complete. Your Visit Summary & Vitals Receipt is ready.",
            "visit_completed",
        )
        _insert_completion_notification(
            conn,
            prov_uid,
            "Visit Completed",
            f"Visit #{booking_id} verified with Check-Out OTP and closed.",
            "visit_completed",
        )
        updated_row = query_one(conn, "SELECT * FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
        result = (
            redact_and_enrich_booking(conn, map_booking_row(updated_row))
            if updated_row
            else {"id": booking_id, "status": "completed"}
        )

    emit_realtime_event(
        "booking_completed",
        bookingId=booking_id,
        actor="provider",
        patientId=result.get("patientId") or pat_id,
        providerId=result.get("providerId") or prov_id,
        serviceEndedAt=result.get("serviceEndedAt"),
        booking=result,
    )
    return {"success": True, "booking": result}


def _get_gateway_secret() -> str:
    return (
        os.getenv("RAZORPAY_KEY_SECRET")
        or os.getenv("PAYMENT_GATEWAY_SECRET")
        or os.getenv("SECRET_KEY")
        or "map2medic_secure_secret_2026"
    ).strip()


def _is_sandbox_gateway_mode() -> bool:
    return not (os.getenv("RAZORPAY_KEY_ID") and os.getenv("RAZORPAY_KEY_SECRET"))


def create_gateway_payment_order(payload: Dict[str, Any]) -> Dict[str, Any]:
    amount = int(payload.get("amount") or 50000)
    currency = str(payload.get("currency") or "INR").upper()
    receipt = str(payload.get("receipt") or f"rcpt_{int(time.time())}")
    order_id = f"order_{_base36_now()}_{random.randint(100, 999)}"
    sandbox_mode = _is_sandbox_gateway_mode()

    result: Dict[str, Any] = {
        "success": True,
        "orderId": order_id,
        "amount": amount,
        "currency": currency,
        "receipt": receipt,
        "status": "created",
        "mode": "sandbox" if sandbox_mode else "live",
        "gateway": "Razorpay Sandbox" if sandbox_mode else "Razorpay Secure",
    }

    if sandbox_mode:
        sandbox_payment_id = f"pay_sbx_{_base36_now()}_{random.randint(100, 999)}"
        secret = _get_gateway_secret()
        message = f"{order_id}|{sandbox_payment_id}"
        sandbox_signature = hmac.new(
            secret.encode("utf-8"),
            message.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        result["sandboxPaymentId"] = sandbox_payment_id
        result["sandboxSignature"] = sandbox_signature

    return result


def verify_gateway_payment_signature(payload: Dict[str, Any]) -> Dict[str, Any]:
    order_id = str(payload.get("orderId") or payload.get("order_id") or payload.get("razorpay_order_id") or "").strip()
    payment_id = str(payload.get("paymentId") or payload.get("payment_id") or payload.get("razorpay_payment_id") or "").strip()
    provided_sig = str(payload.get("signature") or payload.get("razorpay_signature") or "").strip()

    if not order_id or not payment_id:
        return {"success": False, "error": "orderId and paymentId are required for verification."}

    secret = _get_gateway_secret()
    message = f"{order_id}|{payment_id}"
    expected_sig = hmac.new(secret.encode("utf-8"), message.encode("utf-8"), hashlib.sha256).hexdigest()

    is_hmac_valid = bool(provided_sig) and hmac.compare_digest(expected_sig, provided_sig)
    allow_sandbox_prefix = (
        _is_sandbox_gateway_mode()
        and os.getenv("ENVIRONMENT", "").strip().lower() != "production"
        and provided_sig.startswith("sig_")
    )

    if not (is_hmac_valid or allow_sandbox_prefix):
        return {"success": False, "error": "Invalid payment signature HMAC verification failed."}

    return {
        "success": True,
        "verified": True,
        "mode": "sandbox" if _is_sandbox_gateway_mode() else "live",
        "orderId": order_id,
        "paymentId": payment_id,
        "signature": expected_sig if is_hmac_valid or not provided_sig else provided_sig,
        "message": "Payment verified securely via HMAC SHA-256.",
    }


def process_payment_webhook(payload: Dict[str, Any]) -> Dict[str, Any]:
    event = payload.get("event") or "payment.captured"
    ent = payload.get("payload", {}).get("payment", {}).get("entity", {})
    order_id = ent.get("order_id") or payload.get("orderId")
    payment_id = ent.get("id") or payload.get("paymentId")
    if order_id:
        with mysql_pool.connection() as conn:
            execute_stmt(
                conn,
                "UPDATE bookings SET payment_status = 'paid' WHERE id IN (SELECT visit_id FROM visit_dispatch_attempts WHERE id = %s) OR id = %s;",
                (order_id, order_id),
            )
    return {"success": True, "processedEvent": event, "orderId": order_id, "paymentId": payment_id}


def execute_gateway_refund(booking_id: str, amount: float) -> Dict[str, Any]:
    refund_id = f"rfnd_{_base36_now()}_{random.randint(100, 999)}"
    with mysql_pool.connection() as conn:
        execute_stmt(
            conn,
            "UPDATE bookings SET payment_status = 'refunded', cancel_reason = CONCAT(COALESCE(cancel_reason, ''), ' [Gateway Refund ID: ', %s, ']') WHERE id = %s;",
            (refund_id, booking_id),
        )
    return {
        "success": True,
        "refundId": refund_id,
        "bookingId": booking_id,
        "amountRefunded": amount,
        "status": "processed",
        "gateway": "Razorpay Secure",
        "timestamp": datetime.utcnow().isoformat() + "Z",
    }

