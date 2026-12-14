import asyncio
import math
import random
import re
import time
from datetime import datetime, date
from typing import Any, Dict, List, Optional

from src.algorithms import calculate_eta_minutes, calculate_haversine_distance
from src.config import (
    ACCEPTANCE_WINDOW_SECONDS,
    ACTIVE_PROVIDER_BOOKING_STATUSES,
    PRE_ACCEPTANCE_REDACTION_STATUSES,
)
from src.database import (
    execute_stmt,
    is_mysql_disconnect_error,
    mysql_pool,
    query_all,
    query_one,
    run_parallel_queries,
    safe_json_parse,
)
from src.services.realtime import emit_realtime_event

ACTIVE_STATUS_SQL_LIST = ", ".join(f"'{s}'" for s in ACTIVE_PROVIDER_BOOKING_STATUSES)

OTP_VISIBLE_STATUSES = {
    "accepted",
    "assigned",
    "confirmed",
    "enroute",
    "en_route",
    "on_the_way",
    "arrived",
    "arriving",
}

CHECKOUT_OTP_VISIBLE_STATUSES = {
    "in_progress",
    "service_started",
    "awaiting_completion_confirmation",
}

PROVIDER_EXCLUSIVITY_SQL = f"""
  p.is_available = 1
  AND u.role = 'provider'
  AND COALESCE(u.account_status, 'active') = 'active'
  AND COALESCE(p.verification_status, 'pending_review') = 'approved'
  AND (p.license_expires_at IS NULL OR p.license_expires_at >= CURDATE())
  AND NOT EXISTS (
    SELECT 1 FROM provider_documents pd_rej
    WHERE pd_rej.provider_id = p.id
      AND pd_rej.status = 'rejected'
      AND NOT EXISTS (
        SELECT 1 FROM provider_documents pd_ok
        WHERE pd_ok.provider_id = p.id
          AND pd_ok.status = 'verified'
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM bookings b_act
    WHERE b_act.provider_id = p.id
      AND LOWER(b_act.status) IN ({ACTIVE_STATUS_SQL_LIST})
  )
  AND NOT EXISTS (
    SELECT 1 FROM visit_dispatch_attempts vda_act
    WHERE vda_act.provider_id = p.id
      AND vda_act.outcome = 'pending'
      AND vda_act.expires_at > NOW()
  )
  AND NOT EXISTS (
    SELECT 1 FROM booking_requests br_act
    WHERE br_act.provider_id = p.id
      AND br_act.status = 'PENDING'
      AND br_act.expires_at > NOW()
  )
"""

_sweep_lock: Optional[asyncio.Lock] = None
_last_sweep_ts: float = 0.0


def _get_sweep_lock() -> asyncio.Lock:
    global _sweep_lock
    if _sweep_lock is None:
        _sweep_lock = asyncio.Lock()
    return _sweep_lock


def _safe_iso(val: Any) -> Optional[str]:
    if val is None:
        return None
    if isinstance(val, datetime):
        if val.tzinfo is None:
            return f"{val.isoformat()}Z"
        return val.isoformat()
    if isinstance(val, date):
        return val.isoformat()
    return str(val)


def _safe_date_str(val: Any, fallback_val: Any = None) -> str:
    for cand in (val, fallback_val):
        if not cand:
            continue
        if isinstance(cand, datetime):
            return cand.date().isoformat()
        if isinstance(cand, date):
            return cand.isoformat()
        try:
            return str(cand)[:10]
        except Exception:
            continue
    return datetime.utcnow().date().isoformat()


def _base36_now() -> str:
    chars = "0123456789abcdefghijklmnopqrstuvwxyz"
    num = int(time.time() * 1000)
    out = []
    while num:
        num, rem = divmod(num, 36)
        out.append(chars[rem])
    return "".join(reversed(out)) or "0"


def map_booking_row(b: Dict[str, Any]) -> Dict[str, Any]:
    subtotal = float(b.get("subtotal") or 0)
    platform_fee = float(b.get("platform_fee") or 0)
    discount = float(b.get("discount") or 0)
    total_amount = float(b.get("total_amount") or 0)
    status_lower = str(b.get("status") or "").lower()
    raw_otp = str(b.get("start_service_otp") or "").strip() or None
    visible_otp = raw_otp if status_lower in OTP_VISIBLE_STATUSES else None
    raw_checkout_otp = str(b.get("complete_service_otp") or "").strip() or None
    visible_checkout_otp = raw_checkout_otp if status_lower in CHECKOUT_OTP_VISIBLE_STATUSES else None
    return {
        "id": b.get("id"),
        "patientId": b.get("patient_id"),
        "serviceId": b.get("service_id") or "",
        "serviceName": b.get("service_name") or "Healthcare Visit",
        "category": b.get("category") or "clinical_procedures",
        "serviceType": b.get("service_type") or "Home Visit",
        "patientName": b.get("patient_name") or "Patient User",
        "patientPhone": b.get("patient_phone") or "",
        "patientAddress": b.get("delivery_address") or "",
        "date": b.get("date") or _safe_date_str(b.get("scheduled_date"), b.get("created_at")),
        "timeSlot": b.get("time_slot") or "Immediate",
        "status": b.get("status"),
        "providerId": b.get("provider_id"),
        "providerName": b.get("provider_name"),
        "basePrice": subtotal,
        "platformFee": platform_fee,
        "discount": discount,
        "addons": [],
        "totalAmount": total_amount,
        "providerPayout": max(0.0, total_amount - platform_fee),
        "paymentMethod": b.get("payment_method") or "upi",
        "paymentStatus": b.get("payment_status") or "paid",
        "medicalNotes": b.get("medical_notes") or "",
        "intakeIntent": b.get("intake_intent") or "",
        "careDuration": b.get("care_duration") or "",
        "assignmentMode": str(b.get("assignment_mode") or "AUTO").upper(),
        "startServiceOtp": visible_otp,
        "completeServiceOtp": visible_checkout_otp,
        "otpCode": visible_otp,
        "start_otp": visible_otp,
        "visit_otp": visible_otp,
        "serviceStartedAt": _safe_iso(b.get("service_started_at")),
        "serviceEndedAt": _safe_iso(b.get("service_ended_at")),
        "cancelledBy": b.get("cancelled_by"),
        "cancelledAt": _safe_iso(b.get("cancelled_at")),
        "cancelReason": b.get("cancel_reason"),
        "requestExpiresAt": _safe_iso(b.get("request_expires_at")),
        "currentEtaMinutes": int(b.get("current_eta_minutes") or 15),
        "bookingItems": safe_json_parse(b.get("booking_items")),
        "vitalsRecorded": safe_json_parse(b.get("vitals_recorded")),
        "addressId": b.get("address_id"),
        "isCompletedByProvider": bool(b.get("is_completed_by_provider")),
        "completedByProviderAt": _safe_iso(b.get("completed_by_provider_at")),
        "isCompletedByPatient": bool(b.get("is_completed_by_patient")),
        "completedByPatientAt": _safe_iso(b.get("completed_by_patient_at")),
        "has_review": False,
        "hasReview": False,
        "review": None,
        "createdAt": _safe_iso(b.get("created_at")),
    }


def resolve_patient_coordinates(
    conn: Any,
    booking_row: Optional[Dict[str, Any]] = None,
    address_id: Optional[str] = None,
    patient_id: Optional[str] = None,
) -> tuple[Optional[float], Optional[float]]:
    addr_id = address_id or (booking_row or {}).get("address_id")
    if addr_id:
        row = query_one(
            conn,
            "SELECT latitude, longitude FROM user_addresses WHERE id = %s AND latitude IS NOT NULL AND longitude IS NOT NULL LIMIT 1;",
            (addr_id,),
        )
        if row:
            return float(row["latitude"]), float(row["longitude"])

    pat_or_user = patient_id or (booking_row or {}).get("patient_id")
    if pat_or_user:
        row = query_one(
            conn,
            """
            SELECT ua.latitude, ua.longitude
            FROM user_addresses ua
            LEFT JOIN patients p ON ua.user_id = p.user_id
            WHERE (ua.user_id = %s OR p.id = %s)
              AND ua.latitude IS NOT NULL
              AND ua.longitude IS NOT NULL
            ORDER BY ua.is_default DESC, ua.created_at DESC
            LIMIT 1;
            """,
            (pat_or_user, pat_or_user),
        )
        if row:
            return float(row["latitude"]), float(row["longitude"])

    return None, None


def _format_vitals_row(vrow: Dict[str, Any]) -> Dict[str, Any]:
    sys_val = vrow.get("blood_pressure_sys")
    dia_val = vrow.get("blood_pressure_dia")
    bp_str = f"{sys_val}/{dia_val} mmHg" if sys_val and dia_val else (f"{sys_val} mmHg" if sys_val else None)
    hr = vrow.get("heart_rate")
    temp_c = vrow.get("temperature_c")
    temp_f = round((float(temp_c) * 9.0 / 5.0) + 32.0, 1) if temp_c is not None else None
    spo2 = vrow.get("spo2")
    glucose = vrow.get("glucose_mg_dl")
    return {
        "bloodPressure": bp_str,
        "pulseRate": f"{hr} bpm" if hr is not None else None,
        "temperature": f"{temp_f} °F" if temp_f is not None else None,
        "spO2": f"{spo2}%" if spo2 is not None else None,
        "bloodSugar": f"{glucose} mg/dL" if glucose is not None else None,
        "nurseNotes": vrow.get("notes") or "",
        "recordedAt": _safe_iso(vrow.get("recorded_at")),
    }


def batch_redact_and_enrich_bookings(
    conn: Any,
    mapped_list: List[Dict[str, Any]],
    dispatch_attempts_provider_id: Optional[str] = None,
    include_dispatch_attempts: bool = False,
) -> List[Dict[str, Any]]:
    if not mapped_list:
        return []

    status_messages = {
        "accepted": "Care specialist confirmed your visit and is preparing for departure.",
        "assigned": "Care specialist confirmed your visit and is preparing for departure.",
        "enroute": "Your care specialist is on the way to you.",
        "en_route": "Your care specialist is on the way to you.",
        "on_the_way": "Your care specialist is on the way to you.",
        "arrived": "Your care specialist has arrived at your doorstep.",
        "arriving": "Your care specialist has arrived at your doorstep.",
        "in_progress": "Clinical care is currently underway.",
        "service_started": "Clinical care is currently underway.",
        "awaiting_completion_confirmation": "Awaiting confirmation from both patient and care specialist to finalize visit.",
        "completed": "Visit completed.",
        "cancelled": "Visit cancelled.",
    }

    non_redacted_ids: List[str] = []
    need_vitals_ids: List[str] = []
    provider_ids: List[str] = []
    all_visit_ids: List[str] = []
    address_ids: List[str] = []
    patient_ids: List[str] = []

    for m in mapped_list:
        if not m:
            continue
        vid = str(m.get("id") or "")
        if vid:
            all_visit_ids.append(vid)
        if m.get("addressId"):
            address_ids.append(str(m["addressId"]))
        if m.get("patientId"):
            patient_ids.append(str(m["patientId"]))
        status_lower = str(m.get("status") or "").lower()
        if status_lower not in PRE_ACCEPTANCE_REDACTION_STATUSES:
            if vid:
                non_redacted_ids.append(vid)
                if not m.get("vitalsRecorded"):
                    need_vitals_ids.append(vid)
            pid = m.get("providerId")
            if pid and status_lower != "cancelled":
                provider_ids.append(str(pid))

    non_redacted_ids = list(dict.fromkeys(non_redacted_ids))
    need_vitals_ids = list(dict.fromkeys(need_vitals_ids))
    provider_ids = list(dict.fromkeys(provider_ids))
    all_visit_ids = list(dict.fromkeys(all_visit_ids))
    address_ids = list(dict.fromkeys(address_ids))
    patient_ids = list(dict.fromkeys(patient_ids))

    parallel_tasks: Dict[str, Any] = {}

    if address_ids:
        ad_ids = tuple(address_ids)
        ad_ph = ", ".join(["%s"] * len(ad_ids))
        parallel_tasks["addresses"] = lambda c: query_all(
            c,
            f"SELECT id, latitude, longitude FROM user_addresses WHERE id IN ({ad_ph}) AND latitude IS NOT NULL AND longitude IS NOT NULL;",
            ad_ids,
        )

    if patient_ids:
        pt_ids = tuple(patient_ids)
        pt_ph = ", ".join(["%s"] * len(pt_ids))
        parallel_tasks["patient_addresses"] = lambda c: query_all(
            c,
            f"""
            SELECT p.id AS patient_id, ua.latitude, ua.longitude
            FROM patients p
            JOIN user_addresses ua ON ua.user_id = p.user_id
            WHERE p.id IN ({pt_ph}) AND ua.latitude IS NOT NULL AND ua.longitude IS NOT NULL
            ORDER BY ua.is_default DESC, ua.created_at DESC;
            """,
            pt_ids,
        )

    if need_vitals_ids:
        v_ids = tuple(need_vitals_ids)
        v_ph = ", ".join(["%s"] * len(v_ids))

        def _load_vitals(c: Any):
            return query_all(
                c,
                f"SELECT booking_id, blood_pressure_sys, blood_pressure_dia, heart_rate, temperature_c, spo2, glucose_mg_dl, notes, recorded_at FROM patient_vitals_history WHERE booking_id IN ({v_ph}) ORDER BY recorded_at DESC;",
                v_ids,
            )

        parallel_tasks["vitals"] = _load_vitals

    if non_redacted_ids:
        o_ids = tuple(non_redacted_ids)
        o_ph = ", ".join(["%s"] * len(o_ids))

        def _load_otp(c: Any):
            return query_all(
                c,
                f"SELECT booking_id, otp_purpose, is_verified, verified_at FROM booking_otp_logs WHERE booking_id IN ({o_ph}) AND is_verified = 1 ORDER BY verified_at DESC;",
                o_ids,
            )

        parallel_tasks["otp"] = _load_otp

    if provider_ids:
        p_ids = tuple(provider_ids)
        p_ph = ", ".join(["%s"] * len(p_ids))

        def _load_providers(c: Any):
            return query_all(
                c,
                f"""
                SELECT p.id, p.title, p.avatar, p.experience_years,
                       u.name, u.phone,
                       pp.qualifications, pp.profession,
                       loc.latitude, loc.longitude
                FROM providers p
                LEFT JOIN users u ON p.user_id = u.uid
                LEFT JOIN provider_profiles pp ON pp.user_id = p.user_id
                LEFT JOIN provider_live_locations loc ON loc.provider_id = p.id
                WHERE p.id IN ({p_ph});
                """,
                p_ids,
            )

        def _load_skills(c: Any):
            return query_all(
                c,
                f"""
                SELECT ps.provider_id, cs.skill_name
                FROM provider_skills ps
                JOIN clinical_skills cs ON ps.skill_id = cs.id
                WHERE ps.provider_id IN ({p_ph}) AND ps.is_verified = 1;
                """,
                p_ids,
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
                WHERE p.id IN ({p_ph});
                """,
                p_ids,
            )

        parallel_tasks["providers"] = _load_providers
        parallel_tasks["skills"] = _load_skills
        parallel_tasks["reviews"] = _load_reviews

    if include_dispatch_attempts and all_visit_ids:
        a_ids = tuple(all_visit_ids)
        a_ph = ", ".join(["%s"] * len(a_ids))

        def _load_attempts(c: Any):
            if dispatch_attempts_provider_id:
                return query_all(
                    c,
                    f"""
                    SELECT id, visit_id, provider_id, attempt_number, pass_number, outcome, requested_at, expires_at, responded_at
                    FROM visit_dispatch_attempts
                    WHERE visit_id IN ({a_ph}) AND provider_id = %s
                    ORDER BY pass_number DESC, attempt_number DESC, requested_at DESC;
                    """,
                    (*a_ids, dispatch_attempts_provider_id),
                )
            return query_all(
                c,
                f"""
                SELECT id, visit_id, provider_id, attempt_number, pass_number, outcome, requested_at, expires_at, responded_at
                FROM visit_dispatch_attempts
                WHERE visit_id IN ({a_ph})
                ORDER BY pass_number DESC, attempt_number DESC, requested_at DESC;
                """,
                a_ids,
            )

        parallel_tasks["attempts"] = _load_attempts

    if all_visit_ids:
        rx_ids = tuple(all_visit_ids)
        rx_ph = ", ".join(["%s"] * len(rx_ids))

        def _load_prescriptions(c: Any):
            return query_all(
                c,
                f"""
                SELECT id, booking_id, patient_id, provider_id, medication_name, dosage, frequency, instructions, duration_days, issued_at
                FROM prescriptions
                WHERE booking_id IN ({rx_ph})
                ORDER BY issued_at DESC;
                """,
                rx_ids,
            )

        def _load_visit_reviews(c: Any):
            return query_all(
                c,
                f"""
                SELECT id, booking_id, patient_id, provider_id, rating, tags, review_text, created_at
                FROM visit_reviews
                WHERE booking_id IN ({rx_ph});
                """,
                rx_ids,
            )

        parallel_tasks["prescriptions"] = _load_prescriptions
        parallel_tasks["visit_reviews"] = _load_visit_reviews

    fetched = run_parallel_queries(parallel_tasks, fallback_conn=conn) if parallel_tasks else {}

    vitals_by_booking: Dict[str, Dict[str, Any]] = {}
    for vr in fetched.get("vitals") or []:
        bid = str(vr.get("booking_id") or "")
        if bid and bid not in vitals_by_booking:
            vitals_by_booking[bid] = _format_vitals_row(vr)

    otp_by_booking: Dict[str, Dict[str, Any]] = {}
    for orow in fetched.get("otp") or []:
        bid = str(orow.get("booking_id") or "")
        if bid and bid not in otp_by_booking:
            otp_by_booking[bid] = {
                "otpPurpose": orow.get("otp_purpose"),
                "isVerified": bool(orow.get("is_verified")),
                "verifiedAt": _safe_iso(orow.get("verified_at")),
            }

    providers_map: Dict[str, Dict[str, Any]] = {}
    for pr in fetched.get("providers") or []:
        if pr.get("id"):
            providers_map[str(pr["id"])] = pr

    skills_by_provider: Dict[str, List[str]] = {}
    for sr in fetched.get("skills") or []:
        pid = str(sr.get("provider_id") or "")
        if pid and sr.get("skill_name"):
            skills_by_provider.setdefault(pid, []).append(sr["skill_name"])

    reviews_by_provider: Dict[str, Dict[str, Any]] = {}
    for rr in fetched.get("reviews") or []:
        pid = str(rr.get("provider_id") or "")
        if pid:
            reviews_by_provider[pid] = {
                "rating": float(rr["avg_rating"]) if rr.get("avg_rating") is not None else None,
                "reviewCount": int(rr.get("review_count") or 0),
            }

    attempts_by_visit: Dict[str, List[Dict[str, Any]]] = {}
    for a in fetched.get("attempts") or []:
        vid = str(a.get("visit_id") or "")
        if vid:
            attempts_by_visit.setdefault(vid, []).append(
                {
                    "id": a["id"],
                    "providerId": a.get("provider_id"),
                    "attemptNumber": a.get("attempt_number") or 1,
                    "passNumber": a.get("pass_number") or 1,
                    "outcome": a.get("outcome"),
                    "requestedAt": a["requested_at"].isoformat() if a.get("requested_at") else None,
                    "expiresAt": a["expires_at"].isoformat() if a.get("expires_at") else None,
                    "respondedAt": a["responded_at"].isoformat() if a.get("responded_at") else None,
                }
            )

    prescriptions_by_booking: Dict[str, List[Dict[str, Any]]] = {}
    for rxr in fetched.get("prescriptions") or []:
        bid = str(rxr.get("booking_id") or "")
        if bid:
            notes = str(rxr.get("instructions") or "")
            m_f = re.search(r"\[File:\s*([^|\]]+)(?:\|([^\]]+))?\]", notes)
            f_url = m_f.group(1).strip() if m_f else None
            f_name = (m_f.group(2) or "").strip() or None if m_f else None
            prescriptions_by_booking.setdefault(bid, []).append(
                {
                    "id": rxr.get("id"),
                    "bookingId": bid,
                    "patientId": rxr.get("patient_id"),
                    "medicationName": rxr.get("medication_name"),
                    "dosage": rxr.get("dosage"),
                    "frequency": rxr.get("frequency"),
                    "instructions": re.sub(r"\[File:\s*[^\]]+\]", "", notes).strip() if m_f else notes,
                    "fileUrl": f_url,
                    "fileName": f_name,
                    "issuedAt": _safe_iso(rxr.get("issued_at")),
                }
            )

    visit_reviews_by_booking: Dict[str, Dict[str, Any]] = {}
    for vr in fetched.get("visit_reviews") or []:
        bid = str(vr.get("booking_id") or "")
        if not bid:
            continue
        parsed_tags = safe_json_parse(vr.get("tags"))
        if isinstance(parsed_tags, list):
            tag_list = [str(t).strip() for t in parsed_tags if str(t).strip()]
        elif isinstance(vr.get("tags"), str) and vr.get("tags").strip():
            tag_list = [t.strip() for t in vr["tags"].split(",") if t.strip()]
        else:
            tag_list = []
        visit_reviews_by_booking[bid] = {
            "id": vr.get("id"),
            "bookingId": bid,
            "patientId": vr.get("patient_id"),
            "providerId": vr.get("provider_id"),
            "rating": int(vr.get("rating") or 0),
            "tags": tag_list,
            "reviewText": vr.get("review_text") or "",
            "createdAt": _safe_iso(vr.get("created_at")),
        }

    coords_by_address: Dict[str, tuple[float, float]] = {}
    for ar in fetched.get("addresses") or []:
        if ar.get("id") and ar.get("latitude") is not None and ar.get("longitude") is not None:
            coords_by_address[str(ar["id"])] = (float(ar["latitude"]), float(ar["longitude"]))

    coords_by_patient: Dict[str, tuple[float, float]] = {}
    for par in fetched.get("patient_addresses") or []:
        pid_key = str(par.get("patient_id") or "")
        if pid_key and pid_key not in coords_by_patient and par.get("latitude") is not None and par.get("longitude") is not None:
            coords_by_patient[pid_key] = (float(par["latitude"]), float(par["longitude"]))

    out: List[Dict[str, Any]] = []
    for mapped in mapped_list:
        if not mapped:
            continue
        vid = str(mapped.get("id") or "")
        status_lower = str(mapped.get("status") or "").lower()
        addr_coords = (
            coords_by_address.get(str(mapped.get("addressId") or ""))
            or coords_by_patient.get(str(mapped.get("patientId") or ""))
        )
        patient_lat_val = addr_coords[0] if addr_coords else None
        patient_lng_val = addr_coords[1] if addr_coords else None

        rx_list = prescriptions_by_booking.get(vid, [])
        first_rx = rx_list[0] if rx_list else None
        rev_obj = visit_reviews_by_booking.get(vid)

        if status_lower in PRE_ACCEPTANCE_REDACTION_STATUSES:
            item = {
                **mapped,
                "patientLat": patient_lat_val,
                "patientLng": patient_lng_val,
                "providerId": None,
                "providerName": None,
                "providerPhone": None,
                "providerTitle": None,
                "providerAvatar": None,
                "providerRating": None,
                "providerExperienceYears": None,
                "providerSkills": [],
                "providerQualifications": None,
                "licenseNumber": None,
                "exactCoordinates": None,
                "startServiceOtp": None,
                "otpCode": None,
                "start_otp": None,
                "visit_otp": None,
                "has_review": False,
                "hasReview": False,
                "review": None,
                "maskedCallEnabled": False,
                "prescriptions": rx_list,
                "prescriptionUrl": first_rx.get("fileUrl") if first_rx else None,
                "prescriptionFileName": first_rx.get("fileName") if first_rx else None,
                "statusMessage": (
                    "No providers are currently available. Please retry."
                    if status_lower == "no_provider_available"
                    else "Finding and confirming your care provider..."
                ),
            }
            if include_dispatch_attempts:
                item["dispatchAttempts"] = attempts_by_visit.get(vid, [])
            out.append(item)
            continue

        vitals_data = mapped.get("vitalsRecorded") or vitals_by_booking.get(vid)
        otp_log = otp_by_booking.get(vid)
        visible_otp = (
            (str(mapped.get("startServiceOtp") or "").strip() or None)
            if status_lower in OTP_VISIBLE_STATUSES
            else None
        )

        enriched: Dict[str, Any] = {
            **mapped,
            "patientLat": patient_lat_val,
            "patientLng": patient_lng_val,
            "startServiceOtp": visible_otp,
            "otpCode": visible_otp,
            "start_otp": visible_otp,
            "visit_otp": visible_otp,
            "vitalsRecorded": vitals_data,
            "prescriptions": rx_list,
            "prescriptionUrl": first_rx.get("fileUrl") if first_rx else None,
            "prescriptionFileName": first_rx.get("fileName") if first_rx else None,
            "otpVerified": bool(otp_log and otp_log.get("isVerified")) or bool(mapped.get("serviceStartedAt")),
            "otpVerifiedAt": (otp_log or {}).get("verifiedAt") or mapped.get("serviceStartedAt"),
            "maskedCallEnabled": True,
            "has_review": bool(rev_obj),
            "hasReview": bool(rev_obj),
            "review": rev_obj,
            "statusMessage": status_messages.get(status_lower, "Care visit active."),
        }

        pid = str(mapped.get("providerId") or "")
        if pid and status_lower != "cancelled" and pid in providers_map:
            pr = providers_map[pid]
            rev_info = reviews_by_provider.get(pid, {"rating": None, "reviewCount": 0})
            enriched["providerName"] = mapped.get("providerName") or pr.get("name") or "Care Specialist"
            enriched["providerTitle"] = pr.get("title") or "Registered Nurse (RN)"
            enriched["providerAvatar"] = pr.get("avatar") or ""
            enriched["providerPhone"] = pr.get("phone") or ""
            enriched["providerRating"] = rev_info["rating"]
            enriched["providerReviewCount"] = rev_info["reviewCount"]
            enriched["providerExperienceYears"] = int(pr.get("experience_years") or 0)
            enriched["providerSkills"] = skills_by_provider.get(pid, [])
            enriched["providerQualifications"] = (
                pr.get("qualifications") or pr.get("title") or ""
            )
            if pr.get("latitude") is not None and pr.get("longitude") is not None:
                enriched["exactCoordinates"] = {
                    "latitude": float(pr["latitude"]),
                    "longitude": float(pr["longitude"]),
                }

        if include_dispatch_attempts:
            enriched["dispatchAttempts"] = attempts_by_visit.get(vid, [])

        out.append(enriched)

    return out


def redact_and_enrich_booking(conn: Any, mapped: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not mapped:
        return None
    res = batch_redact_and_enrich_bookings(conn, [mapped])
    return res[0] if res else None


def extract_service_ids_from_booking_row(b: Dict[str, Any]) -> List[str]:
    service_ids: List[str] = []
    items = safe_json_parse(b.get("booking_items"))
    if isinstance(items, list):
        for item in items:
            if isinstance(item, dict):
                sid = item.get("serviceId") or item.get("id")
                if sid:
                    service_ids.append(str(sid))
    if not service_ids and b.get("service_id"):
        service_ids.append(str(b["service_id"]))
    return service_ids


def query_eligible_providers_in_db(
    conn: Any,
    service_ids: List[str],
    patient_lat: Optional[float] = None,
    patient_lng: Optional[float] = None,
    exclude_provider_ids: Optional[List[str]] = None,
    mode: Optional[str] = None,
) -> List[Dict[str, Any]]:
    # Unified live MySQL eligibility logic shared identically by Auto-Assign and Choose My Own Specialist.
    # Returns ALL verified, online, skill-matched, free providers with zero LIMIT 1 or static fallback data.
    required_skill_ids: List[str] = []
    if service_ids:
        placeholders = ", ".join(["%s"] * len(service_ids))
        req_rows = query_all(
            conn,
            f"SELECT DISTINCT skill_id FROM service_required_skills WHERE service_id IN ({placeholders});",
            tuple(service_ids),
        )
        required_skill_ids = [r["skill_id"] for r in req_rows if r.get("skill_id")]

    providers = query_all(
        conn,
        f"""
        SELECT
          p.id,
          p.title,
          p.avatar,
          p.experience_years,
          p.distance_km,
          p.eta_minutes,
          p.hourly_rate,
          p.bio,
          p.current_location_name,
          u.name,
          pp.qualifications,
          loc.latitude,
          loc.longitude
        FROM providers p
        JOIN users u ON p.user_id = u.uid
        LEFT JOIN provider_profiles pp ON pp.user_id = p.user_id
        LEFT JOIN provider_live_locations loc ON p.id = loc.provider_id
        WHERE {PROVIDER_EXCLUSIVITY_SQL};
        """,
    )

    if not providers:
        return []

    exclude_set = set(exclude_provider_ids or [])
    candidate_ids = tuple(str(p["id"]) for p in providers if p.get("id") and p["id"] not in exclude_set)
    if not candidate_ids:
        return []

    cand_ph = ", ".join(["%s"] * len(candidate_ids))

    skills_by_provider: Dict[str, List[Dict[str, Any]]] = {}
    all_skill_rows = query_all(
        conn,
        f"""
        SELECT ps.provider_id, ps.skill_id, ps.proficiency_level, ps.is_verified, cs.skill_name
        FROM provider_skills ps
        JOIN clinical_skills cs ON ps.skill_id = cs.id
        WHERE ps.provider_id IN ({cand_ph})
        ORDER BY ps.is_verified DESC;
        """,
        candidate_ids,
    )
    for srow in all_skill_rows:
        pid = srow.get("provider_id")
        if pid:
            skills_by_provider.setdefault(str(pid), []).append(srow)

    badges_by_provider: Dict[str, List[str]] = {}
    badge_rows = query_all(
        conn,
        f"SELECT provider_id, badge_name FROM provider_badges WHERE provider_id IN ({cand_ph}) ORDER BY id ASC;",
        candidate_ids,
    )
    for brow in badge_rows:
        pid = brow.get("provider_id")
        if pid and brow.get("badge_name"):
            badges_by_provider.setdefault(str(pid), []).append(str(brow["badge_name"]))

    reviews_by_provider: Dict[str, Dict[str, Any]] = {}
    review_rows = query_all(
        conn,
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
        WHERE p.id IN ({cand_ph});
        """,
        candidate_ids,
    )
    for rrow in review_rows:
        pid = rrow.get("provider_id")
        if pid:
            reviews_by_provider[str(pid)] = {
                "rating": float(rrow["avg_rating"]) if rrow.get("avg_rating") is not None else None,
                "reviewCount": int(rrow.get("review_count") or 0),
            }

    completed_by_provider: Dict[str, int] = {}
    completed_rows = query_all(
        conn,
        f"""
        SELECT provider_id, COUNT(*) AS completed_cnt
        FROM bookings
        WHERE provider_id IN ({cand_ph}) AND status = 'completed'
        GROUP BY provider_id;
        """,
        candidate_ids,
    )
    for crow in completed_rows:
        pid = crow.get("provider_id")
        if pid:
            completed_by_provider[str(pid)] = int(crow.get("completed_cnt") or 0)

    required_set = set(required_skill_ids)
    results: List[Dict[str, Any]] = []

    for prov in providers:
        pid = str(prov["id"])
        if pid in exclude_set:
            continue

        skills_rows = skills_by_provider.get(pid, [])
        prov_skill_ids = {s["skill_id"] for s in skills_rows if s.get("skill_id")}

        if required_set and not required_set.issubset(prov_skill_ids):
            continue

        prioritized_skills = [
            s["skill_name"]
            for s in skills_rows
            if s.get("skill_name") and s.get("skill_id") in required_set
        ] + [
            s["skill_name"]
            for s in skills_rows
            if s.get("skill_name") and s.get("skill_id") not in required_set
        ]
        if not prioritized_skills:
            prioritized_skills = badges_by_provider.get(pid, [])

        has_valid_patient_coords = (
            patient_lat is not None
            and patient_lng is not None
            and not (abs(float(patient_lat)) < 0.0001 and abs(float(patient_lng)) < 0.0001)
        )
        has_valid_prov_coords = (
            prov.get("latitude") is not None
            and prov.get("longitude") is not None
            and not (abs(float(prov["latitude"])) < 0.0001 and abs(float(prov["longitude"])) < 0.0001)
        )
        if has_valid_patient_coords and has_valid_prov_coords:
            distance_km: Optional[float] = calculate_haversine_distance(
                float(patient_lat), float(patient_lng), float(prov["latitude"]), float(prov["longitude"])
            )
            eta_minutes: Optional[int] = calculate_eta_minutes(distance_km)
        else:
            distance_km = round(float(prov["distance_km"]), 2) if prov.get("distance_km") is not None else None
            eta_minutes = int(prov["eta_minutes"]) if prov.get("eta_minutes") is not None else None

        rev_info = reviews_by_provider.get(pid, {"rating": None, "reviewCount": 0})

        # Privacy rule: never expose phone, email, licenseNumber, or exact GPS coordinates before acceptance
        results.append(
            {
                "id": pid,
                "name": prov.get("name") or "Care Specialist",
                "title": prov.get("title") or "Registered Nurse (RN)",
                "avatar": prov.get("avatar") or "",
                "rating": rev_info["rating"],
                "reviewCount": rev_info["reviewCount"],
                "completedVisits": completed_by_provider.get(pid, 0),
                "experienceYears": int(prov.get("experience_years") or 0),
                "hourlyRate": float(prov.get("hourly_rate") or 0),
                "qualifications": prov.get("qualifications") or prov.get("title") or "",
                "currentLocationName": prov.get("current_location_name") or "",
                "distanceKm": distance_km,
                "etaMinutes": eta_minutes,
                "matchedSkills": list(dict.fromkeys(prioritized_skills)),
                "isVerified": True,
                "isAvailable": True,
                "matchScore": 100,
            }
        )

    results.sort(
        key=lambda x: (
            -x["matchScore"],
            x["distanceKm"] if x["distanceKm"] is not None else 9999.0,
            -(x["rating"] or 0.0),
            -x["experienceYears"],
        )
    )
    return results


def _dispatch_with_conn(
    conn: Any,
    visit_id: str,
    preferred_provider_id: Optional[str] = None,
    ignore_prior_timeouts: bool = False,
) -> Dict[str, Any]:
    # Expire overdue pending attempts inside transaction visibility
    execute_stmt(
        conn,
        """
        UPDATE visit_dispatch_attempts
        SET outcome = 'timed_out', responded_at = COALESCE(responded_at, NOW())
        WHERE outcome = 'pending' AND expires_at <= NOW();
        """,
    )
    execute_stmt(
        conn,
        """
        UPDATE booking_requests
        SET status = 'EXPIRED', responded_at = COALESCE(responded_at, NOW())
        WHERE status = 'PENDING' AND expires_at <= NOW();
        """,
    )

    booking = query_one(conn, "SELECT * FROM bookings WHERE id = %s FOR UPDATE;", (visit_id,))
    if not booking:
        return {"success": False, "httpStatus": 404, "status": "NOT_FOUND", "error": "Booking not found"}

    current_status = str(booking.get("status") or "").lower()
    non_dispatchable = {
        "accepted",
        "assigned",
        "enroute",
        "on_the_way",
        "en_route",
        "arriving",
        "arrived",
        "in_progress",
        "service_started",
        "awaiting_completion_confirmation",
        "completed",
        "cancelled",
    }
    if current_status in non_dispatchable:
        return {
            "success": True,
            "status": "ALREADY_CLAIMED_OR_TERMINAL",
            "bookingStatus": booking.get("status"),
            "booking": redact_and_enrich_booking(conn, map_booking_row(booking)),
        }

    attempt_rows = query_all(
        conn,
        """
        SELECT *, (TIMESTAMPDIFF(SECOND, NOW(), expires_at)) AS remaining_seconds
        FROM visit_dispatch_attempts
        WHERE visit_id = %s
        ORDER BY requested_at ASC, pass_number ASC, attempt_number ASC
        FOR UPDATE;
        """,
        (visit_id,),
    )

    active_pending = next(
        (
            a
            for a in attempt_rows
            if a.get("outcome") == "pending" and int(a.get("remaining_seconds") or 0) > 0
        ),
        None,
    )
    if active_pending and not preferred_provider_id:
        return {
            "success": True,
            "status": "PENDING",
            "requestId": active_pending["id"],
            "bookingId": visit_id,
            "bookingStatus": booking.get("status"),
            "attemptNumber": active_pending["attempt_number"],
            "passNumber": active_pending["pass_number"],
            "expiresAt": _safe_iso(active_pending.get("expires_at")),
        }

    if active_pending and preferred_provider_id:
        execute_stmt(
            conn,
            "UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = NOW() WHERE visit_id = %s AND outcome = 'pending';",
            (visit_id,),
        )
        execute_stmt(
            conn,
            "UPDATE booking_requests SET status = 'EXPIRED', responded_at = NOW() WHERE booking_id = %s AND status = 'PENDING';",
            (visit_id,),
        )

    declined_ids = set()
    timed_out_ids = set()
    attempt_count_by_provider: Dict[str, int] = {}

    for a in attempt_rows:
        pid = a["provider_id"]
        outcome = a.get("outcome")
        if outcome == "declined":
            declined_ids.add(pid)
        elif outcome == "timed_out":
            timed_out_ids.add(pid)
        if not ignore_prior_timeouts or outcome != "timed_out":
            attempt_count_by_provider[pid] = attempt_count_by_provider.get(pid, 0) + 1

    execute_stmt(
        conn,
        """
        UPDATE bookings
        SET provider_id = NULL, provider_name = NULL, request_expires_at = NULL
        WHERE id = %s
          AND LOWER(status) IN (
            'requested', 'assigning', 'searching',
            'awaiting_provider_approval', 'reassigning',
            'provider_cancelled', 'no_provider_available'
          );
        """,
        (visit_id,),
    )

    service_ids = extract_service_ids_from_booking_row(booking)
    patient_lat, patient_lng = resolve_patient_coordinates(conn, booking_row=booking)
    eligible = query_eligible_providers_in_db(
        conn,
        service_ids,
        patient_lat,
        patient_lng,
        list(declined_ids),
        mode="choose" if preferred_provider_id else "auto",
    )

    if preferred_provider_id:
        if preferred_provider_id in declined_ids:
            return {
                "success": False,
                "httpStatus": 409,
                "status": "PROVIDER_DECLINED",
                "error": "This provider already declined your visit request. Please choose another specialist.",
            }
        match = next((p for p in eligible if p["id"] == preferred_provider_id), None)
        if not match:
            return {
                "success": False,
                "httpStatus": 409,
                "status": "PROVIDER_BUSY",
                "error": "Selected provider is currently unavailable or handling another active visit.",
            }
        ordered_candidates = [match]
    else:
        fresh_candidates = [p for p in eligible if attempt_count_by_provider.get(p["id"], 0) == 0]
        retry_candidates = [
            p
            for p in eligible
            if p["id"] not in declined_ids
            and p["id"] in timed_out_ids
            and attempt_count_by_provider.get(p["id"], 0) == 1
        ]
        ordered_candidates = fresh_candidates + retry_candidates

    dispatched_attempt: Optional[Dict[str, Any]] = None

    for cand in ordered_candidates:
        lock_prov = query_one(
            conn,
            "SELECT p.id, p.is_available FROM providers p WHERE p.id = %s FOR UPDATE;",
            (cand["id"],),
        )
        if not lock_prov or not lock_prov.get("is_available"):
            continue

        busy_row = query_one(
            conn,
            f"""
            SELECT
              (SELECT COUNT(*) FROM bookings b2
               WHERE b2.provider_id = %s AND b2.id <> %s
                 AND LOWER(b2.status) IN ({ACTIVE_STATUS_SQL_LIST}))
              +
              (SELECT COUNT(*) FROM visit_dispatch_attempts vda2
               WHERE vda2.provider_id = %s AND vda2.outcome = 'pending' AND vda2.expires_at > NOW()) AS busy_cnt;
            """,
            (cand["id"], visit_id, cand["id"]),
        )
        if int((busy_row or {}).get("busy_cnt") or 0) > 0:
            continue

        prev_count = attempt_count_by_provider.get(cand["id"], 0)
        attempt_number = prev_count + 1
        pass_number = 2 if attempt_number > 1 else 1
        req_id = f"vda-{_base36_now()}-{random.randint(1000, 9999)}"

        execute_stmt(
            conn,
            f"""
            INSERT INTO visit_dispatch_attempts
              (id, visit_id, provider_id, attempt_number, pass_number, outcome, requested_at, expires_at)
            VALUES (%s, %s, %s, %s, %s, 'pending', NOW(), DATE_ADD(NOW(), INTERVAL {ACCEPTANCE_WINDOW_SECONDS} SECOND));
            """,
            (req_id, visit_id, cand["id"], attempt_number, pass_number),
        )
        execute_stmt(
            conn,
            f"""
            INSERT INTO booking_requests
              (id, booking_id, provider_id, status, requested_at, expires_at)
            VALUES (%s, %s, %s, 'PENDING', NOW(), DATE_ADD(NOW(), INTERVAL {ACCEPTANCE_WINDOW_SECONDS} SECOND));
            """,
            (req_id, visit_id, cand["id"]),
        )
        execute_stmt(
            conn,
            f"""
            UPDATE bookings
            SET status = 'requested',
                provider_id = %s,
                provider_name = NULL,
                request_expires_at = DATE_ADD(NOW(), INTERVAL {ACCEPTANCE_WINDOW_SECONDS} SECOND)
            WHERE id = %s;
            """,
            (cand["id"], visit_id),
        )
        exp_row = query_one(
            conn,
            "SELECT expires_at FROM visit_dispatch_attempts WHERE id = %s LIMIT 1;",
            (req_id,),
        )
        dispatched_attempt = {
            "requestId": req_id,
            "bookingId": visit_id,
            "providerId": cand["id"],
            "attemptNumber": attempt_number,
            "passNumber": pass_number,
            "expiresInSeconds": ACCEPTANCE_WINDOW_SECONDS,
            "expiresAt": _safe_iso((exp_row or {}).get("expires_at")),
            "assignmentMode": str(booking.get("assignment_mode") or "AUTO").upper(),
            "patientId": booking.get("patient_id"),
            "serviceName": booking.get("service_name"),
            "patientName": booking.get("patient_name"),
            "deliveryAddress": booking.get("delivery_address"),
            "totalAmount": float(booking.get("total_amount") or 0),
            "bookingItems": safe_json_parse(booking.get("booking_items")),
        }
        break

    if not dispatched_attempt:
        execute_stmt(
            conn,
            """
            UPDATE bookings
            SET status = 'no_provider_available',
                provider_id = NULL,
                provider_name = NULL,
                request_expires_at = NULL
            WHERE id = %s;
            """,
            (visit_id,),
        )
        exhausted_row = query_one(conn, "SELECT * FROM bookings WHERE id = %s LIMIT 1;", (visit_id,))
        exhausted_booking = (
            redact_and_enrich_booking(conn, map_booking_row(exhausted_row))
            if exhausted_row
            else {"id": visit_id, "status": "no_provider_available"}
        )
        return {
            "success": True,
            "status": "NO_PROVIDER_AVAILABLE",
            "bookingStatus": "no_provider_available",
            "bookingId": visit_id,
            "patientId": booking.get("patient_id"),
            "booking": exhausted_booking,
        }

    updated_bk = query_one(conn, "SELECT * FROM bookings WHERE id = %s LIMIT 1;", (visit_id,))
    enriched_bk = redact_and_enrich_booking(conn, map_booking_row(updated_bk)) if updated_bk else None
    return {
        "success": True,
        "status": "PENDING",
        "bookingStatus": "requested",
        "requestId": dispatched_attempt["requestId"],
        "bookingId": visit_id,
        "providerId": dispatched_attempt["providerId"],
        "patientId": dispatched_attempt["patientId"],
        "attemptNumber": dispatched_attempt["attemptNumber"],
        "passNumber": dispatched_attempt["passNumber"],
        "expiresInSeconds": ACCEPTANCE_WINDOW_SECONDS,
        "expiresAt": dispatched_attempt["expiresAt"],
        "offer": dispatched_attempt,
        "booking": enriched_bk,
    }


def _emit_dispatch_result_event(res: Dict[str, Any], *, is_reroute: bool = False) -> None:
    if not res or not res.get("success"):
        return
    status = res.get("status")
    booking_id = res.get("bookingId")
    patient_id = res.get("patientId") or (res.get("booking") or {}).get("patientId")
    if status == "PENDING":
        offer = res.get("offer") or {}
        payload = {
            "bookingId": booking_id,
            "patientId": patient_id,
            "providerId": res.get("providerId") or offer.get("providerId"),
            "requestId": res.get("requestId"),
            "attemptNumber": res.get("attemptNumber"),
            "passNumber": res.get("passNumber"),
            "remainingSeconds": res.get("expiresInSeconds", ACCEPTANCE_WINDOW_SECONDS),
            "expiresInSeconds": res.get("expiresInSeconds", ACCEPTANCE_WINDOW_SECONDS),
            "expiresAt": res.get("expiresAt"),
            "assignmentMode": offer.get("assignmentMode") or (res.get("booking") or {}).get("assignmentMode") or "AUTO",
            "serviceName": offer.get("serviceName") or (res.get("booking") or {}).get("serviceName"),
            "patientName": offer.get("patientName") or (res.get("booking") or {}).get("patientName"),
            "deliveryAddress": offer.get("deliveryAddress") or (res.get("booking") or {}).get("patientAddress"),
            "totalAmount": offer.get("totalAmount") or (res.get("booking") or {}).get("totalAmount"),
            "timeSlot": offer.get("timeSlot") or (res.get("booking") or {}).get("timeSlot"),
            "bookingItems": offer.get("bookingItems") or (res.get("booking") or {}).get("bookingItems"),
            "status": "PENDING",
            "booking": res.get("booking"),
        }
        emit_realtime_event("dispatch_offer", **payload)
        if is_reroute or int(res.get("attemptNumber") or 1) > 1 or int(res.get("passNumber") or 1) > 1:
            emit_realtime_event("dispatch_rerouted", **payload)
    elif status == "NO_PROVIDER_AVAILABLE":
        emit_realtime_event(
            "no_provider_available",
            bookingId=booking_id,
            patientId=patient_id,
            status="NO_PROVIDER_AVAILABLE",
            remainingSeconds=0,
            booking=res.get("booking"),
            message="No providers are currently available. Please retry.",
        )


def dispatch_next_provider_for_visit_in_db(
    visit_id: str,
    preferred_provider_id: Optional[str] = None,
    conn: Any = None,
    ignore_prior_timeouts: bool = False,
) -> Dict[str, Any]:
    if conn is not None:
        return _dispatch_with_conn(conn, visit_id, preferred_provider_id, ignore_prior_timeouts)

    with mysql_pool.transaction() as tx_conn:
        res = _dispatch_with_conn(tx_conn, visit_id, preferred_provider_id, ignore_prior_timeouts)
        if not res.get("success"):
            tx_conn.rollback()
    if res.get("success"):
        _emit_dispatch_result_event(res)
    return res


def _run_dispatch_sweep_sync() -> None:
    def _sweep_once() -> None:
        with mysql_pool.connection() as conn:
            expired_rows = query_all(
                conn,
                """
                SELECT vda.id AS request_id, vda.visit_id, vda.provider_id,
                       b.patient_id, b.assignment_mode
                FROM visit_dispatch_attempts vda
                JOIN bookings b ON vda.visit_id = b.id
                WHERE vda.outcome = 'pending'
                  AND vda.expires_at <= NOW()
                  AND b.status IN ('requested', 'awaiting_provider_approval', 'assigning');
                """,
            )
            if not expired_rows:
                execute_stmt(
                    conn,
                    "UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = COALESCE(responded_at, NOW()) WHERE outcome = 'pending' AND expires_at <= NOW();",
                )
                return

            seen_visits: Dict[str, Dict[str, Any]] = {}
            for row in expired_rows:
                emit_realtime_event(
                    "dispatch_expired",
                    bookingId=row.get("visit_id"),
                    providerId=row.get("provider_id"),
                    patientId=row.get("patient_id"),
                    requestId=row.get("request_id"),
                    assignmentMode=str(row.get("assignment_mode") or "AUTO").upper(),
                    status="EXPIRED",
                    remainingSeconds=0,
                )
                seen_visits[str(row["visit_id"])] = row

            for visit_id, row in seen_visits.items():
                mode = str(row.get("assignment_mode") or "AUTO").upper()
                if mode == "AUTO":
                    for attempt in range(2):
                        try:
                            dispatch_next_provider_for_visit_in_db(visit_id)
                            break
                        except Exception as err:
                            if attempt == 0 and is_mysql_disconnect_error(err):
                                mysql_pool.clear_idle()
                                continue
                            print("Auto-reroute expired dispatch notice:", err)
                            break
                else:
                    execute_stmt(
                        conn,
                        "UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = COALESCE(responded_at, NOW()) WHERE visit_id = %s AND outcome = 'pending' AND expires_at <= NOW();",
                        (visit_id,),
                    )
                    execute_stmt(
                        conn,
                        "UPDATE booking_requests SET status = 'EXPIRED', responded_at = COALESCE(responded_at, NOW()) WHERE booking_id = %s AND status = 'PENDING' AND expires_at <= NOW();",
                        (visit_id,),
                    )
                    execute_stmt(
                        conn,
                        "UPDATE bookings SET provider_id = NULL, provider_name = NULL, request_expires_at = NULL WHERE id = %s AND status IN ('requested', 'awaiting_provider_approval');",
                        (visit_id,),
                    )

    for attempt in range(2):
        try:
            _sweep_once()
            return
        except Exception as err:
            if attempt == 0 and is_mysql_disconnect_error(err):
                mysql_pool.clear_idle()
                continue
            print("process_expired_dispatches notice:", err)
            return


def maybe_sweep_expired_dispatches_sync(min_interval: float = 3.0) -> None:
    global _last_sweep_ts
    now = time.monotonic()
    if (now - _last_sweep_ts) < min_interval:
        return
    _last_sweep_ts = now
    _run_dispatch_sweep_sync()


async def process_expired_dispatches(force: bool = False) -> None:
    global _last_sweep_ts
    now = time.monotonic()
    if not force and (now - _last_sweep_ts) < 2.8:
        return
    lock = _get_sweep_lock()
    async with lock:
        now_inner = time.monotonic()
        if not force and (now_inner - _last_sweep_ts) < 2.8:
            return
        _last_sweep_ts = now_inner
        await asyncio.to_thread(_run_dispatch_sweep_sync)


def respond_to_visit_offer_in_db(
    attempt_or_request_id: Optional[str],
    booking_id: Optional[str],
    action: str,
    provider_id: Optional[str] = None,
) -> Dict[str, Any]:
    with mysql_pool.transaction() as conn:
        execute_stmt(
            conn,
            "UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = COALESCE(responded_at, NOW()) WHERE outcome = 'pending' AND expires_at <= NOW();",
        )
        execute_stmt(
            conn,
            "UPDATE booking_requests SET status = 'EXPIRED', responded_at = COALESCE(responded_at, NOW()) WHERE status = 'PENDING' AND expires_at <= NOW();",
        )

        attempt_row: Optional[Dict[str, Any]] = None
        if attempt_or_request_id:
            attempt_row = query_one(
                conn,
                """
                SELECT vda.*, (TIMESTAMPDIFF(SECOND, NOW(), vda.expires_at)) AS remaining_seconds
                FROM visit_dispatch_attempts vda
                WHERE vda.id = %s
                FOR UPDATE;
                """,
                (attempt_or_request_id,),
            )
        elif booking_id:
            if provider_id:
                attempt_row = query_one(
                    conn,
                    """
                    SELECT vda.*, (TIMESTAMPDIFF(SECOND, NOW(), vda.expires_at)) AS remaining_seconds
                    FROM visit_dispatch_attempts vda
                    WHERE vda.visit_id = %s AND vda.provider_id = %s
                    ORDER BY vda.requested_at DESC LIMIT 1 FOR UPDATE;
                    """,
                    (booking_id, provider_id),
                )
            else:
                attempt_row = query_one(
                    conn,
                    """
                    SELECT vda.*, (TIMESTAMPDIFF(SECOND, NOW(), vda.expires_at)) AS remaining_seconds
                    FROM visit_dispatch_attempts vda
                    WHERE vda.visit_id = %s
                    ORDER BY vda.requested_at DESC LIMIT 1 FOR UPDATE;
                    """,
                    (booking_id,),
                )

        resolved_booking_id = (attempt_row or {}).get("visit_id") or booking_id
        if not resolved_booking_id:
            conn.rollback()
            return {"success": False, "httpStatus": 404, "error": "Dispatch request or booking not found."}

        booking = query_one(conn, "SELECT * FROM bookings WHERE id = %s FOR UPDATE;", (resolved_booking_id,))
        if not booking:
            conn.rollback()
            return {"success": False, "httpStatus": 404, "error": "Booking not found."}

        resolved_provider_id = provider_id or (attempt_row or {}).get("provider_id")
        if not resolved_provider_id:
            conn.rollback()
            return {"success": False, "httpStatus": 400, "error": "providerId is required."}

        if attempt_row:
            if attempt_row["provider_id"] != resolved_provider_id:
                conn.rollback()
                return {"success": False, "httpStatus": 403, "error": "This dispatch offer belongs to another provider."}
            if attempt_row["outcome"] != "pending" or int(attempt_row.get("remaining_seconds") or 0) <= 0:
                conn.rollback()
                return {
                    "success": False,
                    "httpStatus": 409,
                    "error": f"Acceptance window expired ({ACCEPTANCE_WINDOW_SECONDS}s limit) or offer already resolved ({attempt_row['outcome']}).",
                }

        bk_status_lower = str(booking.get("status") or "").lower()
        if bk_status_lower not in {"requested", "awaiting_provider_approval", "assigning", "confirmed"}:
            conn.rollback()
            return {
                "success": False,
                "httpStatus": 409,
                "error": f"Visit #{resolved_booking_id} is no longer accepting responses (current status: {booking.get('status')}).",
            }

        action_upper = action.upper()
        if action_upper == "ACCEPT":
            prov_lock = query_one(
                conn,
                """
                SELECT p.*, u.name, u.phone
                FROM providers p
                LEFT JOIN users u ON p.user_id = u.uid
                WHERE p.id = %s
                FOR UPDATE;
                """,
                (resolved_provider_id,),
            )
            if not prov_lock:
                conn.rollback()
                return {"success": False, "httpStatus": 404, "error": "Provider profile not found."}

            other_active = query_one(
                conn,
                """
                SELECT id FROM bookings
                WHERE provider_id = %s AND id <> %s
                  AND LOWER(status) IN (
                    'accepted', 'enroute', 'on_the_way', 'en_route',
                    'arriving', 'arrived', 'assigned', 'in_progress',
                    'service_started', 'awaiting_completion_confirmation'
                  )
                LIMIT 1;
                """,
                (resolved_provider_id, resolved_booking_id),
            )
            if other_active:
                conn.rollback()
                return {
                    "success": False,
                    "httpStatus": 409,
                    "error": f"Provider already has active visit #{other_active['id']} and cannot accept another concurrently.",
                }

            prov_name = prov_lock.get("name") or "Care Specialist"
            prov_phone = prov_lock.get("phone") or ""
            prov_title = prov_lock.get("title") or "Registered Nurse (RN)"
            generated_otp = booking.get("start_service_otp") or str(random.randint(1000, 9999))

            if attempt_row:
                execute_stmt(
                    conn,
                    "UPDATE visit_dispatch_attempts SET outcome = 'accepted', responded_at = NOW() WHERE id = %s;",
                    (attempt_row["id"],),
                )
                execute_stmt(
                    conn,
                    "UPDATE booking_requests SET status = 'ACCEPTED', responded_at = NOW() WHERE id = %s;",
                    (attempt_row["id"],),
                )

            execute_stmt(
                conn,
                "UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = NOW() WHERE visit_id = %s AND outcome = 'pending';",
                (resolved_booking_id,),
            )
            execute_stmt(
                conn,
                "UPDATE booking_requests SET status = 'EXPIRED', responded_at = NOW() WHERE booking_id = %s AND status = 'PENDING';",
                (resolved_booking_id,),
            )
            execute_stmt(
                conn,
                """
                UPDATE bookings
                SET status = 'accepted',
                    provider_id = %s,
                    provider_name = %s,
                    request_expires_at = NULL,
                    start_service_otp = COALESCE(NULLIF(start_service_otp, ''), %s),
                    current_eta_minutes = COALESCE(current_eta_minutes, 15)
                WHERE id = %s;
                """,
                (resolved_provider_id, prov_name, generated_otp, resolved_booking_id),
            )
            execute_stmt(conn, "UPDATE providers SET is_available = 0 WHERE id = %s;", (resolved_provider_id,))
            execute_stmt(
                conn,
                "UPDATE provider_live_locations SET duty_status = 'dispatched', active_booking_id = %s WHERE provider_id = %s;",
                (resolved_booking_id, resolved_provider_id),
            )

            updated_row = query_one(conn, "SELECT * FROM bookings WHERE id = %s LIMIT 1;", (resolved_booking_id,))
            enriched = redact_and_enrich_booking(conn, map_booking_row(updated_row)) if updated_row else None
            result = {
                "success": True,
                "httpStatus": 200,
                "status": "ACCEPTED",
                "bookingStatus": "accepted",
                "bookingId": resolved_booking_id,
                "patientId": booking.get("patient_id"),
                "providerId": resolved_provider_id,
                "providerName": prov_name,
                "providerPhone": prov_phone,
                "providerTitle": prov_title,
                "booking": enriched,
            }
        elif action_upper == "DECLINE":
            if attempt_row:
                execute_stmt(
                    conn,
                    "UPDATE visit_dispatch_attempts SET outcome = 'declined', responded_at = NOW() WHERE id = %s;",
                    (attempt_row["id"],),
                )
                execute_stmt(
                    conn,
                    "UPDATE booking_requests SET status = 'REJECTED', responded_at = NOW() WHERE id = %s;",
                    (attempt_row["id"],),
                )
            else:
                decline_id = f"vda-dec-{_base36_now()}-{random.randint(1000, 9999)}"
                execute_stmt(
                    conn,
                    """
                    INSERT INTO visit_dispatch_attempts
                      (id, visit_id, provider_id, attempt_number, pass_number, outcome, requested_at, expires_at, responded_at)
                    VALUES (%s, %s, %s, 1, 1, 'declined', NOW(), NOW(), NOW());
                    """,
                    (decline_id, resolved_booking_id, resolved_provider_id),
                )

            execute_stmt(
                conn,
                """
                UPDATE bookings
                SET status = 'requested', provider_id = NULL, provider_name = NULL, request_expires_at = NULL
                WHERE id = %s;
                """,
                (resolved_booking_id,),
            )

            next_dispatch = None
            mode = str(booking.get("assignment_mode") or "AUTO").upper()
            if mode == "AUTO":
                next_dispatch = dispatch_next_provider_for_visit_in_db(resolved_booking_id, conn=conn)

            result = {
                "success": True,
                "httpStatus": 200,
                "status": "DECLINED",
                "bookingId": resolved_booking_id,
                "patientId": booking.get("patient_id"),
                "providerId": resolved_provider_id,
                "requestId": (attempt_row or {}).get("id"),
                "assignmentMode": mode,
                "nextDispatch": next_dispatch,
                "message": (
                    "Request declined. Immediately routed to next eligible specialist."
                    if mode == "AUTO"
                    else "Request declined by provider."
                ),
            }
        else:
            conn.rollback()
            return {"success": False, "httpStatus": 400, "error": "Invalid action. Expected ACCEPT or DECLINE."}

    if result.get("status") == "ACCEPTED":
        booking_obj = result.get("booking") or {}
        emit_realtime_event(
            "booking_accepted",
            bookingId=result["bookingId"],
            patientId=result.get("patientId") or booking_obj.get("patientId"),
            providerId=result["providerId"],
            providerName=result.get("providerName"),
            providerTitle=result.get("providerTitle"),
            status="ACCEPTED",
            bookingStatus="accepted",
            booking=booking_obj,
            provider={
                "id": result["providerId"],
                "name": booking_obj.get("providerName") or result.get("providerName"),
                "title": booking_obj.get("providerTitle") or result.get("providerTitle"),
                "avatar": booking_obj.get("providerAvatar"),
                "rating": booking_obj.get("providerRating"),
                "reviewCount": booking_obj.get("providerReviewCount"),
                "experienceYears": booking_obj.get("providerExperienceYears"),
                "skills": booking_obj.get("providerSkills") or [],
                "qualifications": booking_obj.get("providerQualifications"),
                "maskedCallEnabled": True,
            },
        )
    elif result.get("status") == "DECLINED":
        emit_realtime_event(
            "booking_declined",
            bookingId=result["bookingId"],
            patientId=result.get("patientId"),
            providerId=result.get("providerId"),
            requestId=result.get("requestId"),
            assignmentMode=result.get("assignmentMode"),
            status="REJECTED",
            remainingSeconds=0,
            message=result.get("message"),
        )
        if result.get("nextDispatch"):
            _emit_dispatch_result_event(result["nextDispatch"], is_reroute=True)

    return result
