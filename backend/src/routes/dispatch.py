from fastapi import APIRouter, Body, Query, Response
from fastapi.responses import JSONResponse
from typing import Any, Dict, List, Optional

from src.config import ACCEPTANCE_WINDOW_SECONDS, PRE_ACCEPTANCE_REDACTION_STATUSES
from src.database import execute_stmt, mysql_pool, query_all, query_one, safe_json_parse
from src.services import booking_service, dispatch_service

router = APIRouter()
NO_STORE_HEADERS = {"Cache-Control": "no-store, no-cache, must-revalidate, private"}


def _db_unavailable_response(err: Exception) -> JSONResponse:
    return JSONResponse(
        status_code=503,
        headers=NO_STORE_HEADERS,
        content={
            "success": False,
            "error": "Database Connection Error / Service Unavailable",
            "detail": str(err),
        },
    )


@router.get("/api/v1/tracking/{booking_id}")
def get_live_tracking(booking_id: str, response: Response):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    try:
        booking = booking_service.get_single_booking_sync(booking_id)
    except Exception as err:
        return _db_unavailable_response(err)

    if not booking:
        return JSONResponse(status_code=404, content={"error": "Booking not found"}, headers=NO_STORE_HEADERS)

    status_lower = str(booking.get("status") or "").lower()
    if status_lower in PRE_ACCEPTANCE_REDACTION_STATUSES:
        return {
            "status": booking.get("status"),
            "providerRedacted": True,
            "masked_call_enabled": False,
            "message": booking.get("statusMessage") or "Finding and confirming your care provider...",
        }

    coords = booking.get("exactCoordinates") or {}
    return {
        "status": booking.get("status"),
        "providerRedacted": False,
        "masked_call_enabled": True,
        "eta_minutes": booking.get("currentEtaMinutes") or 15,
        "latitude": coords.get("latitude"),
        "longitude": coords.get("longitude"),
        "speed_kmh": 28.0,
        "providerName": booking.get("providerName"),
        "providerTitle": booking.get("providerTitle"),
        "providerAvatar": booking.get("providerAvatar"),
        "providerRating": booking.get("providerRating"),
        "providerSkills": booking.get("providerSkills") or [],
        "notes": "Active tracking updates",
    }


@router.get("/api/v1/providers/eligible")
@router.get("/api/providers/eligible")
def get_eligible_providers(
    response: Response,
    serviceIds: str = Query(default=""),
    patientLat: Optional[float] = Query(default=None),
    patientLng: Optional[float] = Query(default=None),
    bookingId: Optional[str] = Query(default=None),
    patientId: Optional[str] = Query(default=None),
    mode: Optional[str] = Query(default=None),
):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    dispatch_service.maybe_sweep_expired_dispatches_sync(3.0)

    service_ids = [s.strip() for s in serviceIds.split(",") if s.strip()] if serviceIds else []
    exclude_ids: List[str] = []

    try:
        with mysql_pool.connection() as conn:
            resolved_lat = patientLat
            resolved_lng = patientLng
            bk_row: Optional[Dict[str, Any]] = None
            if bookingId:
                bk_row = query_one(conn, "SELECT booking_items, address_id, patient_id FROM bookings WHERE id = %s LIMIT 1;", (bookingId,))
                if bk_row and bk_row.get("booking_items") and not service_ids:
                    items = safe_json_parse(bk_row["booking_items"]) or []
                    service_ids = [
                        str(i.get("serviceId") or i.get("id"))
                        for i in items
                        if isinstance(i, dict) and (i.get("serviceId") or i.get("id"))
                    ]
                if not service_ids:
                    item_rows = query_all(conn, "SELECT service_id FROM booking_items WHERE booking_id = %s;", (bookingId,))
                    service_ids = [str(r["service_id"]) for r in item_rows if r.get("service_id")]
                dec_rows = query_all(
                    conn,
                    "SELECT DISTINCT provider_id FROM visit_dispatch_attempts WHERE visit_id = %s AND outcome = 'declined';",
                    (bookingId,),
                )
                exclude_ids = [r["provider_id"] for r in dec_rows if r.get("provider_id")]

            if resolved_lat is None or resolved_lng is None:
                resolved_lat, resolved_lng = dispatch_service.resolve_patient_coordinates(
                    conn,
                    booking_row=bk_row,
                    patient_id=patientId,
                )

            res = dispatch_service.query_eligible_providers_in_db(
                conn,
                service_ids,
                resolved_lat,
                resolved_lng,
                exclude_ids,
                mode=mode,
            )
            if isinstance(res, dict) and "providers" in res:
                return res
            providers_list = res if isinstance(res, list) else []
            return {"providers": providers_list, "count": len(providers_list)}
    except Exception as err:
        return _db_unavailable_response(err)


@router.post("/api/v1/bookings/{booking_id}/request-provider")
def request_provider(booking_id: str, payload: Dict[str, Any] = Body(...)):
    provider_id = payload.get("providerId")
    if not provider_id:
        return JSONResponse(status_code=400, headers=NO_STORE_HEADERS, content={"error": "providerId is required"})

    try:
        res = dispatch_service.dispatch_next_provider_for_visit_in_db(booking_id, preferred_provider_id=provider_id)
    except Exception as err:
        return _db_unavailable_response(err)

    if not res.get("success"):
        return JSONResponse(status_code=res.get("httpStatus", 409), headers=NO_STORE_HEADERS, content=res)

    return JSONResponse(
        status_code=200,
        headers=NO_STORE_HEADERS,
        content={
            "success": True,
            "requestId": res.get("requestId"),
            "bookingId": booking_id,
            "status": res.get("status"),
            "bookingStatus": res.get("bookingStatus"),
            "expiresInSeconds": ACCEPTANCE_WINDOW_SECONDS,
            "expiresAt": res.get("expiresAt"),
            "maskedCallEnabled": False,
            "message": "Finding and confirming your care provider...",
        },
    )


@router.get("/api/v1/bookings/{booking_id}/request-status")
def get_booking_request_status(booking_id: str, response: Response):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    dispatch_service.maybe_sweep_expired_dispatches_sync(2.0)

    try:
        with mysql_pool.connection() as conn:
            booking = query_one(conn, "SELECT * FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
            if not booking:
                return {"status": "NONE", "remainingSeconds": 0, "bookingId": booking_id}

            bk_status_lower = str(booking.get("status") or "").lower()
            if bk_status_lower == "no_provider_available":
                return {
                    "status": "NO_PROVIDER_AVAILABLE",
                    "bookingStatus": "no_provider_available",
                    "remainingSeconds": 0,
                    "bookingId": booking_id,
                    "maskedCallEnabled": False,
                    "message": "No providers are currently available. Please retry.",
                }

            if bk_status_lower == "cancelled":
                return {
                    "status": "CANCELLED",
                    "bookingStatus": "cancelled",
                    "remainingSeconds": 0,
                    "bookingId": booking_id,
                    "maskedCallEnabled": False,
                }

            if bk_status_lower not in PRE_ACCEPTANCE_REDACTION_STATUSES:
                enriched = dispatch_service.redact_and_enrich_booking(conn, dispatch_service.map_booking_row(booking))
                return {
                    "status": "ACCEPTED",
                    "bookingStatus": booking.get("status"),
                    "remainingSeconds": 0,
                    "bookingId": booking_id,
                    "providerId": enriched.get("providerId"),
                    "maskedCallEnabled": True,
                    "provider": {
                        "id": enriched.get("providerId"),
                        "name": enriched.get("providerName"),
                        "title": enriched.get("providerTitle"),
                        "avatar": enriched.get("providerAvatar"),
                        "rating": enriched.get("providerRating"),
                        "reviewCount": enriched.get("providerReviewCount"),
                        "experienceYears": enriched.get("providerExperienceYears"),
                        "skills": enriched.get("providerSkills") or [],
                        "qualifications": enriched.get("providerQualifications"),
                        "maskedCallEnabled": True,
                    },
                }

            def _query_latest_attempt():
                return query_one(
                    conn,
                    """
                    SELECT *, (TIMESTAMPDIFF(SECOND, NOW(), expires_at)) AS remaining_seconds
                    FROM visit_dispatch_attempts
                    WHERE visit_id = %s
                    ORDER BY (outcome = 'pending') DESC, pass_number DESC, attempt_number DESC, requested_at DESC
                    LIMIT 1;
                    """,
                    (booking_id,),
                )

            attempt = _query_latest_attempt()

            if (
                attempt
                and attempt.get("outcome") == "pending"
                and int(attempt.get("remaining_seconds") or 0) <= 0
                and str(booking.get("assignment_mode") or "AUTO").upper() == "AUTO"
            ):
                dispatch_service.dispatch_next_provider_for_visit_in_db(booking_id)
                recheck_bk = query_one(conn, "SELECT * FROM bookings WHERE id = %s LIMIT 1;", (booking_id,))
                if recheck_bk and str(recheck_bk.get("status") or "").lower() == "no_provider_available":
                    return {
                        "status": "NO_PROVIDER_AVAILABLE",
                        "bookingStatus": "no_provider_available",
                        "remainingSeconds": 0,
                        "bookingId": booking_id,
                        "maskedCallEnabled": False,
                        "message": "No providers are currently available. Please retry.",
                    }
                attempt = _query_latest_attempt()

            if not attempt:
                return {
                    "status": "NONE",
                    "bookingStatus": booking.get("status"),
                    "remainingSeconds": 0,
                    "bookingId": booking_id,
                    "maskedCallEnabled": False,
                    "message": "Finding and confirming your care provider...",
                }

            remaining_seconds = max(0, int(attempt.get("remaining_seconds") or 0))
            mode = str(booking.get("assignment_mode") or "AUTO").upper()

            attempt_provider_id = attempt.get("provider_id")
            manual_provider_id = attempt_provider_id if mode == "MANUAL" else None
            provider_summary = None
            if attempt_provider_id:
                p_row = query_one(
                    conn,
                    """
                    SELECT p.id, p.title, p.avatar, u.name
                    FROM providers p
                    LEFT JOIN users u ON p.user_id = u.uid
                    WHERE p.id = %s
                    LIMIT 1;
                    """,
                    (attempt_provider_id,),
                )
                if p_row:
                    provider_summary = {
                        "id": p_row.get("id"),
                        "name": p_row.get("name") or "Selected Care Specialist",
                        "title": p_row.get("title") or "Registered Nurse (RN)",
                        "avatar": p_row.get("avatar") or "",
                    }

            if attempt.get("outcome") == "pending" and remaining_seconds > 0:
                return {
                    "status": "PENDING",
                    "bookingStatus": booking.get("status"),
                    "remainingSeconds": remaining_seconds,
                    "bookingId": booking_id,
                    "requestId": attempt.get("id"),
                    "attemptNumber": attempt.get("attempt_number"),
                    "passNumber": attempt.get("pass_number"),
                    "assignmentMode": mode,
                    "selectedProviderId": manual_provider_id,
                    "requestedProviderId": attempt_provider_id,
                    "selectedProviderSummary": provider_summary,
                    "maskedCallEnabled": False,
                    "message": (
                        f"Direct request sent to {provider_summary['name']}. Waiting for confirmation..."
                        if mode == "MANUAL" and provider_summary
                        else (
                            f"Awaiting confirmation from {provider_summary['name']}..."
                            if provider_summary
                            else "Finding and confirming your care provider..."
                        )
                    ),
                }

            if attempt.get("outcome") == "declined":
                return {
                    "status": "REJECTED",
                    "bookingStatus": booking.get("status"),
                    "remainingSeconds": 0,
                    "bookingId": booking_id,
                    "requestId": attempt.get("id"),
                    "assignmentMode": mode,
                    "selectedProviderId": manual_provider_id,
                    "requestedProviderId": attempt_provider_id,
                    "selectedProviderSummary": provider_summary,
                    "maskedCallEnabled": False,
                    "message": (
                        "Selected specialist declined this request."
                        if mode == "MANUAL"
                        else "Provider was unable to accept. Choosing next specialist..."
                    ),
                }

            if attempt.get("outcome") == "timed_out" or remaining_seconds <= 0:
                return {
                    "status": "EXPIRED",
                    "bookingStatus": booking.get("status"),
                    "remainingSeconds": 0,
                    "bookingId": booking_id,
                    "requestId": attempt.get("id"),
                    "assignmentMode": mode,
                    "selectedProviderId": manual_provider_id,
                    "requestedProviderId": attempt_provider_id,
                    "selectedProviderSummary": provider_summary,
                    "maskedCallEnabled": False,
                    "message": "20-second response window elapsed.",
                }

            return {
                "status": "NONE",
                "bookingStatus": booking.get("status"),
                "remainingSeconds": 0,
                "bookingId": booking_id,
                "assignmentMode": mode,
                "maskedCallEnabled": False,
            }
    except Exception as err:
        return _db_unavailable_response(err)


@router.post("/api/v1/booking-requests/{request_id}/respond")
def respond_to_booking_request(request_id: str, payload: Dict[str, Any] = Body(...)):
    action = str(payload.get("action") or "").upper()
    if action not in {"ACCEPT", "DECLINE"}:
        return JSONResponse(status_code=400, headers=NO_STORE_HEADERS, content={"error": "Invalid action. Expected ACCEPT or DECLINE."})
    try:
        res = dispatch_service.respond_to_visit_offer_in_db(request_id, None, action, payload.get("providerId"))
    except Exception as err:
        return _db_unavailable_response(err)
    if not res.get("success"):
        return JSONResponse(status_code=res.get("httpStatus", 409), headers=NO_STORE_HEADERS, content=res)
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)


@router.get("/api/v1/providers/{provider_id}/incoming-requests")
def get_provider_incoming_requests(provider_id: str, response: Response):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    dispatch_service.maybe_sweep_expired_dispatches_sync(2.0)

    try:
        with mysql_pool.connection() as conn:
            rows = query_all(
                conn,
                """
                SELECT vda.id AS request_id, vda.visit_id AS booking_id, vda.provider_id,
                       vda.attempt_number, vda.pass_number, vda.expires_at,
                       (TIMESTAMPDIFF(SECOND, NOW(), vda.expires_at)) AS remaining_seconds,
                       b.service_name, b.patient_name, b.delivery_address,
                       b.total_amount, b.booking_items, b.assignment_mode
                FROM visit_dispatch_attempts vda
                JOIN bookings b ON vda.visit_id = b.id
                WHERE vda.provider_id = %s
                  AND vda.outcome = 'pending'
                  AND vda.expires_at > NOW()
                  AND b.status IN ('requested', 'awaiting_provider_approval', 'assigning')
                ORDER BY vda.requested_at DESC;
                """,
                (provider_id,),
            )

            return [
                {
                    "requestId": r["request_id"],
                    "bookingId": r["booking_id"],
                    "providerId": r["provider_id"],
                    "attemptNumber": r.get("attempt_number") or 1,
                    "passNumber": r.get("pass_number") or 1,
                    "remainingSeconds": max(0, int(r.get("remaining_seconds") or 0)),
                    "expiresAt": dispatch_service._safe_iso(r.get("expires_at")),
                    "serviceName": r.get("service_name"),
                    "patientName": r.get("patient_name"),
                    "deliveryAddress": r.get("delivery_address"),
                    "totalAmount": float(r.get("total_amount") or 0),
                    "assignmentMode": r.get("assignment_mode") or "AUTO",
                    "bookingItems": safe_json_parse(r.get("booking_items")),
                }
                for r in rows
                if int(r.get("remaining_seconds") or 0) > 0
            ]
    except Exception as err:
        return _db_unavailable_response(err)


@router.post("/api/v1/bookings/{booking_id}/switch-to-auto")
def switch_to_auto(booking_id: str):
    try:
        with mysql_pool.connection() as conn:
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
                "UPDATE bookings SET assignment_mode = 'AUTO', status = 'requested', provider_id = NULL, provider_name = NULL, request_expires_at = NULL WHERE id = %s AND LOWER(status) NOT IN ('accepted', 'enroute', 'on_the_way', 'in_progress', 'completed', 'cancelled');",
                (booking_id,),
            )

        res = dispatch_service.dispatch_next_provider_for_visit_in_db(booking_id)
    except Exception as err:
        return _db_unavailable_response(err)

    if not res.get("success"):
        return JSONResponse(status_code=res.get("httpStatus", 400), headers=NO_STORE_HEADERS, content=res)

    return JSONResponse(
        status_code=200,
        headers=NO_STORE_HEADERS,
        content={
            "success": True,
            "bookingId": booking_id,
            "assignmentMode": "AUTO",
            "status": res.get("bookingStatus") or "requested",
            "requestId": res.get("requestId"),
            "expiresInSeconds": ACCEPTANCE_WINDOW_SECONDS,
            "booking": res.get("booking"),
            "maskedCallEnabled": False,
            "message": (
                "No providers are currently available. Please retry."
                if res.get("bookingStatus") == "no_provider_available"
                else "Auto-dispatch started. Finding and confirming your care provider..."
            ),
        },
    )


@router.post("/api/v1/bookings/{booking_id}/retry-dispatch")
def retry_dispatch(booking_id: str):
    try:
        with mysql_pool.connection() as conn:
            execute_stmt(
                conn,
                "UPDATE bookings SET status = 'requested', assignment_mode = 'AUTO', provider_id = NULL, provider_name = NULL, request_expires_at = NULL WHERE id = %s AND LOWER(status) IN ('no_provider_available', 'requested', 'assigning');",
                (booking_id,),
            )

        res = dispatch_service.dispatch_next_provider_for_visit_in_db(booking_id, ignore_prior_timeouts=True)
    except Exception as err:
        return _db_unavailable_response(err)

    if not res.get("success"):
        return JSONResponse(status_code=res.get("httpStatus", 400), headers=NO_STORE_HEADERS, content=res)

    return JSONResponse(
        status_code=200,
        headers=NO_STORE_HEADERS,
        content={
            "success": True,
            "bookingId": booking_id,
            "status": res.get("bookingStatus") or "requested",
            "requestId": res.get("requestId"),
            "expiresInSeconds": ACCEPTANCE_WINDOW_SECONDS,
            "booking": res.get("booking"),
            "maskedCallEnabled": False,
            "message": (
                "No providers are currently available. Please retry shortly."
                if res.get("bookingStatus") == "no_provider_available"
                else "Retrying dispatch. Finding and confirming your care provider..."
            ),
        },
    )
