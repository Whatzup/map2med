from fastapi import APIRouter, Body, Header, Query, Response
from fastapi.responses import JSONResponse
from typing import Any, Dict, Optional

from src.services import booking_service, catalog_service, dispatch_service

router = APIRouter()
NO_STORE_HEADERS = {"Cache-Control": "no-store, no-cache, must-revalidate, private"}


@router.get("/api/visits")
@router.get("/api/v1/visits")
def list_visits(
    response: Response,
    providerId: Optional[str] = Query(default=None),
    status: str = Query(default="all"),
    search: Optional[str] = Query(default=None),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    norm_status = (status or "all").strip().lower()
    if norm_status not in {"all", "active", "completed", "cancelled"}:
        return JSONResponse(
            status_code=400,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Invalid status filter. Allowed: active, completed, cancelled, all."},
        )
    try:
        return booking_service.get_visits_sync(
            provider_id=providerId,
            status_filter=norm_status,
            search=search,
            limit=limit,
            offset=offset,
        )
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )


@router.get("/api/visits/{visit_id}")
@router.get("/api/v1/visits/{visit_id}")
def get_visit(
    visit_id: str,
    response: Response,
    providerId: Optional[str] = Query(default=None),
):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    try:
        visit = booking_service.get_visit_details_sync(visit_id, provider_id=providerId)
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )
    if not visit:
        return JSONResponse(status_code=404, content={"error": "Visit not found"}, headers=NO_STORE_HEADERS)
    return {"success": True, "visit": visit}


@router.get("/api/bookings")
@router.get("/api/v1/bookings")
def list_bookings(
    response: Response,
    activeOnly: str = Query(default="false"),
    active: str = Query(default="false"),
    limit: int = Query(default=60, ge=1, le=200),
):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    is_active = activeOnly.lower() == "true" or active.lower() == "true"
    try:
        return booking_service.get_all_bookings_sync(active_only=is_active, limit=limit)
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )


@router.get("/api/bookings/active")
def list_active_bookings(response: Response, limit: int = Query(default=60, ge=1, le=200)):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    try:
        return booking_service.get_all_bookings_sync(active_only=True, limit=limit)
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )


@router.get("/api/bookings/{booking_id}")
@router.get("/api/v1/bookings/{booking_id}")
def get_booking(booking_id: str, response: Response):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    try:
        booking = booking_service.get_single_booking_sync(booking_id)
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )
    if not booking:
        return JSONResponse(status_code=404, content={"error": "Booking not found"}, headers=NO_STORE_HEADERS)
    return booking


def _db_unavailable(err: Exception) -> JSONResponse:
    return JSONResponse(
        status_code=503,
        headers=NO_STORE_HEADERS,
        content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
    )


@router.post("/api/bookings")
@router.post("/api/v1/bookings")
async def create_booking(payload: Dict[str, Any] = Body(...)):
    patient_id = payload.get("patientId") or payload.get("patient_id")
    patient_phone = payload.get("patientPhone") or payload.get("patient_phone")
    try:
        existing_active = await booking_service.check_existing_active_booking(patient_id, patient_phone)
        if existing_active:
            return JSONResponse(
                status_code=409,
                headers=NO_STORE_HEADERS,
                content={
                    "error": "You have an ongoing appointment. To book a new service, please complete or cancel your ongoing appointment.",
                    "activeBookingId": existing_active.get("id"),
                    "activeBooking": existing_active,
                },
            )
        new_booking = await booking_service.create_booking(payload)
        return JSONResponse(status_code=201, headers=NO_STORE_HEADERS, content=new_booking)
    except booking_service.BookingDispatchError as err:
        return JSONResponse(
            status_code=err.status_code,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": err.message, **(err.detail or {})},
        )
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/payments/create-order")
@router.post("/api/v1/payments/create-order")
def create_payment_order(payload: Dict[str, Any] = Body(...)):
    try:
        res = booking_service.create_gateway_payment_order(payload)
        return JSONResponse(status_code=201, headers=NO_STORE_HEADERS, content=res)
    except ValueError as err:
        return JSONResponse(status_code=400, headers=NO_STORE_HEADERS, content={"success": False, "error": str(err)})
    except Exception as err:
        return JSONResponse(
            status_code=500,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": f"Failed to initialize payment order: {err}"},
        )


@router.post("/api/payments/verify")
@router.post("/api/v1/payments/verify")
def verify_payment_signature(payload: Dict[str, Any] = Body(...)):
    try:
        res = booking_service.verify_gateway_payment_signature(payload)
        if not res.get("success"):
            return JSONResponse(status_code=400, headers=NO_STORE_HEADERS, content=res)
        return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)
    except ValueError as err:
        return JSONResponse(status_code=400, headers=NO_STORE_HEADERS, content={"success": False, "error": str(err)})
    except Exception as err:
        return JSONResponse(
            status_code=500,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": f"Payment cryptographic signature verification error: {err}"},
        )


@router.post("/api/payments/webhook")
@router.post("/api/v1/payments/webhook")
def payment_webhook(payload: Dict[str, Any] = Body(...)):
    try:
        res = booking_service.process_payment_webhook(payload)
        return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)
    except Exception as err:
        return _db_unavailable(err)


@router.patch("/api/bookings/{booking_id}/status")
@router.put("/api/v1/bookings/{booking_id}/status")
async def update_booking_status(booking_id: str, payload: Dict[str, Any] = Body(...)):
    status_val = payload.get("status", "")
    notes_or_vitals = payload.get("vitalsRecorded") if payload.get("vitalsRecorded") is not None else payload.get("notes")
    try:
        updated = await booking_service.update_booking_status(
            booking_id,
            status_val,
            notes_or_vitals,
            payload.get("progressChecklist"),
            admin_override=bool(payload.get("adminOverride")),
        )
        return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=updated)
    except booking_service.BookingDispatchError as err:
        return JSONResponse(
            status_code=err.status_code,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": err.message, **(err.detail or {})},
        )
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/bookings/{booking_id}/accept")
@router.post("/api/bookings/{booking_id}/approve")
def accept_booking(booking_id: str, payload: Dict[str, Any] = Body(default={})):
    try:
        res = dispatch_service.respond_to_visit_offer_in_db(None, booking_id, "ACCEPT", payload.get("providerId"))
    except Exception as err:
        return _db_unavailable(err)
    if not res.get("success"):
        return JSONResponse(status_code=res.get("httpStatus", 409), headers=NO_STORE_HEADERS, content=res)
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res.get("booking"))


@router.post("/api/bookings/{booking_id}/decline")
def decline_booking(booking_id: str, payload: Dict[str, Any] = Body(default={})):
    try:
        res = dispatch_service.respond_to_visit_offer_in_db(None, booking_id, "DECLINE", payload.get("providerId"))
    except Exception as err:
        return _db_unavailable(err)
    if not res.get("success"):
        return JSONResponse(status_code=res.get("httpStatus", 409), headers=NO_STORE_HEADERS, content=res)
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)


@router.post("/api/bookings/{booking_id}/provider-cancel")
async def provider_cancel(booking_id: str, payload: Dict[str, Any] = Body(default={})):
    try:
        updated = await booking_service.provider_cancel_booking(booking_id, payload.get("reason"))
        return {"success": True, "booking": updated}
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/bookings/{booking_id}/enroute")
async def set_enroute(booking_id: str, payload: Dict[str, Any] = Body(default={})):
    eta = payload.get("etaMinutes")
    eta_int = int(eta) if isinstance(eta, (int, float)) else 18
    try:
        return await booking_service.set_booking_enroute(booking_id, eta_int)
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/bookings/{booking_id}/arrived")
async def set_arrived(booking_id: str):
    try:
        return await booking_service.set_booking_arrived(booking_id)
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/bookings/{booking_id}/start-service")
async def start_service(booking_id: str, payload: Dict[str, Any] = Body(default={})):
    otp = payload.get("otp")
    if not otp:
        return JSONResponse(status_code=400, content={"error": "4-digit OTP is required to start service"})
    try:
        result = await booking_service.verify_otp_and_start_service(booking_id, str(otp))
    except Exception as err:
        return _db_unavailable(err)
    if not result.get("success"):
        return JSONResponse(status_code=403, content=result)
    return result


@router.patch("/api/bookings/{booking_id}/items/{item_id}")
async def update_item_status(booking_id: str, item_id: str, payload: Dict[str, Any] = Body(...)):
    status_val = payload.get("status")
    if not status_val:
        return JSONResponse(status_code=400, content={"error": "Status is required"})
    try:
        return await booking_service.update_booking_item_status(booking_id, item_id, status_val)
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/bookings/{booking_id}/verify-checkout-otp")
async def verify_checkout_otp(booking_id: str, payload: Dict[str, Any] = Body(default={})):
    otp = payload.get("otp")
    if not otp:
        return JSONResponse(status_code=400, headers=NO_STORE_HEADERS, content={"success": False, "error": "4-digit Check-Out OTP is required"})
    try:
        result = await booking_service.verify_checkout_otp_and_complete(booking_id, str(otp), notes=payload.get("notes"))
    except Exception as err:
        return _db_unavailable(err)
    if not result.get("success"):
        return JSONResponse(status_code=result.get("httpStatus", 403), headers=NO_STORE_HEADERS, content=result)
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=result)


@router.post("/api/bookings/{booking_id}/complete-provider")
async def complete_by_provider(booking_id: str, payload: Dict[str, Any] = Body(default={})):
    try:
        updated = await booking_service.complete_booking_by_provider(booking_id, notes=payload.get("notes"))
        return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=updated)
    except booking_service.BookingDispatchError as err:
        return JSONResponse(
            status_code=err.status_code,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": err.message, **(err.detail or {})},
        )
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/bookings/{booking_id}/complete-patient")
async def complete_by_patient(booking_id: str, payload: Dict[str, Any] = Body(default={})):
    try:
        updated = await booking_service.complete_booking_by_patient(booking_id, notes=payload.get("notes"))
        return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=updated)
    except booking_service.BookingDispatchError as err:
        return JSONResponse(
            status_code=err.status_code,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": err.message, **(err.detail or {})},
        )
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/bookings/{booking_id}/cancel")
@router.patch("/api/bookings/{booking_id}/cancel")
@router.post("/api/v1/bookings/{booking_id}/cancel")
@router.patch("/api/v1/bookings/{booking_id}/cancel")
@router.post("/api/visits/{booking_id}/cancel")
@router.patch("/api/visits/{booking_id}/cancel")
async def cancel_booking(booking_id: str, payload: Dict[str, Any] = Body(default={})):
    resolved_id = booking_id or payload.get("visit_id") or payload.get("bookingId")
    patient_id = payload.get("patient_id") or payload.get("patientId")
    patient_phone = payload.get("patient_phone") or payload.get("patientPhone")
    reason = payload.get("reason")
    if not resolved_id:
        return JSONResponse(
            status_code=400,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "visit_id / bookingId is required."},
        )
    try:
        res = await booking_service.cancel_booking_in_db(resolved_id, patient_id, reason, patient_phone=patient_phone)
    except Exception as err:
        return _db_unavailable(err)
    if not res.get("success"):
        return JSONResponse(
            status_code=res.get("httpStatus", 400),
            headers=NO_STORE_HEADERS,
            content={
                "success": False,
                "error": res.get("error") or "Could not cancel booking.",
                "status": res.get("currentStatus"),
                "currentStatus": res.get("currentStatus"),
                "booking": res.get("booking"),
            },
        )
    return JSONResponse(
        status_code=200,
        headers=NO_STORE_HEADERS,
        content={"success": True, "status": "cancelled", "booking": res.get("booking")},
    )


@router.post("/api/bookings/{booking_id}/review")
@router.post("/api/v1/bookings/{booking_id}/review")
def submit_visit_review(
    booking_id: str,
    payload: Dict[str, Any] = Body(...),
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    try:
        res = catalog_service.submit_visit_review(
            booking_id=booking_id,
            payload=payload,
            requester_id=x_user_id,
        )
    except Exception as err:
        return _db_unavailable(err)

    if not res.get("success"):
        return JSONResponse(
            status_code=res.get("httpStatus", 400),
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": res.get("error") or "Failed to submit visit review."},
        )

    return JSONResponse(
        status_code=201,
        headers=NO_STORE_HEADERS,
        content={
            "success": True,
            "review": res.get("review"),
            "providerStats": res.get("providerStats"),
            "booking": res.get("booking"),
        },
    )
