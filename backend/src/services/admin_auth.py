from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import struct
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Dict, Iterable, List, Optional, Set, Tuple
from urllib.parse import quote

import bcrypt
from fastapi import Depends, HTTPException, Request
from jose import JWTError, jwt

from src.database import execute_stmt, mysql_pool, query_all, query_one
from src.services.admin_schema import ensure_admin_schema

ADMIN_ROLES = (
    "super_admin",
    "clinical_verifier",
    "dispatch_ops",
    "finance_admin",
    "support_agent",
)

_EPHEMERAL_FALLBACK_SECRET = secrets.token_urlsafe(32)
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 30
CHALLENGE_TOKEN_EXPIRE_MINUTES = 5


def _get_jwt_secret() -> str:
    env_secret = (os.getenv("ADMIN_JWT_SECRET") or os.getenv("SECRET_KEY") or "").strip()
    if env_secret and env_secret != "super-secret-key-change-this-in-production":
        return env_secret
    return _EPHEMERAL_FALLBACK_SECRET


def _get_env_admin_passcode() -> str:
    return (os.getenv("ADMIN_ACCESS_PASSCODE") or "").strip()


def hash_password(password: str) -> str:
    if not password or len(password) < 8:
        raise ValueError("Password must be at least 8 characters long.")
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode("utf-8")


def verify_password(password: str, hashed: str) -> bool:
    if not password or not hashed:
        return False
    try:
        return bcrypt.checkpw(password.encode("utf-8"), hashed.encode("utf-8"))
    except Exception:
        return False


def generate_totp_secret() -> str:
    raw = secrets.token_bytes(20)
    return base64.b32encode(raw).decode("ascii").rstrip("=")


def build_totp_uri(email: str, secret: str, issuer: str = "Map2Medic Admin") -> str:
    label = quote(f"{issuer}:{email}")
    iss = quote(issuer)
    return f"otpauth://totp/{label}?secret={secret}&issuer={iss}&digits=6&period=30"


def _totp_at(secret: str, counter: int) -> str:
    padded = secret.strip().upper().replace(" ", "")
    padding_needed = (-len(padded)) % 8
    padded += "=" * padding_needed
    key = base64.b32decode(padded, casefold=True)
    msg = struct.pack(">Q", counter)
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code_int = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return f"{code_int % 1_000_000:06d}"


def verify_totp_code(secret: str, code: str, window: int = 1) -> bool:
    clean_code = (code or "").strip().replace(" ", "")
    if not secret or not clean_code.isdigit() or len(clean_code) != 6:
        return False
    current_step = int(time.time() // 30)
    for offset in range(-window, window + 1):
        expected = _totp_at(secret, current_step + offset)
        if hmac.compare_digest(clean_code, expected):
            return True
    return False


def _create_token(payload: Dict[str, Any], expires_minutes: int) -> str:
    now = datetime.now(timezone.utc)
    to_encode = {
        **payload,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=expires_minutes)).timestamp()),
    }
    return jwt.encode(to_encode, _get_jwt_secret(), algorithm=ALGORITHM)


def create_admin_access_token(user: Dict[str, Any]) -> str:
    return _create_token(
        {
            "sub": user["uid"],
            "email": user["email"],
            "name": user["name"],
            "role": "admin",
            "adminRole": user.get("admin_role") or "super_admin",
            "type": "admin_access",
        },
        ACCESS_TOKEN_EXPIRE_MINUTES,
    )


def create_2fa_challenge_token(user: Dict[str, Any]) -> str:
    return _create_token(
        {
            "sub": user["uid"],
            "email": user["email"],
            "type": "admin_2fa_challenge",
        },
        CHALLENGE_TOKEN_EXPIRE_MINUTES,
    )


def decode_token(token: str, expected_type: str) -> Dict[str, Any]:
    try:
        payload = jwt.decode(token, _get_jwt_secret(), algorithms=[ALGORITHM])
    except JWTError:
        raise HTTPException(status_code=401, detail="Invalid or expired admin session token.")
    if payload.get("type") != expected_type:
        raise HTTPException(status_code=401, detail="Invalid token scope for this operation.")
    return payload


@dataclass
class AdminPrincipal:
    uid: str
    email: str
    name: str
    admin_role: str
    is_2fa_enabled: bool
    permissions: Set[Tuple[str, str]]
    ip_address: str
    user_agent: str

    def has_permission(self, resource: str, action: str) -> bool:
        if self.admin_role == "super_admin":
            return True
        return (resource, action) in self.permissions


def _load_permissions_for_role(conn: Any, role_name: str) -> Set[Tuple[str, str]]:
    rows = query_all(
        conn,
        "SELECT resource, action FROM admin_permissions WHERE role_name = %s;",
        (role_name,),
    )
    return {(str(r["resource"]), str(r["action"])) for r in rows}


def get_current_admin(request: Request) -> AdminPrincipal:
    ensure_admin_schema()
    auth_header = (request.headers.get("authorization") or "").strip()
    if not auth_header.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Admin authentication required.")
    token = auth_header[7:].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Admin authentication token missing.")

    payload = decode_token(token, expected_type="admin_access")
    uid = str(payload.get("sub") or "").strip()
    if not uid:
        raise HTTPException(status_code=401, detail="Malformed admin session token.")

    with mysql_pool.connection() as conn:
        user = query_one(
            conn,
            """
            SELECT uid, email, name, role, admin_role, account_status, is_2fa_enabled
            FROM users
            WHERE uid = %s
            LIMIT 1;
            """,
            (uid,),
        )
        if not user or user.get("role") != "admin":
            raise HTTPException(status_code=403, detail="Admin role privileges required.")
        if (user.get("account_status") or "active") != "active":
            raise HTTPException(status_code=403, detail="Admin account is suspended or deactivated.")
        admin_role = str(user.get("admin_role") or "super_admin")
        if admin_role not in ADMIN_ROLES:
            raise HTTPException(status_code=403, detail="Invalid administrative sub-role.")
        perms = _load_permissions_for_role(conn, admin_role)

    return AdminPrincipal(
        uid=str(user["uid"]),
        email=str(user["email"]),
        name=str(user["name"]),
        admin_role=admin_role,
        is_2fa_enabled=bool(user.get("is_2fa_enabled")),
        permissions=perms,
        ip_address=request.client.host if request.client else "unknown",
        user_agent=(request.headers.get("user-agent") or "")[:255],
    )


def require_admin_role(allowed_roles: Iterable[str]) -> Callable[..., AdminPrincipal]:
    allowed = set(allowed_roles)

    def _dependency(admin: AdminPrincipal = Depends(get_current_admin)) -> AdminPrincipal:
        if admin.admin_role == "super_admin":
            return admin
        if admin.admin_role not in allowed:
            raise HTTPException(
                status_code=403,
                detail=f"Role '{admin.admin_role}' is not authorized for this action.",
            )
        return admin

    return _dependency


def require_permission(resource: str, action: str) -> Callable[..., AdminPrincipal]:
    def _dependency(admin: AdminPrincipal = Depends(get_current_admin)) -> AdminPrincipal:
        if not admin.has_permission(resource, action):
            raise HTTPException(
                status_code=403,
                detail=f"Missing required permission: {resource}:{action}.",
            )
        return admin

    return _dependency


def write_admin_audit_log(
    conn: Any,
    *,
    admin: Optional[AdminPrincipal],
    actor_user_id: Optional[str] = None,
    actor_role: Optional[str] = None,
    action: str,
    target_type: str,
    target_id: str,
    before_state: Optional[Dict[str, Any]] = None,
    after_state: Optional[Dict[str, Any]] = None,
    reason: Optional[str] = None,
    ip_address: Optional[str] = None,
    user_agent: Optional[str] = None,
) -> str:
    log_id = f"aud-{int(time.time() * 1000)}-{secrets.token_hex(4)}"
    resolved_actor = actor_user_id or (admin.uid if admin else None)
    resolved_role = actor_role or (admin.admin_role if admin else "system")
    resolved_ip = ip_address or (admin.ip_address if admin else None)
    resolved_ua = (user_agent or (admin.user_agent if admin else None) or "")[:255] or None

    def _serialize(obj: Optional[Dict[str, Any]]) -> Optional[str]:
        if obj is None:
            return None
        return json.dumps(obj, default=str)

    execute_stmt(
        conn,
        """
        INSERT INTO admin_audit_logs
          (id, actor_user_id, actor_role, action, target_type, target_id,
           before_state, after_state, reason, ip_address, user_agent, created_at)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW());
        """,
        (
            log_id,
            resolved_actor,
            resolved_role,
            action,
            target_type,
            target_id,
            _serialize(before_state),
            _serialize(after_state),
            reason,
            resolved_ip,
            resolved_ua,
        ),
    )
    return log_id


def get_bootstrap_status() -> Dict[str, Any]:
    ensure_admin_schema()
    with mysql_pool.connection() as conn:
        row = query_one(
            conn,
            """
            SELECT COUNT(*) AS cnt
            FROM users
            WHERE role = 'admin'
              AND account_status = 'active'
              AND password_hash IS NOT NULL
              AND password_hash <> '';
            """,
        )
    has_admin = int((row or {}).get("cnt") or 0) > 0
    return {
        "bootstrapRequired": not has_admin,
        "passcodeConfigured": bool(_get_env_admin_passcode()),
    }


def bootstrap_first_admin(
    *,
    name: str,
    email: str,
    password: str,
    passcode: Optional[str] = None,
    enable_2fa: bool = False,
    ip_address: str = "unknown",
    user_agent: str = "",
) -> Dict[str, Any]:
    ensure_admin_schema()
    clean_name = (name or "").strip()
    clean_email = (email or "").strip().lower()
    if not clean_name or not clean_email or "@" not in clean_email:
        raise HTTPException(status_code=400, detail="Valid full name and work email are required.")

    env_passcode = _get_env_admin_passcode()
    if env_passcode and not hmac.compare_digest((passcode or "").strip(), env_passcode):
        raise HTTPException(status_code=403, detail="Invalid admin setup passcode.")

    pw_hash = hash_password(password)
    totp_secret = generate_totp_secret() if enable_2fa else None

    with mysql_pool.transaction() as conn:
        existing_claimed = query_one(
            conn,
            """
            SELECT uid FROM users
            WHERE role = 'admin' AND password_hash IS NOT NULL AND password_hash <> ''
            LIMIT 1 FOR UPDATE;
            """,
        )
        if existing_claimed:
            raise HTTPException(
                status_code=409,
                detail="Primary Super Admin has already been claimed. Please sign in with your admin credentials.",
            )

        existing_user = query_one(
            conn,
            "SELECT uid, role FROM users WHERE LOWER(email) = %s LIMIT 1;",
            (clean_email,),
        )
        if existing_user:
            uid = str(existing_user["uid"])
            execute_stmt(
                conn,
                """
                UPDATE users
                SET name = %s,
                    role = 'admin',
                    admin_role = 'super_admin',
                    account_status = 'active',
                    password_hash = %s,
                    totp_secret = COALESCE(%s, totp_secret),
                    is_2fa_enabled = %s,
                    last_login_at = NOW()
                WHERE uid = %s;
                """,
                (clean_name, pw_hash, totp_secret, 1 if enable_2fa else 0, uid),
            )
        else:
            uid = f"adm-{int(time.time() * 1000)}-{secrets.token_hex(3)}"
            execute_stmt(
                conn,
                """
                INSERT INTO users
                  (uid, email, name, role, admin_role, account_status, password_hash, totp_secret, is_2fa_enabled, last_login_at, created_at)
                VALUES (%s, %s, %s, 'admin', 'super_admin', 'active', %s, %s, %s, NOW(), NOW());
                """,
                (uid, clean_email, clean_name, pw_hash, totp_secret, 1 if enable_2fa else 0),
            )

        user_row = {
            "uid": uid,
            "email": clean_email,
            "name": clean_name,
            "admin_role": "super_admin",
            "is_2fa_enabled": enable_2fa,
        }
        write_admin_audit_log(
            conn,
            admin=None,
            actor_user_id=uid,
            actor_role="super_admin",
            action="ADMIN_BOOTSTRAP_CLAIMED",
            target_type="user",
            target_id=uid,
            after_state={"email": clean_email, "admin_role": "super_admin", "is_2fa_enabled": enable_2fa},
            reason="Initial Super Admin account setup",
            ip_address=ip_address,
            user_agent=user_agent,
        )

    token = create_admin_access_token(user_row)
    result: Dict[str, Any] = {
        "success": True,
        "accessToken": token,
        "tokenType": "Bearer",
        "expiresInSeconds": ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        "admin": {
            "uid": uid,
            "email": clean_email,
            "name": clean_name,
            "adminRole": "super_admin",
            "is2faEnabled": enable_2fa,
            "permissions": sorted(f"{res}:{act}" for res, act in {(r, a) for r, a in [("all", "*")]}),
        },
    }
    if enable_2fa and totp_secret:
        result["totpSetup"] = {
            "secret": totp_secret,
            "otpauthUri": build_totp_uri(clean_email, totp_secret),
        }
    return result


def login_admin_credentials(
    *,
    email: str,
    password: str,
    ip_address: str = "unknown",
    user_agent: str = "",
) -> Dict[str, Any]:
    ensure_admin_schema()
    clean_ident = (email or "").strip().lower()
    if not clean_ident or not password:
        raise HTTPException(status_code=400, detail="Username/email and password are required.")

    with mysql_pool.connection() as conn:
        user = query_one(
            conn,
            """
            SELECT uid, email, name, role, admin_role, account_status, password_hash, totp_secret, is_2fa_enabled
            FROM users
            WHERE (LOWER(email) = %s OR LOWER(name) = %s) AND role = 'admin'
            ORDER BY (LOWER(email) = %s) DESC
            LIMIT 1;
            """,
            (clean_ident, clean_ident, clean_ident),
        )

        env_passcode = _get_env_admin_passcode()
        if not user:
            raise HTTPException(status_code=401, detail="Invalid admin username/email or password.")
        if (user.get("account_status") or "active") != "active":
            raise HTTPException(status_code=403, detail="This admin account is suspended.")

        stored_hash = user.get("password_hash") or ""
        pw_ok = verify_password(password, stored_hash) if stored_hash else False
        if not pw_ok and env_passcode and hmac.compare_digest(password, env_passcode):
            pw_ok = True
        if not pw_ok:
            raise HTTPException(status_code=401, detail="Invalid admin username/email or password.")

        admin_role = str(user.get("admin_role") or "super_admin")
        if bool(user.get("is_2fa_enabled")) and user.get("totp_secret"):
            challenge_token = create_2fa_challenge_token(user)
            return {
                "success": True,
                "requires2fa": True,
                "challengeToken": challenge_token,
                "message": "Enter the 6-digit authenticator code to complete sign-in.",
            }

        execute_stmt(conn, "UPDATE users SET last_login_at = NOW() WHERE uid = %s;", (user["uid"],))
        perms = _load_permissions_for_role(conn, admin_role)
        write_admin_audit_log(
            conn,
            admin=None,
            actor_user_id=str(user["uid"]),
            actor_role=admin_role,
            action="ADMIN_LOGIN",
            target_type="user",
            target_id=str(user["uid"]),
            after_state={"method": "password"},
            ip_address=ip_address,
            user_agent=user_agent,
        )

    token = create_admin_access_token({**user, "admin_role": admin_role})
    return {
        "success": True,
        "requires2fa": False,
        "accessToken": token,
        "tokenType": "Bearer",
        "expiresInSeconds": ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        "admin": {
            "uid": user["uid"],
            "email": user["email"],
            "name": user["name"],
            "adminRole": admin_role,
            "is2faEnabled": bool(user.get("is_2fa_enabled")),
            "permissions": sorted(f"{r}:{a}" for r, a in perms),
        },
    }


def verify_admin_2fa_challenge(
    *,
    challenge_token: str,
    code: str,
    ip_address: str = "unknown",
    user_agent: str = "",
) -> Dict[str, Any]:
    ensure_admin_schema()
    payload = decode_token(challenge_token, expected_type="admin_2fa_challenge")
    uid = str(payload.get("sub") or "").strip()

    with mysql_pool.connection() as conn:
        user = query_one(
            conn,
            """
            SELECT uid, email, name, role, admin_role, account_status, totp_secret, is_2fa_enabled
            FROM users
            WHERE uid = %s AND role = 'admin'
            LIMIT 1;
            """,
            (uid,),
        )
        if not user or (user.get("account_status") or "active") != "active":
            raise HTTPException(status_code=403, detail="Admin account unavailable.")
        if not verify_totp_code(str(user.get("totp_secret") or ""), code):
            raise HTTPException(status_code=401, detail="Invalid or expired 6-digit authenticator code.")

        admin_role = str(user.get("admin_role") or "super_admin")
        execute_stmt(conn, "UPDATE users SET last_login_at = NOW() WHERE uid = %s;", (uid,))
        perms = _load_permissions_for_role(conn, admin_role)
        write_admin_audit_log(
            conn,
            admin=None,
            actor_user_id=uid,
            actor_role=admin_role,
            action="ADMIN_LOGIN_2FA",
            target_type="user",
            target_id=uid,
            after_state={"method": "password+totp"},
            ip_address=ip_address,
            user_agent=user_agent,
        )

    token = create_admin_access_token({**user, "admin_role": admin_role})
    return {
        "success": True,
        "accessToken": token,
        "tokenType": "Bearer",
        "expiresInSeconds": ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        "admin": {
            "uid": user["uid"],
            "email": user["email"],
            "name": user["name"],
            "adminRole": admin_role,
            "is2faEnabled": True,
            "permissions": sorted(f"{r}:{a}" for r, a in perms),
        },
    }


def setup_2fa_for_admin(admin: AdminPrincipal) -> Dict[str, Any]:
    secret = generate_totp_secret()
    with mysql_pool.connection() as conn:
        execute_stmt(
            conn,
            "UPDATE users SET totp_secret = %s WHERE uid = %s;",
            (secret, admin.uid),
        )
    return {
        "success": True,
        "secret": secret,
        "otpauthUri": build_totp_uri(admin.email, secret),
    }


def enable_2fa_for_admin(admin: AdminPrincipal, code: str) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        row = query_one(conn, "SELECT totp_secret FROM users WHERE uid = %s LIMIT 1;", (admin.uid,))
        secret = str((row or {}).get("totp_secret") or "")
        if not secret or not verify_totp_code(secret, code):
            raise HTTPException(status_code=400, detail="Verification code did not match. Please try again.")
        execute_stmt(conn, "UPDATE users SET is_2fa_enabled = 1 WHERE uid = %s;", (admin.uid,))
        write_admin_audit_log(
            conn,
            admin=admin,
            action="ADMIN_2FA_ENABLED",
            target_type="user",
            target_id=admin.uid,
            after_state={"is_2fa_enabled": True},
        )
    return {"success": True, "is2faEnabled": True}


def disable_2fa_for_admin(admin: AdminPrincipal, code: str) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        row = query_one(conn, "SELECT totp_secret, is_2fa_enabled FROM users WHERE uid = %s LIMIT 1;", (admin.uid,))
        secret = str((row or {}).get("totp_secret") or "")
        if bool((row or {}).get("is_2fa_enabled")) and not verify_totp_code(secret, code):
            raise HTTPException(status_code=400, detail="Enter a valid current 2FA code to disable 2FA.")
        execute_stmt(conn, "UPDATE users SET is_2fa_enabled = 0, totp_secret = NULL WHERE uid = %s;", (admin.uid,))
        write_admin_audit_log(
            conn,
            admin=admin,
            action="ADMIN_2FA_DISABLED",
            target_type="user",
            target_id=admin.uid,
            after_state={"is_2fa_enabled": False},
        )
    return {"success": True, "is2faEnabled": False}
