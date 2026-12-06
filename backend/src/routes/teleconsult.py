from fastapi import APIRouter, Body, Query, Response
from fastapi.responses import JSONResponse
from typing import Any, Dict, Optional

from src.services import teleconsult_service

router = APIRouter()
NO_STORE_HEADERS = {"Cache-Control": "no-store, no-cache, must-revalidate, private"}


@router.post("/api/teleconsult/sessions")
def create_tele_session(response: Response, payload: Dict[str, Any] = Body(...)):
    response.headers.update(NO_STORE_HEADERS)
    booking_id = payload.get("bookingId") or payload.get("booking_id")
    provider_id = payload.get("providerId") or payload.get("provider_id")
    if not booking_id:
        return JSONResponse(status_code=400, content={"success": False, "error": "bookingId is required"})
    try:
        session = teleconsult_service.get_or_create_teleconsult_session(booking_id, supervising_doctor_id=provider_id)
        return {"success": True, "session": session}
    except Exception as err:
        return JSONResponse(status_code=503, content={"success": False, "error": str(err)})


@router.get("/api/teleconsult/sessions/booking/{booking_id}")
def get_tele_session_by_booking(booking_id: str, response: Response):
    response.headers.update(NO_STORE_HEADERS)
    try:
        session = teleconsult_service.get_teleconsult_session_by_booking(booking_id)
        if not session:
            # Auto-create if not found
            session = teleconsult_service.get_or_create_teleconsult_session(booking_id)
        return {"success": True, "session": session}
    except Exception as err:
        return JSONResponse(status_code=503, content={"success": False, "error": str(err)})


@router.patch("/api/teleconsult/sessions/{session_id}/start")
def start_tele_session(session_id: str, response: Response):
    response.headers.update(NO_STORE_HEADERS)
    try:
        session = teleconsult_service.start_teleconsult_session(session_id)
        return {"success": True, "session": session}
    except Exception as err:
        return JSONResponse(status_code=503, content={"success": False, "error": str(err)})


@router.patch("/api/teleconsult/sessions/{session_id}/complete")
def complete_tele_session(session_id: str, response: Response, payload: Dict[str, Any] = Body(default={})):
    response.headers.update(NO_STORE_HEADERS)
    try:
        directives = payload.get("clinicalDirectives") or payload.get("clinical_directives") or payload.get("notes")
        prescription = payload.get("prescriptionNotes") or payload.get("prescription_notes")
        res = teleconsult_service.complete_teleconsult_session(session_id, clinical_directives=directives, prescription_notes=prescription)
        return res
    except Exception as err:
        return JSONResponse(status_code=503, content={"success": False, "error": str(err)})
