import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Optional
from fastapi import APIRouter, Body, File, Form, Query, UploadFile
from fastapi.responses import JSONResponse

from src.config import PROJECT_ROOT
from src.database import mysql_pool, query_one
from src.services import catalog_service

router = APIRouter()
NO_STORE_HEADERS = {"Cache-Control": "no-store, no-cache, must-revalidate, private"}
UPLOAD_DIR = PROJECT_ROOT / "backend" / "uploads" / "prescriptions"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
ALLOWED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".pdf"}
MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024  # 10 MB


def _db_unavailable(err: Exception) -> JSONResponse:
    return JSONResponse(
        status_code=503,
        headers=NO_STORE_HEADERS,
        content={
            "success": False,
            "error": "Database Connection Error / Service Unavailable",
            "detail": str(err),
        },
    )


@router.get("/api/health")
async def health():
    return {
        "status": "ok",
        "service": "Map2Medic Python FastAPI Backend",
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@router.get("/api/v1/health")
async def v1_health():
    return {"status": "online", "service": "Map2Medic API", "version": "1.0.0"}


@router.get("/api/db-status")
def db_status():
    try:
        with mysql_pool.connection() as conn:
            row = query_one(conn, "SELECT 1 AS ok;")
        is_ok = bool(row and row.get("ok") == 1)
        return JSONResponse(
            status_code=200 if is_ok else 503,
            headers=NO_STORE_HEADERS,
            content={
                "isDbAvailable": is_ok,
                "engine": "FastAPI Python + Hostinger MySQL (/backend)",
                "timestamp": datetime.now(timezone.utc).isoformat(),
            },
        )
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={
                "isDbAvailable": False,
                "error": "Database Connection Error / Service Unavailable",
                "detail": str(err),
                "timestamp": datetime.now(timezone.utc).isoformat(),
            },
        )


@router.post("/api/admin/clean-db")
def clean_db():
    env_mode = (os.getenv("ENVIRONMENT") or os.getenv("NODE_ENV") or "").strip().lower()
    allow_prod_clean = (os.getenv("ALLOW_ADMIN_DB_CLEAN") or "").strip().lower() == "true"
    if env_mode == "production" and not allow_prod_clean:
        return JSONResponse(
            status_code=403,
            headers=NO_STORE_HEADERS,
            content={
                "success": False,
                "error": "Database reset is disabled in production.",
            },
        )
    try:
        result = catalog_service.clean_operational_database()
        return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=result)
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/config")
def get_config():
    try:
        return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=catalog_service.get_app_config())
    except Exception as err:
        return _db_unavailable(err)


@router.put("/api/config")
def update_config(payload: Dict[str, Any] = Body(...)):
    key = payload.get("key")
    if not key:
        return JSONResponse(status_code=400, headers=NO_STORE_HEADERS, content={"success": False, "error": "Config key required"})
    try:
        return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=catalog_service.update_app_config(str(key), payload.get("value")))
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/cart")
def get_cart(userId: str = Query(default="usr-1793031809995-fb3ed")):
    try:
        return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=catalog_service.get_cart(userId))
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/cart")
@router.post("/api/cart/items")
def add_cart_item(payload: Dict[str, Any] = Body(...)):
    try:
        item = catalog_service.add_cart_item(payload)
        return JSONResponse(status_code=201, headers=NO_STORE_HEADERS, content=item)
    except ValueError as err:
        return JSONResponse(status_code=400, headers=NO_STORE_HEADERS, content={"success": False, "error": str(err)})
    except Exception as err:
        return _db_unavailable(err)


@router.patch("/api/cart/items/{item_id}")
def update_cart_item(
    item_id: str,
    payload: Dict[str, Any] = Body(...),
    userId: Optional[str] = Query(default=None),
):
    delta = payload.get("delta")
    quantity = payload.get("quantity")
    resolved_user_id = payload.get("userId") or payload.get("user_id") or userId
    try:
        updated = catalog_service.update_cart_item_quantity(
            item_id,
            delta=int(delta) if delta is not None else None,
            quantity=int(quantity) if quantity is not None else None,
            user_id=str(resolved_user_id).strip() if resolved_user_id else None,
        )
        return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=updated)
    except LookupError as err:
        return JSONResponse(status_code=404, headers=NO_STORE_HEADERS, content={"success": False, "error": str(err)})
    except Exception as err:
        return _db_unavailable(err)


@router.delete("/api/cart/items/{item_id}")
def remove_cart_item(item_id: str, userId: Optional[str] = Query(default=None)):
    try:
        return JSONResponse(
            status_code=200,
            headers=NO_STORE_HEADERS,
            content=catalog_service.remove_cart_item(item_id, user_id=userId),
        )
    except Exception as err:
        return _db_unavailable(err)


@router.delete("/api/cart")
def clear_cart(userId: str = Query(default="usr-1793031809995-fb3ed")):
    try:
        return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=catalog_service.clear_cart(userId))
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/geocode/ip")
async def ip_geocode():
    result = await catalog_service.ip_geocode()
    if not result.get("success"):
        return JSONResponse(status_code=502, headers=NO_STORE_HEADERS, content=result)
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=result)


@router.get("/api/providers/{provider_id}/reviews")
def get_reviews(provider_id: str):
    try:
        return {"success": True, "reviews": catalog_service.get_reviews_for_provider(provider_id)}
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/reviews")
def create_review(payload: Dict[str, Any] = Body(...)):
    try:
        return JSONResponse(status_code=201, headers=NO_STORE_HEADERS, content={"success": True, "review": catalog_service.create_review(payload)})
    except ValueError as err:
        return JSONResponse(status_code=400, headers=NO_STORE_HEADERS, content={"success": False, "error": str(err)})
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/patients/{patient_id}/prescriptions")
def get_prescriptions(patient_id: str, familyMemberId: Optional[str] = Query(default=None)):
    try:
        return JSONResponse(
            status_code=200,
            headers=NO_STORE_HEADERS,
            content={"success": True, "prescriptions": catalog_service.get_prescriptions(patient_id, family_member_id=familyMemberId)},
        )
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/patients/{patient_id}/prescriptions")
def create_patient_prescription(patient_id: str, payload: Dict[str, Any] = Body(...)):
    try:
        merged = {**payload, "patientId": payload.get("familyMemberId") or patient_id}
        return JSONResponse(
            status_code=201,
            headers=NO_STORE_HEADERS,
            content={"success": True, "prescription": catalog_service.create_prescription(merged)},
        )
    except ValueError as err:
        return JSONResponse(status_code=400, headers=NO_STORE_HEADERS, content={"success": False, "error": str(err)})
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/prescriptions")
def create_prescription(payload: Dict[str, Any] = Body(...)):
    try:
        return JSONResponse(status_code=201, headers=NO_STORE_HEADERS, content={"success": True, "prescription": catalog_service.create_prescription(payload)})
    except ValueError as err:
        return JSONResponse(status_code=400, headers=NO_STORE_HEADERS, content={"success": False, "error": str(err)})
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/prescriptions/upload")
async def upload_prescription_file(
    file: UploadFile = File(...),
    patientId: Optional[str] = Form(default=None),
    familyMemberId: Optional[str] = Form(default=None),
    bookingId: Optional[str] = Form(default=None),
    medicationName: Optional[str] = Form(default="Verified Prescription Document"),
    doctor: Optional[str] = Form(default="Attending Physician"),
    instructions: Optional[str] = Form(default=""),
):
    try:
        orig_name = file.filename or "prescription.pdf"
        ext = Path(orig_name).suffix.lower()
        if ext not in ALLOWED_EXTENSIONS:
            return JSONResponse(
                status_code=400,
                headers=NO_STORE_HEADERS,
                content={"success": False, "error": f"Invalid file type. Allowed: {', '.join(sorted(ALLOWED_EXTENSIONS))}"},
            )

        content = await file.read()
        if len(content) > MAX_FILE_SIZE_BYTES:
            return JSONResponse(
                status_code=400,
                headers=NO_STORE_HEADERS,
                content={"success": False, "error": "File size exceeds 10 MB limit."},
            )

        safe_base = re.sub(r"[^\w\-.]", "_", Path(orig_name).stem)[:40]
        saved_filename = f"{uuid.uuid4().hex[:12]}_{safe_base}{ext}"
        target_path = UPLOAD_DIR / saved_filename
        target_path.write_bytes(content)

        file_url = f"/uploads/prescriptions/{saved_filename}"

        payload = {
            "patientId": familyMemberId or patientId,
            "familyMemberId": familyMemberId,
            "bookingId": bookingId,
            "medicationName": medicationName or "Verified Prescription Document",
            "doctor": doctor or "Attending Physician",
            "instructions": instructions or "",
            "fileUrl": file_url,
            "fileName": orig_name,
        }
        prescription = catalog_service.create_prescription(payload)
        return JSONResponse(
            status_code=201,
            headers=NO_STORE_HEADERS,
            content={"success": True, "prescription": prescription, "fileUrl": file_url, "fileName": orig_name},
        )
    except ValueError as err:
        return JSONResponse(status_code=400, headers=NO_STORE_HEADERS, content={"success": False, "error": str(err)})
    except Exception as err:
        return _db_unavailable(err)


@router.delete("/api/patients/{patient_id}/prescriptions/{rx_id}")
@router.delete("/api/prescriptions/{rx_id}")
def delete_patient_prescription(rx_id: str, patient_id: Optional[str] = None):
    try:
        res_del = catalog_service.delete_prescription(rx_id)
        if not res_del.get("deleted"):
            return JSONResponse(status_code=404, headers=NO_STORE_HEADERS, content={"success": False, "error": "Prescription not found."})
        return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content={"success": True, "id": rx_id})
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/patients/{patient_id}/vitals")
def get_vitals(patient_id: str):
    try:
        return JSONResponse(
            status_code=200,
            headers=NO_STORE_HEADERS,
            content={"success": True, "vitals": catalog_service.get_vitals_history(patient_id)},
        )
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/vitals")
def get_vitals_by_query(patient_id: str = Query(..., alias="patient_id")):
    try:
        return JSONResponse(
            status_code=200,
            headers=NO_STORE_HEADERS,
            content={"success": True, "vitals": catalog_service.get_vitals_history(patient_id)},
        )
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/vitals")
def record_vitals(payload: Dict[str, Any] = Body(...)):
    try:
        return JSONResponse(status_code=201, headers=NO_STORE_HEADERS, content={"success": True, "vitals": catalog_service.record_vitals(payload)})
    except ValueError as err:
        return JSONResponse(status_code=400, headers=NO_STORE_HEADERS, content={"success": False, "error": str(err)})
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/providers/{provider_id}/schedules")
def get_schedules(provider_id: str):
    try:
        return {"success": True, "schedules": catalog_service.get_schedules(provider_id)}
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/schedules")
def update_schedule(payload: Dict[str, Any] = Body(...)):
    try:
        return {"success": True, "schedule": catalog_service.update_schedule(payload)}
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/providers/{provider_id}/payouts")
def get_payouts(provider_id: str):
    try:
        return {"success": True, "payouts": catalog_service.get_payouts(provider_id)}
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/payouts")
def create_payout(payload: Dict[str, Any] = Body(...)):
    try:
        return JSONResponse(status_code=201, headers=NO_STORE_HEADERS, content={"success": True, "payout": catalog_service.create_payout(payload)})
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/bookings/{booking_id}/messages")
def get_messages(booking_id: str):
    try:
        return {"success": True, "messages": catalog_service.get_messages(booking_id)}
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/messages")
def post_message(payload: Dict[str, Any] = Body(...)):
    try:
        return JSONResponse(status_code=201, headers=NO_STORE_HEADERS, content={"success": True, "message": catalog_service.send_message(payload)})
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/users/{user_id}/notifications")
def get_notifications(user_id: str):
    try:
        return JSONResponse(
            status_code=200,
            headers=NO_STORE_HEADERS,
            content={"success": True, "notifications": catalog_service.get_notifications(user_id)},
        )
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )


@router.post("/api/notifications")
def create_notification(payload: Dict[str, Any] = Body(...)):
    try:
        return JSONResponse(
            status_code=201,
            headers=NO_STORE_HEADERS,
            content={"success": True, "notification": catalog_service.create_notification(payload)},
        )
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )


@router.patch("/api/notifications/{notif_id}/read")
def mark_notification_read(notif_id: str):
    try:
        return {"success": True, "notification": catalog_service.mark_notification_read(notif_id)}
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )


@router.patch("/api/users/{user_id}/notifications/read-all")
def mark_all_notifications_read(user_id: str):
    try:
        return catalog_service.mark_all_notifications_read(user_id)
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )


@router.delete("/api/users/{user_id}/notifications")
def clear_user_notifications(user_id: str):
    try:
        return catalog_service.clear_notifications(user_id)
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )


@router.get("/api/feedback/app/me")
@router.get("/api/v1/feedback/app/me")
def get_my_app_feedback(
    userId: str = Query(default=""),
    role: Optional[str] = Query(default=None),
):
    try:
        fb = catalog_service.get_my_app_feedback(userId, user_role=role)
        return JSONResponse(
            status_code=200,
            headers=NO_STORE_HEADERS,
            content={"success": True, "feedback": fb},
        )
    except Exception as err:
        return _db_unavailable(err)


@router.post("/api/feedback/app")
@router.post("/api/v1/feedback/app")
@router.put("/api/feedback/app")
@router.put("/api/v1/feedback/app")
def post_app_feedback(payload: Dict[str, Any] = Body(...)):
    try:
        fb = catalog_service.submit_app_feedback(payload)
        return JSONResponse(
            status_code=200 if fb.get("isUpdated") else 201,
            headers=NO_STORE_HEADERS,
            content={"success": True, "feedback": fb},
        )
    except ValueError as err:
        return JSONResponse(
            status_code=400,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": str(err)},
        )
    except LookupError as err:
        return JSONResponse(
            status_code=404,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": str(err)},
        )
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/admin/feedback/app")
@router.get("/api/v1/admin/feedback/app")
def get_admin_app_feedback(
    role: Optional[str] = Query(default=None),
    rating: Optional[int] = Query(default=None),
):
    try:
        data = catalog_service.list_admin_app_feedback(role=role, rating=rating)
        return JSONResponse(
            status_code=200,
            headers=NO_STORE_HEADERS,
            content={"success": True, **data},
        )
    except ValueError as err:
        return JSONResponse(
            status_code=400,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": str(err)},
        )
    except Exception as err:
        return _db_unavailable(err)
