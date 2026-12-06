from fastapi import APIRouter, Body, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from typing import Any, Dict

from src.services import auth_service

router = APIRouter()
NO_STORE_HEADERS = {"Cache-Control": "no-store, no-cache, must-revalidate, private"}


def _db_unavailable(err: Exception) -> JSONResponse:
    return JSONResponse(
        status_code=503,
        headers=NO_STORE_HEADERS,
        content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
    )


@router.post("/api/users/sync")
def sync_user(payload: Dict[str, Any] = Body(...)):
    uid = payload.get("uid")
    email = payload.get("email")
    if not uid or not email:
        raise HTTPException(status_code=400, detail="UID and email required")
    try:
        return auth_service.sync_or_register_user(payload)
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/auth/register")
def register_user(payload: Dict[str, Any] = Body(...)):
    if not payload.get("name") or not payload.get("email"):
        raise HTTPException(status_code=400, detail="Full name and email are required")
    try:
        res = auth_service.sync_or_register_user(payload)
        return JSONResponse(status_code=201, headers=NO_STORE_HEADERS, content=res)
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/auth/signup")
def auth_signup(payload: Dict[str, Any] = Body(...)):
    try:
        res = auth_service.signup_user(payload)
        return JSONResponse(status_code=res.get("httpStatus", 201), headers=NO_STORE_HEADERS, content=res)
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/auth/login/password")
def auth_login_password(payload: Dict[str, Any] = Body(...)):
    try:
        res = auth_service.login_with_password(
            payload.get("identifier", ""),
            payload.get("password", ""),
        )
        return JSONResponse(status_code=res.get("httpStatus", 200), headers=NO_STORE_HEADERS, content=res)
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/auth/otp/request")
@router.post("/api/auth/otp/send")
def auth_otp_request(payload: Dict[str, Any] = Body(...)):
    try:
        res = auth_service.request_otp(payload.get("identifier", ""))
        return JSONResponse(status_code=res.get("httpStatus", 200), headers=NO_STORE_HEADERS, content=res)
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/auth/otp/verify")
def auth_otp_verify(payload: Dict[str, Any] = Body(...)):
    try:
        res = auth_service.verify_otp(
            payload.get("identifier", ""),
            payload.get("code", ""),
            payload.get("role"),
        )
        return JSONResponse(status_code=res.get("httpStatus", 200), headers=NO_STORE_HEADERS, content=res)
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/auth/password/forgot")
def auth_forgot_password(payload: Dict[str, Any] = Body(...)):
    try:
        res = auth_service.forgot_password(payload.get("identifier", ""))
        return JSONResponse(status_code=res.get("httpStatus", 200), headers=NO_STORE_HEADERS, content=res)
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/auth/logout")
def auth_logout(request: Request, payload: Dict[str, Any] = Body(default={})):
    enriched_payload = {
        **(payload or {}),
        "ipAddress": request.client.host if request.client else "web-client",
        "userAgent": request.headers.get("user-agent", "Map2Medic-Web"),
    }
    try:
        res = auth_service.logout_user(enriched_payload)
        return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/patient/profile")
@router.get("/api/users/profile")
def get_patient_profile(
    uid: str = Query(default=""),
    email: str = Query(default=""),
    phone: str = Query(default=""),
):
    try:
        profile = auth_service.get_patient_profile(email=email, phone=phone, uid=uid)
    except Exception as err:
        return _db_unavailable(err)
    if not profile:
        raise HTTPException(status_code=404, detail="Patient profile not found")
    return profile


@router.put("/api/patient/profile")
@router.put("/api/users/profile")
def update_patient_profile(payload: Dict[str, Any] = Body(...)):
    try:
        return auth_service.update_patient_profile(payload)
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/users/{uid}/addresses")
def list_user_addresses(uid: str):
    try:
        return auth_service.get_user_addresses(uid)
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/users/{uid}/addresses")
def create_user_address(uid: str, payload: Dict[str, Any] = Body(...)):
    try:
        addr = auth_service.add_user_address(uid, payload)
        return JSONResponse(status_code=201, headers=NO_STORE_HEADERS, content=addr)
    except Exception as err:
        return _db_unavailable(err)


@router.put("/api/users/{uid}/addresses/{address_id}/default")
def set_default_address(uid: str, address_id: str):
    try:
        ok = auth_service.set_default_user_address(uid, address_id)
        return {"success": ok}
    except Exception as err:
        return _db_unavailable(err)


@router.delete("/api/users/{uid}/addresses/{address_id}")
def remove_user_address(uid: str, address_id: str):
    try:
        ok = auth_service.delete_user_address(uid, address_id)
        return {"success": ok}
    except Exception as err:
        return _db_unavailable(err)
