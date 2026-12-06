from __future__ import annotations

from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse

from src.services import admin_auth, admin_service
from src.services.admin_auth import (
    AdminPrincipal,
    get_current_admin,
    require_admin_role,
    require_permission,
)

router = APIRouter(prefix="/api/admin", tags=["admin"])
NO_STORE_HEADERS = {"Cache-Control": "no-store, no-cache, must-revalidate, private"}


# ---------------------------------------------------------------------------
# Admin Auth, First-Run Bootstrap & TOTP 2FA
# ---------------------------------------------------------------------------


@router.get("/auth/bootstrap-status")
def admin_bootstrap_status():
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=admin_auth.get_bootstrap_status())


@router.post("/auth/bootstrap")
def admin_bootstrap(request: Request, payload: Dict[str, Any] = Body(...)):
    res = admin_auth.bootstrap_first_admin(
        name=str(payload.get("name") or ""),
        email=str(payload.get("email") or ""),
        password=str(payload.get("password") or ""),
        passcode=payload.get("passcode"),
        enable_2fa=bool(payload.get("enable2fa")),
        ip_address=request.client.host if request.client else "unknown",
        user_agent=request.headers.get("user-agent", ""),
    )
    return JSONResponse(status_code=201, headers=NO_STORE_HEADERS, content=res)


@router.post("/auth/login")
def admin_login(request: Request, payload: Dict[str, Any] = Body(...)):
    res = admin_auth.login_admin_credentials(
        email=str(payload.get("identifier") or payload.get("username") or payload.get("email") or ""),
        password=str(payload.get("password") or ""),
        ip_address=request.client.host if request.client else "unknown",
        user_agent=request.headers.get("user-agent", ""),
    )
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)


@router.post("/auth/2fa/verify")
def admin_verify_2fa(request: Request, payload: Dict[str, Any] = Body(...)):
    res = admin_auth.verify_admin_2fa_challenge(
        challenge_token=str(payload.get("challengeToken") or ""),
        code=str(payload.get("code") or ""),
        ip_address=request.client.host if request.client else "unknown",
        user_agent=request.headers.get("user-agent", ""),
    )
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)


@router.get("/auth/me")
def admin_me(admin: AdminPrincipal = Depends(get_current_admin)):
    return JSONResponse(
        status_code=200,
        headers=NO_STORE_HEADERS,
        content={
            "uid": admin.uid,
            "email": admin.email,
            "name": admin.name,
            "adminRole": admin.admin_role,
            "is2faEnabled": admin.is_2fa_enabled,
            "permissions": sorted(f"{r}:{a}" for r, a in admin.permissions),
        },
    )


@router.post("/auth/2fa/setup")
def admin_2fa_setup(admin: AdminPrincipal = Depends(get_current_admin)):
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=admin_auth.setup_2fa_for_admin(admin))


@router.post("/auth/2fa/enable")
def admin_2fa_enable(payload: Dict[str, Any] = Body(...), admin: AdminPrincipal = Depends(get_current_admin)):
    return JSONResponse(
        status_code=200,
        headers=NO_STORE_HEADERS,
        content=admin_auth.enable_2fa_for_admin(admin, str(payload.get("code") or "")),
    )


@router.post("/auth/2fa/disable")
def admin_2fa_disable(payload: Dict[str, Any] = Body(...), admin: AdminPrincipal = Depends(get_current_admin)):
    return JSONResponse(
        status_code=200,
        headers=NO_STORE_HEADERS,
        content=admin_auth.disable_2fa_for_admin(admin, str(payload.get("code") or "")),
    )


# ---------------------------------------------------------------------------
# Overview Metrics & Operational Queue
# ---------------------------------------------------------------------------


@router.get("/overview/metrics")
def admin_overview_metrics(_admin: AdminPrincipal = Depends(require_permission("overview", "read"))):
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=admin_service.get_overview_metrics())


# ---------------------------------------------------------------------------
# Provider Verification & Bank/PAN KYC
# ---------------------------------------------------------------------------


@router.get("/providers/verification-queue")
def admin_providers_queue(
    status: str = Query(default="all"),
    search: str = Query(default=""),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=20, ge=1, le=100),
    _admin: AdminPrincipal = Depends(require_permission("providers", "read")),
):
    data = admin_service.list_providers_for_verification(
        status_filter=status,
        search=search,
        page=page,
        limit=limit,
    )
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=data)


@router.post("/providers/{provider_id}/verify")
def admin_verify_provider(
    provider_id: str,
    payload: Dict[str, Any] = Body(...),
    admin: AdminPrincipal = Depends(require_permission("providers", "verify")),
):
    res = admin_service.verify_provider_account(
        admin=admin,
        provider_id=provider_id,
        verification_status=str(payload.get("verificationStatus") or payload.get("status") or ""),
        rejection_reason=payload.get("rejectionReason"),
        license_expires_at=payload.get("licenseExpiresAt"),
        commission_rate_pct=float(payload["commissionRatePct"]) if payload.get("commissionRatePct") is not None else None,
        notes=payload.get("notes"),
    )
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)


@router.patch("/providers/{provider_id}/documents/{doc_id}")
def admin_verify_provider_doc(
    provider_id: str,
    doc_id: str,
    payload: Dict[str, Any] = Body(...),
    admin: AdminPrincipal = Depends(require_permission("providers", "verify")),
):
    res = admin_service.verify_provider_document_admin(
        admin=admin,
        provider_id=provider_id,
        doc_id=doc_id,
        status=str(payload.get("status") or ""),
        rejection_reason=payload.get("rejectionReason"),
        document_expiry_date=payload.get("documentExpiryDate"),
        review_notes=payload.get("reviewNotes"),
    )
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)


@router.post("/providers/{provider_id}/verify-bank")
def admin_verify_provider_bank(
    provider_id: str,
    payload: Dict[str, Any] = Body(...),
    admin: AdminPrincipal = Depends(require_permission("providers", "verify")),
):
    res = admin_service.upsert_and_verify_provider_bank(
        admin=admin,
        provider_id=provider_id,
        account_holder_name=str(payload.get("accountHolderName") or ""),
        account_number=payload.get("accountNumber"),
        ifsc_code=str(payload.get("ifscCode") or ""),
        upi_id=payload.get("upiId"),
        pan_number=str(payload.get("panNumber") or ""),
        penny_drop_status=str(payload.get("pennyDropStatus") or "verified"),
    )
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)


# ---------------------------------------------------------------------------
# Live Bookings & Visit Inspector
# ---------------------------------------------------------------------------


@router.get("/bookings")
def admin_list_bookings(
    bucket: str = Query(default="all"),
    search: str = Query(default=""),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=20, ge=1, le=100),
    _admin: AdminPrincipal = Depends(require_permission("bookings", "read")),
):
    data = admin_service.list_admin_bookings(bucket=bucket, search=search, page=page, limit=limit)
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=data)


@router.get("/bookings/{booking_id}/timeline")
def admin_booking_timeline(
    booking_id: str,
    admin: AdminPrincipal = Depends(require_permission("bookings", "read")),
):
    data = admin_service.get_admin_booking_timeline(admin, booking_id)
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=data)


@router.post("/bookings/{booking_id}/reassign")
async def admin_reassign_booking(
    booking_id: str,
    payload: Dict[str, Any] = Body(...),
    admin: AdminPrincipal = Depends(require_permission("bookings", "write")),
):
    res = await admin_service.reassign_booking_provider_admin(
        admin=admin,
        booking_id=booking_id,
        provider_id=payload.get("providerId"),
        mode=str(payload.get("mode") or "MANUAL"),
        reason=str(payload.get("reason") or "Admin operational reassignment"),
    )
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)


@router.patch("/bookings/{booking_id}/override-status")
async def admin_override_booking_status(
    booking_id: str,
    payload: Dict[str, Any] = Body(...),
    admin: AdminPrincipal = Depends(require_permission("bookings", "override")),
):
    res = await admin_service.override_booking_status_admin(
        admin=admin,
        booking_id=booking_id,
        new_status=str(payload.get("status") or ""),
        reason=str(payload.get("reason") or ""),
    )
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)


# ---------------------------------------------------------------------------
# Users & Admin Staff RBAC
# ---------------------------------------------------------------------------


@router.get("/users")
def admin_list_users(
    role: str = Query(default="all"),
    status: str = Query(default="all"),
    search: str = Query(default=""),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=20, ge=1, le=100),
    _admin: AdminPrincipal = Depends(require_permission("users", "read")),
):
    data = admin_service.list_admin_users(role_filter=role, status_filter=status, search=search, page=page, limit=limit)
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=data)


@router.patch("/users/{uid}/status")
def admin_update_user_status(
    uid: str,
    payload: Dict[str, Any] = Body(...),
    admin: AdminPrincipal = Depends(require_permission("users", "write")),
):
    res = admin_service.update_user_account_status(
        admin=admin,
        target_uid=uid,
        account_status=str(payload.get("accountStatus") or ""),
        reason=payload.get("reason"),
    )
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)


@router.post("/staff")
def admin_upsert_staff(
    payload: Dict[str, Any] = Body(...),
    admin: AdminPrincipal = Depends(require_admin_role(["super_admin"])),
):
    res = admin_service.create_or_update_admin_staff(
        admin=admin,
        name=str(payload.get("name") or ""),
        email=str(payload.get("email") or ""),
        admin_role=str(payload.get("adminRole") or ""),
        password=payload.get("password"),
    )
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)


# ---------------------------------------------------------------------------
# Catalog & Pricing
# ---------------------------------------------------------------------------


@router.get("/catalog/services")
def admin_list_catalog(
    category: str = Query(default="all"),
    search: str = Query(default=""),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=50, ge=1, le=100),
    _admin: AdminPrincipal = Depends(require_permission("catalog", "read")),
):
    data = admin_service.list_admin_catalog(category=category, search=search, page=page, limit=limit)
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=data)


@router.post("/catalog/services")
def admin_create_service(
    payload: Dict[str, Any] = Body(...),
    admin: AdminPrincipal = Depends(require_permission("catalog", "write")),
):
    res = admin_service.create_admin_service(admin, payload)
    return JSONResponse(status_code=201, headers=NO_STORE_HEADERS, content=res)


@router.patch("/catalog/services/{service_id}")
def admin_update_service(
    service_id: str,
    payload: Dict[str, Any] = Body(...),
    admin: AdminPrincipal = Depends(require_permission("catalog", "write")),
):
    res = admin_service.update_admin_service(admin, service_id, payload)
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)


@router.delete("/catalog/services/{service_id}")
def admin_delete_service(
    service_id: str,
    admin: AdminPrincipal = Depends(require_permission("catalog", "write")),
):
    res = admin_service.delete_admin_service(admin, service_id)
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=res)


# ---------------------------------------------------------------------------
# Audit Logs
# ---------------------------------------------------------------------------


@router.get("/audit-logs")
def admin_list_audit_logs(
    targetType: str = Query(default="all"),
    action: str = Query(default=""),
    search: str = Query(default=""),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=30, ge=1, le=100),
    _admin: AdminPrincipal = Depends(require_permission("audit_logs", "read")),
):
    data = admin_service.list_admin_audit_logs(
        target_type=targetType,
        action_filter=action,
        search=search,
        page=page,
        limit=limit,
    )
    return JSONResponse(status_code=200, headers=NO_STORE_HEADERS, content=data)
