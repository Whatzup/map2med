from fastapi import APIRouter, Body, Query, Response
from fastapi.responses import JSONResponse
from typing import Any, Dict, Optional

from src.database import mysql_pool
from src.services import catalog_service, dispatch_service

router = APIRouter()
NO_STORE_HEADERS = {"Cache-Control": "no-store, no-cache, must-revalidate, private"}


def _db_unavailable(err: Exception) -> JSONResponse:
    return JSONResponse(
        status_code=503,
        headers=NO_STORE_HEADERS,
        content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
    )


@router.get("/api/services")
@router.get("/api/v1/services")
def list_services(response: Response):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    try:
        return catalog_service.get_all_services()
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/services/{service_id}")
@router.get("/api/v1/services/{service_id}")
def get_service(service_id: str, response: Response):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    try:
        service = catalog_service.get_service_by_id(service_id)
    except Exception as err:
        return _db_unavailable(err)
    if not service:
        return JSONResponse(status_code=404, headers=NO_STORE_HEADERS, content={"success": False, "error": "Service not found"})
    return service


@router.post("/api/services")
def create_service(payload: Dict[str, Any] = Body(...)):
    try:
        return JSONResponse(status_code=201, headers=NO_STORE_HEADERS, content=catalog_service.insert_service(payload))
    except Exception as err:
        return _db_unavailable(err)


@router.put("/api/services/{service_id}/pricing")
def update_service_pricing(service_id: str, payload: Dict[str, Any] = Body(...)):
    try:
        return JSONResponse(
            status_code=200,
            headers=NO_STORE_HEADERS,
            content=catalog_service.update_service_rate(
                service_id,
                float(payload.get("price", 0)),
                payload.get("baseAmountLabel"),
            ),
        )
    except Exception as err:
        return _db_unavailable(err)


@router.delete("/api/services/{service_id}")
def remove_service(service_id: str):
    try:
        return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=catalog_service.delete_service(service_id))
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/categories")
@router.get("/api/v1/categories")
def list_categories(response: Response):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    try:
        return catalog_service.get_all_categories()
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/v1/care-durations")
def list_care_durations(response: Response):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    try:
        return catalog_service.get_all_care_durations()
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/stats")
def get_stats(response: Response):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    try:
        return catalog_service.get_database_stats()
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/providers")
def list_providers(response: Response, availableOnly: str = Query(default="false")):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    try:
        return catalog_service.get_all_providers_sync(available_only=(availableOnly.lower() == "true"))
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/v1/specialists")
def list_specialists(
    response: Response,
    serviceIds: str = Query(default=""),
    serviceId: str = Query(default=""),
    patientLat: Optional[float] = Query(default=None),
    patientLng: Optional[float] = Query(default=None),
    patientId: Optional[str] = Query(default=None),
):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    dispatch_service.maybe_sweep_expired_dispatches_sync(3.0)
    raw_services = serviceIds or serviceId
    service_ids = [s.strip() for s in raw_services.split(",") if s.strip()] if raw_services else []
    try:
        with mysql_pool.connection() as conn:
            resolved_lat = patientLat
            resolved_lng = patientLng
            if (resolved_lat is None or resolved_lng is None) and patientId:
                resolved_lat, resolved_lng = dispatch_service.resolve_patient_coordinates(conn, patient_id=patientId)
            res = dispatch_service.query_eligible_providers_in_db(
                conn,
                service_ids,
                resolved_lat,
                resolved_lng,
                mode="choose",
            )
            if isinstance(res, dict) and "providers" in res:
                return res
            providers_list = res if isinstance(res, list) else []
            return {"providers": providers_list, "count": len(providers_list)}
    except Exception as err:
        return _db_unavailable(err)


@router.get("/api/providers/best-available")
def get_best_available_provider():
    try:
        return catalog_service.get_best_available_provider()
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )


@router.patch("/api/providers/{provider_id}/availability")
def toggle_provider_availability(provider_id: str, payload: Dict[str, Any] = Body(...)):
    try:
        return catalog_service.toggle_provider_availability(provider_id, bool(payload.get("isAvailable")))
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )


@router.patch("/api/provider-documents/{doc_id}/verify")
def verify_provider_document(doc_id: str, payload: Dict[str, Any] = Body(...)):
    try:
        return catalog_service.update_document_status(
            doc_id,
            payload.get("status", "verified"),
            payload.get("rejectionReason"),
        )
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )


@router.patch("/api/providers/{provider_id}/profile")
def patch_provider_profile(provider_id: str, payload: Dict[str, Any] = Body(...)):
    try:
        updated = catalog_service.update_provider_profile(provider_id, payload)
        return {"success": True, "provider": updated}
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )


@router.patch("/api/provider/skills")
def patch_provider_skills_body(payload: Dict[str, Any] = Body(...)):
    try:
        target_badges = payload.get("badges") or payload.get("skills") or []
        updated = catalog_service.update_provider_profile(
            payload.get("providerId", ""), {"badges": target_badges}
        )
        return {"success": True, "provider": updated}
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )


@router.patch("/api/providers/{provider_id}/skills")
def patch_provider_skills_param(provider_id: str, payload: Dict[str, Any] = Body(...)):
    try:
        target_badges = payload.get("badges") or payload.get("skills") or []
        updated = catalog_service.update_provider_profile(provider_id, {"badges": target_badges})
        return {"success": True, "provider": updated}
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )


@router.post("/api/providers/{provider_id}/documents")
def upload_provider_document(provider_id: str, payload: Dict[str, Any] = Body(...)):
    try:
        doc = catalog_service.add_provider_document(
            provider_id,
            payload.get("docType") or "Medical License",
            payload.get("fileName") or "Credential_Document.pdf",
        )
        return JSONResponse(status_code=201, content={"success": True, "document": doc})
    except Exception as err:
        return JSONResponse(
            status_code=503,
            headers=NO_STORE_HEADERS,
            content={"success": False, "error": "Database Connection Error / Service Unavailable", "detail": str(err)},
        )
