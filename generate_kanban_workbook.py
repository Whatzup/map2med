"""Generate the Map2Medic Codebase Audit & Kanban Board Excel workbook.

Produces ``Map2Medic_Kanban_Tasks.xlsx`` with three sheets:
  1. Kanban Summary        (dynamic COUNTIF/COUNTIFS KPIs by status, epic, priority)
  2. Kanban Tasks & Subtasks (exact 12-column audit backlog)
  3. Kanban Board View     (4-column visual Kanban board by status)
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Dict, List, Tuple

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

COLUMNS: List[str] = [
    "Task ID",
    "Epic / Module",
    "Item Type",
    "Task / Subtask Title",
    "Technical Description & Acceptance Criteria",
    "Status",
    "Scope",
    "Priority",
    "File / Code References",
    "Assignee",
    "Est. Hours",
    "Notes / Blockers",
]

# Strictly evidence-based audit items derived from inspecting frontend/ and backend/
KANBAN_ITEMS: List[Tuple[str, str, str, str, str, str, str, str, str, str, float, str]] = [
    # -------------------------------------------------------------------------
    # EPIC 1: Architecture, Environment & Python Backend Core
    # -------------------------------------------------------------------------
    (
        "TASK-01",
        "Architecture, Environment & Python Backend Core",
        "Task",
        "Strict Frontend/Backend Separation & Unified Dev Runner",
        "Maintain clean separation between React/Vite (frontend/) and Python FastAPI (backend/) with no root src/ or Node Express server. AC: Root contains only frontend/ and backend/ codebases, Vite proxies /api/* to FastAPI :8001, and legacy unused components are removed.",
        "In Progress",
        "Full-Stack",
        "High",
        "package.json; backend/dev_runner.py; backend/main.py; frontend/vite.config.ts; frontend/src/components/*.tsx",
        "Platform Team",
        6.0,
        "Root separation is clean, but 13 unused duplicate TSX files remain in frontend/src/components/.",
    ),
    (
        "TASK-01.1",
        "Architecture, Environment & Python Backend Core",
        "Subtask",
        "Verify root directory isolation (frontend/ and backend/ only)",
        "Confirmed project root has no duplicate src/, public/, or server.ts; all React UI resides in frontend/src/ and all Python API/DB code resides in backend/src/. AC: Zero Node/Express API handlers exist.",
        "Done",
        "Full-Stack",
        "High",
        "package.json; backend/main.py; frontend/package.json",
        "Platform Team",
        1.0,
        "Verified clean directory layout.",
    ),
    (
        "TASK-01.2",
        "Architecture, Environment & Python Backend Core",
        "Subtask",
        "Unified FastAPI (:8001) + Vite (:3000) process runner",
        "backend/dev_runner.py launches uvicorn (backend.main:app) on 127.0.0.1:8001 and Vite dev server on 0.0.0.0:3000; frontend/vite.config.ts proxies /api requests to :8001. AC: Single npm run dev starts full stack cleanly.",
        "Done",
        "QA / DevOps",
        "High",
        "package.json; backend/dev_runner.py; frontend/vite.config.ts",
        "Platform Team",
        1.0,
        "Verified active on port 3000.",
    ),
    (
        "TASK-01.3",
        "Architecture, Environment & Python Backend Core",
        "Subtask",
        "Remove 13 unused legacy duplicate components in frontend/src/components/",
        "Eliminate orphaned root-level TSX files duplicating frontend/src/components/flow/*.tsx (Screen1Home, Screen2Cart, Screen3Assignment, Screen4Tracking, Screen5ServiceStarted, BottomNavBar, HeaderBar, Modals, PanoramicFlowView, PhoneFrame, RadarScanner, LiveLocationMap, MedicalIllustrations). AC: Only active flow/ views exist; tsc --noEmit passes.",
        "Blocked / Needs Fix",
        "Frontend",
        "Medium",
        "frontend/src/components/Screen1Home.tsx; frontend/src/components/Screen4Tracking.tsx; frontend/src/components/Modals.tsx; frontend/src/components/PanoramicFlowView.tsx",
        "Frontend Lead",
        4.0,
        "Legacy files create maintenance drift vs frontend/src/components/flow/*.",
    ),
    (
        "TASK-02",
        "Architecture, Environment & Python Backend Core",
        "Task",
        "Explicit DB-Down Error States (HTTP 503) & Health Diagnostics",
        "Ensure all backend DB failures surface explicit HTTP 503 Service Unavailable responses and the frontend renders an explicit DB-down retry banner rather than silently serving empty arrays or mock data. AC: Zero silent exception swallowing and zero mock catalog fallbacks.",
        "Blocked / Needs Fix",
        "Full-Stack",
        "Critical",
        "backend/main.py; backend/src/routes/workspace.py; backend/src/services/catalog_service.py; frontend/src/context/CareXContext.tsx",
        "Backend Lead",
        10.0,
        "Currently swallows MySQL errors and hardcodes isDbAvailable: True.",
    ),
    (
        "TASK-02.1",
        "Architecture, Environment & Python Backend Core",
        "Subtask",
        "Add global FastAPI HTTP 503 handler for MySQL/SQLAlchemy errors",
        "Register @app.exception_handler for pymysql.MySQLError and sqlalchemy.exc.OperationalError in backend/main.py returning 503 JSON with retry metadata. AC: Simulated DB disconnect yields HTTP 503 across all /api/* routes.",
        "To Do",
        "Backend",
        "Critical",
        "backend/main.py; backend/src/database.py",
        "Backend Lead",
        2.5,
        "No global DB exception handler exists today.",
    ),
    (
        "TASK-02.2",
        "Architecture, Environment & Python Backend Core",
        "Subtask",
        "Fix hardcoded GET /api/db-status and stub POST /api/admin/clean-db",
        "workspace.py lines 25-36 return hardcoded {'isDbAvailable': True} without querying MySQL, and /api/admin/clean-db is a no-op returning {'success': True}. AC: /api/db-status runs SELECT 1 (503 on failure) and /api/admin/clean-db either executes guarded reset or is disabled in prod.",
        "Blocked / Needs Fix",
        "Backend",
        "High",
        "backend/src/routes/workspace.py (lines 25-36); frontend/src/context/CareXContext.tsx (lines 1700-1710)",
        "Backend Lead",
        2.5,
        "Admin Clear DB button reports success without modifying MySQL.",
    ),
    (
        "TASK-02.3",
        "Architecture, Environment & Python Backend Core",
        "Subtask",
        "Remove silent except Exception fallbacks in catalog_service.py",
        "get_all_categories, get_all_care_durations, get_all_services, get_all_providers, insert_service, update_service_rate, and delete_service catch exceptions and return [] or echo payloads. AC: Raise HTTP 503 on MySQL connectivity failure.",
        "Blocked / Needs Fix",
        "Backend",
        "Critical",
        "backend/src/services/catalog_service.py",
        "Backend Lead",
        2.5,
        "Silent catch hides broken queries and DB outages.",
    ),
    (
        "TASK-02.4",
        "Architecture, Environment & Python Backend Core",
        "Subtask",
        "Remove frontend mock catalog/provider fallbacks in CareXContext.tsx",
        "CareXContext initializes with ALL_SERVICES_CATALOG, INITIAL_PROVIDERS, INITIAL_BOOKINGS, INITIAL_PATIENT, caches bookings in localStorage, and falls back to mock arrays on non-OK API responses. AC: Show explicit DB-unavailable error state on 503 instead of mock data.",
        "Blocked / Needs Fix",
        "Frontend",
        "Critical",
        "frontend/src/context/CareXContext.tsx; frontend/src/data/mockData.ts; frontend/src/data/flowMockData.ts",
        "Frontend Lead",
        2.5,
        "Violates zero-mock-fallback architecture rule.",
    ),

    # -------------------------------------------------------------------------
    # EPIC 2: Database Layer, 3NF Schema & Live MySQL Migration
    # -------------------------------------------------------------------------
    (
        "TASK-03",
        "Database Layer, 3NF Schema & Live MySQL Migration",
        "Task",
        "Hostinger MySQL Connection Pool & Async Dispatch Sweeper",
        "Maintain thread-safe PyMySQL pooling, SQLAlchemy config, and periodic dispatch timeout cleanup in Python. AC: Pool handles concurrent requests and sweeps expired 20s dispatch offers.",
        "Done",
        "Database",
        "High",
        "backend/src/database.py; backend/src/config.py; backend/main.py",
        "Backend Lead",
        4.0,
        "Verified working under live E2E load test.",
    ),
    (
        "TASK-03.1",
        "Database Layer, 3NF Schema & Live MySQL Migration",
        "Subtask",
        "PyMySQL connection pool & transactional context manager",
        "Implemented MySQLPool with thread-safe queue, health ping, transaction() commit/rollback wrapper, and query helpers in backend/src/database.py. AC: Atomic FOR UPDATE locks commit cleanly.",
        "Done",
        "Database",
        "High",
        "backend/src/database.py",
        "Backend Lead",
        2.0,
        "Operational against Hostinger MySQL.",
    ),
    (
        "TASK-03.2",
        "Database Layer, 3NF Schema & Live MySQL Migration",
        "Subtask",
        "Background 2-second dispatch expiration sweeper in FastAPI lifespan",
        "backend/main.py runs a 2s asyncio worker calling dispatch_service.process_expired_dispatches with a 1.5s cooldown guard. AC: Expired 20s offers auto-advance even without client polling.",
        "Done",
        "Backend",
        "High",
        "backend/main.py; backend/src/services/dispatch_service.py",
        "Backend Lead",
        2.0,
        "Cooldown prevents redundant sweeps against remote MySQL.",
    ),
    (
        "TASK-04",
        "Database Layer, 3NF Schema & Live MySQL Migration",
        "Task",
        "Eliminate In-Memory Fallback Stores & Reconcile 3NF Schema Drift",
        "Replace all Python process-memory dictionaries (_FALLBACK_* / _CART_STORE / _APP_CONFIG) with real MySQL tables and bring backend/schema.sql + models.py into 1:1 alignment with runtime queries. AC: Zero volatile in-memory persistence across restarts.",
        "Blocked / Needs Fix",
        "Database",
        "Critical",
        "backend/schema.sql; backend/src/models.py; backend/src/services/catalog_service.py; backend/src/services/auth_service.py",
        "Database Engineer",
        14.0,
        "9 in-memory stores in catalog_service.py + 1 in auth_service.py lose data on restart.",
    ),
    (
        "TASK-04.1",
        "Database Layer, 3NF Schema & Live MySQL Migration",
        "Subtask",
        "Reconcile backend/schema.sql & models.py with live MySQL 3NF tables",
        "schema.sql defines categories/services/specialists/booking_code while runtime services query service_categories, service_pricing, service_includes, care_duration_plans, providers, provider_skills, clinical_skills, service_required_skills, provider_live_locations, visit_dispatch_attempts, booking_requests, and auth_otps. AC: Single authoritative schema.sql & ORM models.",
        "Blocked / Needs Fix",
        "Database",
        "High",
        "backend/schema.sql; backend/src/models.py",
        "Database Engineer",
        4.0,
        "Schema files cannot currently bootstrap a fresh DB matching runtime SQL.",
    ),
    (
        "TASK-04.2",
        "Database Layer, 3NF Schema & Live MySQL Migration",
        "Subtask",
        "Remove _FALLBACK_ADDRESSES & silent catches in auth_service.py",
        "auth_service.py lines 409-501 maintain _FALLBACK_ADDRESSES dict and swallow DB exceptions in get_user_addresses, add_user_address, set_default_user_address, and delete_user_address. AC: Persist strictly in user_addresses table and raise 503 on error.",
        "Blocked / Needs Fix",
        "Backend",
        "High",
        "backend/src/services/auth_service.py (lines 409-501)",
        "Backend Lead",
        2.5,
        "Addresses vanish on server restart if MySQL query fails.",
    ),
    (
        "TASK-04.3",
        "Database Layer, 3NF Schema & Live MySQL Migration",
        "Subtask",
        "Migrate 9 in-memory stores in catalog_service.py to MySQL tables",
        "Replace _CART_STORE, _APP_CONFIG, _REVIEWS_FALLBACK, _RX_FALLBACK, _VITALS_FALLBACK, _SCHEDULES_FALLBACK, _PAYOUTS_FALLBACK, _MESSAGES_FALLBACK, and _NOTIFICATIONS_FALLBACK (lines 14-22, 312-440) with SQL queries against cart_items, app_config, reviews, prescriptions, vitals_history, provider_schedules, payouts, messages, and notifications. AC: All workspace endpoints survive uvicorn restarts.",
        "Blocked / Needs Fix",
        "Database",
        "Critical",
        "backend/src/services/catalog_service.py (lines 14-22, 312-440); backend/src/routes/workspace.py",
        "Backend Lead",
        5.5,
        "Major persistence gap in workspace routes.",
    ),
    (
        "TASK-04.4",
        "Database Layer, 3NF Schema & Live MySQL Migration",
        "Subtask",
        "Replace hardcoded prov-priya / prov-amit ratings with reviews SQL query",
        "catalog_service.py (lines 224-225) and dispatch_service.py (line 211) hardcode 4.9/142 and 4.8/120 for prov-priya and prov-amit. AC: Compute AVG(rating) and COUNT(*) dynamically from reviews table.",
        "In Progress",
        "Database",
        "Low",
        "backend/src/services/catalog_service.py (lines 224-225); backend/src/services/dispatch_service.py (line 211)",
        "Database Engineer",
        2.0,
        "Hardcoded overrides mask real patient ratings.",
    ),

    # -------------------------------------------------------------------------
    # EPIC 3: Authentication, Security, JWT & Role-Based Access Control
    # -------------------------------------------------------------------------
    (
        "TASK-05",
        "Authentication, Security, JWT & Role-Based Access Control",
        "Task",
        "User Signup, Password Login & OTP Verification Hardening",
        "Deliver end-to-end authentication across AuthScreen, AuthModal, SignUpFormScreen, and Python auth routes while eliminating OTP bypasses and hardcoded Firebase placeholders. AC: Real OTP verification, password login, and signup persisted to MySQL.",
        "Blocked / Needs Fix",
        "Security",
        "Critical",
        "backend/src/routes/auth.py; backend/src/services/auth_service.py; frontend/src/components/onboarding/; frontend/src/lib/firebase.ts",
        "Security / Full-Stack",
        9.0,
        "verify_otp contains an active demo bypass accepting any 4-digit code.",
    ),
    (
        "TASK-05.1",
        "Authentication, Security, JWT & Role-Based Access Control",
        "Subtask",
        "Auth REST endpoints & onboarding UI wiring",
        "Implemented /api/auth/signup, /api/auth/login/password, /api/auth/otp/request, /api/auth/otp/verify, /api/users/sync, and /api/patient/profile wired to AuthScreen.tsx and AuthModal.tsx. AC: Users can register and switch Patient/Provider/Admin portals.",
        "Done",
        "Full-Stack",
        "High",
        "backend/src/routes/auth.py; frontend/src/components/onboarding/AuthScreen.tsx; frontend/src/components/modals/AuthModal.tsx",
        "Full-Stack Engineer",
        2.0,
        "Core routes functional.",
    ),
    (
        "TASK-05.2",
        "Authentication, Security, JWT & Role-Based Access Control",
        "Subtask",
        "Remove OTP verification bypass (is_demo_valid) in auth_service.py",
        "auth_service.py line 194 sets is_demo_valid = code in {'8421','1234'} or 4-digit numeric, allowing authentication without a valid auth_otps record; request_otp also returns otpCode in JSON. AC: Require strict auth_otps match, enforce attempts lockout, and restrict demo codes to ENVIRONMENT != production.",
        "Blocked / Needs Fix",
        "Security",
        "Critical",
        "backend/src/services/auth_service.py (lines 153-203)",
        "Backend Lead",
        2.5,
        "Critical authentication bypass in production config.",
    ),
    (
        "TASK-05.3",
        "Authentication, Security, JWT & Role-Based Access Control",
        "Subtask",
        "Wire SignUpFormScreen.tsx to POST /api/auth/signup & remove prov-nurse-new",
        "SignUpFormScreen.tsx captures password and nursing license but ignores them, calling updatePatientProfile or updateProviderProfile('prov-nurse-new') instead of /api/auth/signup. AC: Submit full payload to /api/auth/signup and handle validation errors.",
        "In Progress",
        "Frontend",
        "High",
        "frontend/src/components/onboarding/SignUpFormScreen.tsx (lines 42-77)",
        "Frontend Lead",
        2.5,
        "Passwords and license numbers entered on SignUpFormScreen are discarded.",
    ),
    (
        "TASK-05.4",
        "Authentication, Security, JWT & Role-Based Access Control",
        "Subtask",
        "Remove 'mock-api-key' fallback in firebase.ts & configure env guard",
        "frontend/src/lib/firebase.ts falls back to 'mock-api-key' and hardcoded project defaults when VITE_FIREBASE_* env vars are absent. AC: Fail gracefully or guard Google OAuth button when Firebase config is unconfigured.",
        "In Progress",
        "Frontend",
        "Medium",
        "frontend/src/lib/firebase.ts (lines 4-15)",
        "Frontend Lead",
        2.0,
        "Throws invalid-api-key if Google Sign-In is clicked without env vars.",
    ),
    (
        "TASK-06",
        "Authentication, Security, JWT & Role-Based Access Control",
        "Task",
        "JWT Token Issuance, FastAPI Route Guards & Tenant Isolation",
        "Implement stateless HS256 JWT authentication using python-jose and enforce per-role/per-user authorization on all sensitive endpoints. AC: Unauthenticated or cross-tenant requests return 401/403.",
        "To Do",
        "Security",
        "Critical",
        "backend/requirements.txt; backend/src/config.py; backend/src/routes/*.py; frontend/src/context/CareXContext.tsx",
        "Security Engineer",
        10.0,
        "python-jose is listed in requirements.txt but not imported anywhere in backend/src/.",
    ),
    (
        "TASK-06.1",
        "Authentication, Security, JWT & Role-Based Access Control",
        "Subtask",
        "Issue HS256 JWT access tokens on login/signup/OTP verify",
        "Use python-jose and config.SECRET_KEY / ACCESS_TOKEN_EXPIRE_MINUTES to sign tokens containing sub (uid) and role on auth responses; store & attach Authorization: Bearer in CareXContext. AC: Valid JWT issued on every auth flow.",
        "To Do",
        "Security",
        "Critical",
        "backend/src/config.py; backend/src/services/auth_service.py; frontend/src/context/CareXContext.tsx",
        "Backend Lead",
        3.5,
        "Currently relies on client localStorage without signed session tokens.",
    ),
    (
        "TASK-06.2",
        "Authentication, Security, JWT & Role-Based Access Control",
        "Subtask",
        "Add FastAPI Depends(require_role(...)) & scope GET /api/bookings by user",
        "Currently GET /api/bookings returns all platform bookings to any caller, and admin/provider mutation routes lack auth dependencies. AC: Filter patient bookings by authenticated patient_id, provider bookings by provider_id, and restrict admin routes to role='admin'.",
        "To Do",
        "Security",
        "Critical",
        "backend/src/routes/bookings.py; backend/src/routes/catalog.py; backend/src/routes/dispatch.py; backend/src/routes/workspace.py",
        "Security Engineer",
        6.5,
        "Prevents PHI/PII leakage across patients.",
    ),

    # -------------------------------------------------------------------------
    # EPIC 4: Patient Catalog, Cart & Mobile-First 5-Screen Flow
    # -------------------------------------------------------------------------
    (
        "TASK-07",
        "Patient Catalog, Cart & Mobile-First 5-Screen Flow",
        "Task",
        "5-Screen Mobile Patient Booking Flow & Navigation Shell",
        "Implement the Urban-Company-style compact mobile-first flow (max-w-[430px]) covering discovery, service details, cart/assignment selection, payment, live tracking, and bedside care. AC: All 5 screens and BottomNavBar operate end-to-end against MySQL catalog.",
        "Done",
        "Frontend",
        "High",
        "frontend/src/App.tsx; frontend/src/components/flow/Screen1Home.tsx; frontend/src/components/flow/ServiceDetailsScreen.tsx; frontend/src/components/flow/Screen2Cart.tsx; frontend/src/components/flow/BottomNavBar.tsx",
        "Frontend Lead",
        8.0,
        "Verified working with MySQL categories, pricing, inclusions, and care plans.",
    ),
    (
        "TASK-07.1",
        "Patient Catalog, Cart & Mobile-First 5-Screen Flow",
        "Subtask",
        "Screen 1 Home discovery, MySQL category chips & GPS/IP address selector",
        "Screen1Home.tsx renders dynamic service_categories chips, search, popular procedures, and saved/IP address header. AC: Clicking services opens ServiceDetailsScreen or adds to cart.",
        "Done",
        "Frontend",
        "High",
        "frontend/src/components/flow/Screen1Home.tsx; backend/src/routes/catalog.py",
        "Frontend Lead",
        2.5,
        "Wired to /api/services and /api/categories.",
    ),
    (
        "TASK-07.2",
        "Patient Catalog, Cart & Mobile-First 5-Screen Flow",
        "Subtask",
        "ServiceDetailsScreen inclusions, guidelines & care duration plans",
        "Displays service_includes checklist, clinical prep notes, and care_duration_plans fetched from /api/v1/care-durations. AC: Duration multiplier updates cart pricing accurately.",
        "Done",
        "Frontend",
        "Medium",
        "frontend/src/components/flow/ServiceDetailsScreen.tsx; backend/src/routes/catalog.py",
        "Frontend Lead",
        2.5,
        "Verified dynamic durations and prices.",
    ),
    (
        "TASK-07.3",
        "Patient Catalog, Cart & Mobile-First 5-Screen Flow",
        "Subtask",
        "Screen 2 Cart assignment mode selector (AUTO vs MANUAL) & Guard Modal",
        "Screen2Cart.tsx offers Auto-Assign Best Specialist vs Choose My Own Care Specialist, persists assignmentMode on POST /api/bookings, and blocks duplicate bookings via ActiveBookingGuardModal. AC: Both modes submit cleanly.",
        "Done",
        "Frontend",
        "High",
        "frontend/src/components/flow/Screen2Cart.tsx; frontend/src/context/CareXContext.tsx",
        "Frontend Lead",
        3.0,
        "Verified 409 active-booking guard behavior.",
    ),
    (
        "TASK-08",
        "Patient Catalog, Cart & Mobile-First 5-Screen Flow",
        "Task",
        "Navigation Polish, API Client Alignment & Address Geolocation",
        "Clean up admin bottom nav duplication, align frontend/src/api/client.ts with actual FastAPI routes, and persist patient lat/lng coordinates for accurate distance matching. AC: Zero dead client helpers or hardcoded Gurugram fallback coords.",
        "In Progress",
        "Full-Stack",
        "Medium",
        "frontend/src/components/Header.tsx; frontend/src/api/client.ts; frontend/src/context/CareXContext.tsx",
        "Frontend Lead",
        7.5,
        "Non-blocking UI/API cleanup items identified.",
    ),
    (
        "TASK-08.1",
        "Patient Catalog, Cart & Mobile-First 5-Screen Flow",
        "Subtask",
        "Fix duplicate Admin mobile nav tabs in Header.tsx",
        "Header.tsx lines 493-501 render two bottom buttons ('Admin Review' and 'My Profile') that both set activeTab to 'admin-portal'. AC: Consolidate or map second tab to a distinct view.",
        "In Progress",
        "Frontend",
        "Low",
        "frontend/src/components/Header.tsx (lines 493-501)",
        "Frontend Lead",
        1.0,
        "Minor navigation UX redundancy.",
    ),
    (
        "TASK-08.2",
        "Patient Catalog, Cart & Mobile-First 5-Screen Flow",
        "Subtask",
        "Reconcile unused frontend/src/api/client.ts endpoints",
        "client.ts references GET /api/v1/services/{id} (not implemented in catalog.py) and retains 'resilient fallback context' comments while CareXContext calls raw fetch(). AC: Implement missing endpoints or route all CareXContext calls through a unified API client.",
        "In Progress",
        "Frontend",
        "Medium",
        "frontend/src/api/client.ts; backend/src/routes/catalog.py; frontend/src/context/CareXContext.tsx",
        "Frontend Lead",
        3.0,
        "Avoids two diverging API layers.",
    ),
    (
        "TASK-08.3",
        "Patient Catalog, Cart & Mobile-First 5-Screen Flow",
        "Subtask",
        "Persist patient geocoded lat/lng on bookings & user_addresses",
        "CareXContext.tsx (lines 2132-2133) and dispatch_service.py (lines 484-485) fall back to hardcoded 28.4850, 77.0900 instead of persisting selected address lat/lng on bookings. AC: Store patient_lat/patient_lng on booking creation and use in Haversine dispatch.",
        "To Do",
        "Full-Stack",
        "High",
        "frontend/src/context/CareXContext.tsx (lines 2132-2133); backend/src/services/dispatch_service.py (lines 484-485)",
        "Full-Stack Engineer",
        3.5,
        "Distance sorting currently measures from fixed center coords unless passed in query.",
    ),

    # -------------------------------------------------------------------------
    # EPIC 5: Provider Discovery, Active Exclusivity & 20-Second Dispatch Routing
    # -------------------------------------------------------------------------
    (
        "TASK-09",
        "Provider Discovery, Active Exclusivity & 20-Second Dispatch Routing",
        "Task",
        "Skill-Matched Discovery & Active-Booking Exclusivity Query",
        "Filter eligible providers in MySQL by online/verified status, zero active incomplete bookings, zero unexpired dispatch offers, 100% required clinical skill match, and Haversine proximity. AC: Busy or uncertified providers never appear in self-selection or auto-dispatch.",
        "Done",
        "Backend",
        "Critical",
        "backend/src/services/dispatch_service.py; backend/src/routes/dispatch.py; backend/src/algorithms.py",
        "Backend Lead",
        6.0,
        "Verified via live E2E test and batched skill-map optimization.",
    ),
    (
        "TASK-09.1",
        "Provider Discovery, Active Exclusivity & 20-Second Dispatch Routing",
        "Subtask",
        "Enforce PROVIDER_EXCLUSIVITY_SQL at MySQL query level",
        "dispatch_service.py excludes providers with status IN ('requested','accepted','enroute','in_progress',...) or unexpired pending visit_dispatch_attempts / booking_requests via NOT EXISTS subqueries. AC: Busy providers excluded cleanly.",
        "Done",
        "Database",
        "Critical",
        "backend/src/services/dispatch_service.py",
        "Backend Lead",
        2.5,
        "Verified under concurrent dispatch E2E test.",
    ),
    (
        "TASK-09.2",
        "Provider Discovery, Active Exclusivity & 20-Second Dispatch Routing",
        "Subtask",
        "100% service_required_skills matching & batched skill lookup",
        "get_eligible_providers_from_db checks 100% intersection of service_required_skills against provider_skills via single-query get_provider_skills_map and ranks by Haversine distance + rating. AC: Zero N+1 DB queries.",
        "Done",
        "Backend",
        "High",
        "backend/src/services/dispatch_service.py; backend/src/algorithms.py",
        "Backend Lead",
        3.5,
        "Optimized from O(N) round-trips to 1 batched query.",
    ),
    (
        "TASK-10",
        "Provider Discovery, Active Exclusivity & 20-Second Dispatch Routing",
        "Task",
        "20-Second Acceptance Window & Differentiated Auto-Rerouting",
        "Manage 20-second provider offer expirations, permanent exclusion for explicit DECLINE, second-pass retry for missed timeouts, transactional locks, and real-time push updates. AC: Offers lock atomically and reroute accurately across passes.",
        "In Progress",
        "Full-Stack",
        "Critical",
        "backend/src/services/dispatch_service.py; backend/src/routes/dispatch.py; frontend/src/components/flow/Screen3Assignment.tsx; frontend/src/context/CareXContext.tsx",
        "Full-Stack Engineer",
        10.0,
        "Core MySQL routing is Done; legacy fallback lock & WebSocket upgrade remain.",
    ),
    (
        "TASK-10.1",
        "Provider Discovery, Active Exclusivity & 20-Second Dispatch Routing",
        "Subtask",
        "Pass 1 fresh routing, Pass 2 timeout-only retry & DECLINE blacklist",
        "visit_dispatch_attempts logs attempt_number, pass_number, and outcome ('pending'|'accepted'|'declined'|'timed_out'); declined providers are permanently blacklisted while timed-out providers retry in Pass 2. AC: Verified in live E2E run.",
        "Done",
        "Backend",
        "Critical",
        "backend/src/services/dispatch_service.py",
        "Backend Lead",
        3.0,
        "Verified via live API E2E suite.",
    ),
    (
        "TASK-10.2",
        "Provider Discovery, Active Exclusivity & 20-Second Dispatch Routing",
        "Subtask",
        "Transactional SELECT FOR UPDATE acceptance & Screen3Assignment UI",
        "respond_to_visit_offer_in_db locks booking + attempt rows with FOR UPDATE, updates status='accepted', and Screen3Assignment.tsx renders live 20s countdown, Switch to Auto, and Retry Dispatch. AC: Concurrent double-accept returns 409.",
        "Done",
        "Full-Stack",
        "Critical",
        "backend/src/services/dispatch_service.py; backend/src/routes/dispatch.py; frontend/src/components/flow/Screen3Assignment.tsx",
        "Full-Stack Engineer",
        3.0,
        "Concurrent lock verified.",
    ),
    (
        "TASK-10.3",
        "Provider Discovery, Active Exclusivity & 20-Second Dispatch Routing",
        "Subtask",
        "Tighten respond_to_visit_offer_in_db fallback when attempt_row is None",
        "In dispatch_service.py, if no pending visit_dispatch_attempts row exists for a direct /bookings/{id}/accept call, ACCEPT still proceeds via legacy path instead of requiring a valid pending offer. AC: Enforce valid pending offer or explicit admin override; update stale 15-second comment in ProviderPortalView.tsx.",
        "In Progress",
        "Backend",
        "Medium",
        "backend/src/services/dispatch_service.py; frontend/src/components/views/ProviderPortalView.tsx",
        "Backend Lead",
        1.5,
        "Tightens state-machine integrity.",
    ),
    (
        "TASK-10.4",
        "Provider Discovery, Active Exclusivity & 20-Second Dispatch Routing",
        "Subtask",
        "Replace 2s HTTP polling & BroadcastChannel with WebSockets/SSE",
        "CareXContext.tsx lines 813-848 poll /api/bookings every 2 seconds and Screen3Assignment polls request-status. AC: Add FastAPI WebSocket /ws/dispatch/{role}/{id} channel for sub-second offers and tracking.",
        "To Do",
        "Full-Stack",
        "Medium",
        "frontend/src/context/CareXContext.tsx (lines 755-861); backend/main.py",
        "Full-Stack Engineer",
        4.5,
        "Reduces remote MySQL polling load and UI latency.",
    ),

    # -------------------------------------------------------------------------
    # EPIC 6: Booking Lifecycle, OTP Start, Vitals, Cancellation & Dual Completion
    # -------------------------------------------------------------------------
    (
        "TASK-11",
        "Booking Lifecycle, OTP Start, Vitals, Cancellation & Dual Completion",
        "Task",
        "Visit Progression (Accepted -> Enroute -> Arrived -> OTP In Progress)",
        "Enforce progressive state transitions from provider acceptance through travel, arrival, 4-digit OTP verification, and per-item procedure completion. AC: All transitions persist in MySQL and update provider_live_locations.",
        "Done",
        "Full-Stack",
        "High",
        "backend/src/routes/bookings.py; backend/src/services/booking_service.py; frontend/src/components/flow/Screen4Tracking.tsx; frontend/src/components/views/ProviderPortalView.tsx",
        "Full-Stack Engineer",
        5.0,
        "Verified end-to-end.",
    ),
    (
        "TASK-11.1",
        "Booking Lifecycle, OTP Start, Vitals, Cancellation & Dual Completion",
        "Subtask",
        "Enroute, Arrived & provider_live_locations duty_status updates",
        "POST /api/bookings/{id}/enroute and /arrived update bookings status/ETA and sync provider_live_locations.duty_status ('dispatched' -> 'in_service'). AC: Screen4Tracking reflects live stage.",
        "Done",
        "Full-Stack",
        "High",
        "backend/src/services/booking_service.py (lines 376-425); frontend/src/components/flow/Screen4Tracking.tsx",
        "Full-Stack Engineer",
        2.5,
        "Verified in E2E run.",
    ),
    (
        "TASK-11.2",
        "Booking Lifecycle, OTP Start, Vitals, Cancellation & Dual Completion",
        "Subtask",
        "4-digit OTP verification & item-level progress checklist",
        "POST /api/bookings/{id}/start-service validates start_service_otp, rejects cancelled visits (403), sets in_progress, and PATCH /api/bookings/{id}/items/{item_id} tracks procedure completion. AC: Invalid OTP rejected.",
        "Done",
        "Full-Stack",
        "High",
        "backend/src/services/booking_service.py (lines 402-437); frontend/src/components/views/ProviderPortalView.tsx (lines 600-663)",
        "Full-Stack Engineer",
        2.5,
        "Verified in E2E run.",
    ),
    (
        "TASK-12",
        "Booking Lifecycle, OTP Start, Vitals, Cancellation & Dual Completion",
        "Task",
        "Transactional Patient Cancellation & UI Reset",
        "Cancel cancellable visits atomically inside MySQL, guard against race conditions after OTP start (HTTP 409), free the assigned provider, and immediately reset patient UI to Screen 1. AC: Cancelled visits never resurrect on reload.",
        "Done",
        "Full-Stack",
        "Critical",
        "backend/src/services/booking_service.py; backend/src/routes/bookings.py; frontend/src/context/CareXContext.tsx",
        "Full-Stack Engineer",
        5.0,
        "Verified via live E2E test including post-OTP 409 race guard.",
    ),
    (
        "TASK-12.1",
        "Booking Lifecycle, OTP Start, Vitals, Cancellation & Dual Completion",
        "Subtask",
        "Transactional cancel_booking_in_db with post-OTP 409 conflict guard",
        "cancel_booking_in_db validates ownership, blocks cancel once status is in_progress/completed (409), sets status='cancelled', cancelled_by='patient', cancelled_at=NOW(), frees provider is_available=1, and expires pending dispatches. AC: Returns JSON status='cancelled'.",
        "Done",
        "Backend",
        "Critical",
        "backend/src/services/booking_service.py (lines 197-270); backend/src/routes/bookings.py (lines 134-165)",
        "Backend Lead",
        2.5,
        "Verified.",
    ),
    (
        "TASK-12.2",
        "Booking Lifecycle, OTP Start, Vitals, Cancellation & Dual Completion",
        "Subtask",
        "Patient UI cache invalidation, activeOnly filter & Screen 1 redirect",
        "CareXContext.cancelBooking clears activeBooking/localStorage, resets flowCurrentScreen to 1, guards against in-flight double clicks, and activeOnly=true excludes completed/cancelled visits on reload. AC: Immediate reset to new booking view.",
        "Done",
        "Frontend",
        "Critical",
        "frontend/src/context/CareXContext.tsx (lines 1158-1163, 1470-1563); frontend/src/components/flow/Screen3Assignment.tsx; frontend/src/components/flow/Screen4Tracking.tsx",
        "Frontend Lead",
        2.5,
        "Verified.",
    ),
    (
        "TASK-13",
        "Booking Lifecycle, OTP Start, Vitals, Cancellation & Dual Completion",
        "Task",
        "Fix Dual-Party Completion Conflict & Persist Clinical Vitals",
        "Resolve the backend/frontend mismatch where single-party confirmation prematurely closes the visit, and persist recorded vitals to vitals_history table rather than bookings JSON only. AC: Visit moves to completed only after both patient and provider confirm.",
        "Blocked / Needs Fix",
        "Full-Stack",
        "High",
        "backend/src/services/booking_service.py (lines 440-477); frontend/src/components/flow/Screen5ServiceStarted.tsx (lines 452-484)",
        "Full-Stack Engineer",
        7.5,
        "Currently either party unilaterally sets status='completed'.",
    ),
    (
        "TASK-13.1",
        "Booking Lifecycle, OTP Start, Vitals, Cancellation & Dual Completion",
        "Subtask",
        "Enforce true dual-party completion state machine in booking_service.py",
        "complete_booking_by_patient calls complete_booking_by_provider directly, and complete_booking_by_provider unconditionally sets status='completed' without checking is_completed_by_patient. AC: Set awaiting_completion_confirmation until both flags = 1, then finalize completed and free provider.",
        "Blocked / Needs Fix",
        "Backend",
        "High",
        "backend/src/services/booking_service.py (lines 440-477)",
        "Backend Lead",
        3.0,
        "Contradicts UI awaiting-confirmation states in Screen5 and ProviderPortalView.",
    ),
    (
        "TASK-13.2",
        "Booking Lifecycle, OTP Start, Vitals, Cancellation & Dual Completion",
        "Subtask",
        "Remove premature status='completed' call & static timer in Screen5ServiceStarted.tsx",
        "Screen5ServiceStarted.tsx line 464 calls updateBookingStatus(id, 'completed', vitals) before completeBookingByPatient(), and line 140 displays hardcoded 'Session timer: 14 mins elapsed'. AC: Save vitals via vitals endpoint without forcing 'completed'; compute live elapsed timer from serviceStartedAt.",
        "Blocked / Needs Fix",
        "Frontend",
        "High",
        "frontend/src/components/flow/Screen5ServiceStarted.tsx (lines 37, 140, 461-479)",
        "Frontend Lead",
        2.5,
        "Bypasses dual-party confirmation flow.",
    ),
    (
        "TASK-13.3",
        "Booking Lifecycle, OTP Start, Vitals, Cancellation & Dual Completion",
        "Subtask",
        "Persist bedside vitals into MySQL vitals_history table",
        "Vitals logged on Screen5 and ProviderPortalView save to bookings.vitals_recorded JSON while POST /api/vitals writes only to _VITALS_FALLBACK dict. AC: Insert rows into vitals_history MySQL table linked to booking_id and patient_id.",
        "In Progress",
        "Database",
        "Medium",
        "backend/src/services/catalog_service.py; backend/src/services/booking_service.py; frontend/src/components/views/ProviderPortalView.tsx",
        "Backend Lead",
        2.0,
        "Blocks historical vitals trend accuracy across bookings.",
    ),

    # -------------------------------------------------------------------------
    # EPIC 7: Privacy Redaction, Masked PSTN Calling & Real-Time Comms
    # -------------------------------------------------------------------------
    (
        "TASK-14",
        "Privacy Redaction, Masked PSTN Calling & Real-Time Comms",
        "Task",
        "Pre-Acceptance Provider Privacy Redaction",
        "Strip all provider personally identifiable information, phone numbers, coordinates, and start OTP before a dispatch offer is accepted. AC: Zero PII leaks in tracking, bookings, or request-status API responses prior to acceptance.",
        "Done",
        "Security",
        "Critical",
        "backend/src/services/dispatch_service.py; backend/src/routes/dispatch.py; frontend/src/components/flow/Screen3Assignment.tsx; frontend/src/components/flow/Screen4Tracking.tsx",
        "Security / Backend",
        4.0,
        "Verified via live E2E PII inspection test.",
    ),
    (
        "TASK-14.1",
        "Privacy Redaction, Masked PSTN Calling & Real-Time Comms",
        "Subtask",
        "Enforce PRE_ACCEPTANCE_REDACTION_STATUSES in redact_and_enrich_booking",
        "dispatch_service.py strips providerId, providerName, providerPhone, providerAvatar, providerTitle, rating, live coords, startServiceOtp, and sets maskedCallEnabled=false while status is requested/searching/assigning. AC: Confirmed clean in API responses.",
        "Done",
        "Backend",
        "Critical",
        "backend/src/services/dispatch_service.py (PRE_ACCEPTANCE_REDACTION_STATUSES, redact_and_enrich_booking)",
        "Backend Lead",
        2.0,
        "Verified across /api/bookings and /api/v1/tracking/{id}.",
    ),
    (
        "TASK-14.2",
        "Privacy Redaction, Masked PSTN Calling & Real-Time Comms",
        "Subtask",
        "Pre-acceptance UI gating on Screen 3/4 & ProviderPortalView filtering",
        "Screen3Assignment/Screen4Tracking/Modals hide provider profile & disable call CTA until maskedCallEnabled=true; ProviderPortalView ignores unaccepted bookings outside incoming-requests. AC: Zero pre-accept exposure in UI.",
        "Done",
        "Frontend",
        "High",
        "frontend/src/components/flow/Screen3Assignment.tsx; frontend/src/components/flow/Screen4Tracking.tsx; frontend/src/components/views/ProviderPortalView.tsx",
        "Frontend Lead",
        2.0,
        "Verified.",
    ),
    (
        "TASK-15",
        "Privacy Redaction, Masked PSTN Calling & Real-Time Comms",
        "Task",
        "Real Masked PSTN Calling Proxy & Persistent Booking Chat",
        "Replace simulated CallModal timer and local-state ChatModal with a real telephony number-masking proxy (Twilio/Exotel) and MySQL-backed messaging, and stop returning raw providerPhone post-acceptance. AC: Neither party sees the other's real phone number.",
        "Blocked / Needs Fix",
        "Full-Stack",
        "High",
        "backend/src/services/dispatch_service.py (line 209); frontend/src/components/flow/Modals.tsx (lines 405-481, 571); backend/src/routes/workspace.py",
        "Full-Stack Engineer",
        10.0,
        "CallModal and ChatModal are currently client-side simulations; raw phone is still returned post-accept.",
    ),
    (
        "TASK-15.1",
        "Privacy Redaction, Masked PSTN Calling & Real-Time Comms",
        "Subtask",
        "Remove raw providerPhone post-acceptance & add /api/calls/masked bridge",
        "redact_and_enrich_booking (dispatch_service.py line 209) exposes raw providerPhone after acceptance, and no masked PSTN backend endpoint exists. AC: Return virtual proxy number or initiate Twilio/Exotel masked bridge via POST /api/calls/masked.",
        "To Do",
        "Backend",
        "High",
        "backend/src/services/dispatch_service.py (line 209); backend/src/routes/dispatch.py",
        "Backend Lead",
        5.0,
        "Requires telephony provider credentials in .env.",
    ),
    (
        "TASK-15.2",
        "Privacy Redaction, Masked PSTN Calling & Real-Time Comms",
        "Subtask",
        "Connect CallModal to live masked call API instead of static 00:14 UI",
        "Modals.tsx line 405 renders static '00:14 • Encrypted Audio Call' with no API call or audio state. AC: Trigger POST /api/calls/masked, display connection status, and handle errors.",
        "Blocked / Needs Fix",
        "Frontend",
        "High",
        "frontend/src/components/flow/Modals.tsx (lines 390-417, 571); frontend/src/components/flow/Screen4Tracking.tsx (line 790)",
        "Frontend Lead",
        2.5,
        "UI-only mock modal today.",
    ),
    (
        "TASK-15.3",
        "Privacy Redaction, Masked PSTN Calling & Real-Time Comms",
        "Subtask",
        "Connect ChatModal to MySQL /api/bookings/{id}/messages & /api/messages",
        "Modals.tsx lines 419-481 keep chat in React state and fire setTimeout auto-reply 'Got it! Reaching shortly.' instead of calling backend workspace message endpoints. AC: Load & send persisted messages over API.",
        "Blocked / Needs Fix",
        "Frontend",
        "Medium",
        "frontend/src/components/flow/Modals.tsx (lines 419-481); backend/src/routes/workspace.py (lines 134-141)",
        "Frontend Lead",
        2.5,
        "Depends on TASK-04.3 migrating _MESSAGES_FALLBACK to MySQL.",
    ),

    # -------------------------------------------------------------------------
    # EPIC 8: Provider, Patient & Admin Portals
    # -------------------------------------------------------------------------
    (
        "TASK-16",
        "Provider, Patient & Admin Portals",
        "Task",
        "Patient Profile Portal & Medical Records Sync",
        "Provide compact accordion-driven profile management, vitals trend charting, prescriptions vault, and logout confirmation matching the #084d3e emerald theme. AC: All edits and prescription uploads persist in MySQL.",
        "In Progress",
        "Full-Stack",
        "Medium",
        "frontend/src/components/views/PatientPortalView.tsx; frontend/src/context/CareXContext.tsx",
        "Frontend Lead",
        4.5,
        "UI & profile update wired; prescriptions & vitals history need MySQL wiring.",
    ),
    (
        "TASK-16.1",
        "Provider, Patient & Admin Portals",
        "Subtask",
        "Accordion PatientPortalView UI & logout confirmation modal",
        "PatientPortalView.tsx implements collapsed accordions, vitals chart, edit profile modal, and logout confirmation matching the emerald mobile theme. AC: Verified clean layout.",
        "Done",
        "Frontend",
        "Medium",
        "frontend/src/components/views/PatientPortalView.tsx",
        "Frontend Lead",
        2.0,
        "Verified.",
    ),
    (
        "TASK-16.2",
        "Provider, Patient & Admin Portals",
        "Subtask",
        "Wire addPatientPrescription & vitals history fetch to backend APIs",
        "CareXContext.tsx (lines 1013-1026) stores prescriptions only in localStorage and never posts to POST /api/prescriptions or fetches GET /api/patients/{id}/vitals. AC: Sync prescriptions & vitals with MySQL.",
        "In Progress",
        "Full-Stack",
        "Medium",
        "frontend/src/context/CareXContext.tsx (lines 1013-1026); backend/src/routes/workspace.py (lines 94-112)",
        "Full-Stack Engineer",
        2.5,
        "Requires TASK-04.3 MySQL persistence.",
    ),
    (
        "TASK-17",
        "Provider, Patient & Admin Portals",
        "Task",
        "Provider Portal Operations, Payouts & Nearby Demand Map",
        "Deliver provider dispatch console, skills catalog manager, payout requests, and real-time nearby demand map without hardcoded locations or USD symbols. AC: 100% live MySQL data and INR currency consistency.",
        "Blocked / Needs Fix",
        "Full-Stack",
        "High",
        "frontend/src/components/views/ProviderPortalView.tsx; frontend/src/components/views/NearbyView.tsx; frontend/src/context/CareXContext.tsx",
        "Full-Stack Engineer",
        7.5,
        "NearbyView uses hardcoded Springfield Metro & mock demand points.",
    ),
    (
        "TASK-17.1",
        "Provider, Patient & Admin Portals",
        "Subtask",
        "Provider 20s dispatch offer banner, OTP unlock & skills catalog",
        "ProviderPortalView.tsx renders 20s countdown banner, progressive 6-step tracker, OTP verification modal, and certified skills toggle calling /api/provider/skills. AC: Verified working in portal.",
        "Done",
        "Frontend",
        "High",
        "frontend/src/components/views/ProviderPortalView.tsx; backend/src/routes/catalog.py",
        "Frontend Lead",
        2.0,
        "Verified.",
    ),
    (
        "TASK-17.2",
        "Provider, Patient & Admin Portals",
        "Subtask",
        "Wire requestProviderPayout to POST /api/payouts & fix currency symbol",
        "CareXContext.tsx lines 1085-1094 clear pendingPayout locally and show a '$' toast without calling POST /api/payouts; updateServicePricing toast (line 1664) also shows '$'. AC: Call /api/payouts and standardize ₹ INR formatting.",
        "In Progress",
        "Full-Stack",
        "Medium",
        "frontend/src/context/CareXContext.tsx (lines 1085-1094, 1664); backend/src/routes/workspace.py",
        "Full-Stack Engineer",
        2.0,
        "Currency mismatch ($ vs ₹) and missing backend call.",
    ),
    (
        "TASK-17.3",
        "Provider, Patient & Admin Portals",
        "Subtask",
        "Replace hardcoded Springfield Metro & INITIAL_PATIENT_DEMAND_POINTS in NearbyView.tsx",
        "NearbyView.tsx imports INITIAL_PATIENT_DEMAND_POINTS (line 4), renders hardcoded 'Springfield Metro' zone labels, and mixes '$/hr' (line 522) with '₹'. AC: Query live active bookings & provider coordinates from MySQL and standardize ₹.",
        "Blocked / Needs Fix",
        "Frontend",
        "High",
        "frontend/src/components/views/NearbyView.tsx (lines 4, 55-281, 522)",
        "Frontend Lead",
        3.5,
        "Hardcoded US city & mock demand pins break production data integrity.",
    ),
    (
        "TASK-18",
        "Provider, Patient & Admin Portals",
        "Task",
        "Admin Portal, Screen4 Fallback Cleanup & Showcase Frame",
        "Complete Admin verification/catalog/monitor flows, eliminate native browser confirm() dialogs, and remove remaining UI fallback placeholders. AC: All portals work cleanly inside iFrame constraints.",
        "In Progress",
        "Frontend",
        "Medium",
        "frontend/src/components/views/AdminPortalView.tsx; frontend/src/components/views/AllScreensView.tsx; frontend/src/components/flow/Screen4Tracking.tsx",
        "Frontend Lead",
        5.5,
        "Core Admin CRUD works; minor UI polish and fallback cleanup remain.",
    ),
    (
        "TASK-18.1",
        "Provider, Patient & Admin Portals",
        "Subtask",
        "Credential verification queue, pricing CRUD & live bookings monitor",
        "AdminPortalView.tsx wires document approve/reject, service pricing/creation/deletion, and booking status controls to FastAPI endpoints. AC: Verified working.",
        "Done",
        "Frontend",
        "Medium",
        "frontend/src/components/views/AdminPortalView.tsx",
        "Frontend Lead",
        2.0,
        "Verified.",
    ),
    (
        "TASK-18.2",
        "Provider, Patient & Admin Portals",
        "Subtask",
        "Replace window.confirm in AdminPortalView.tsx & Screen4Tracking fallback items",
        "AdminPortalView.tsx line 462 uses browser confirm() (discouraged in iFrame runtime), Screen4Tracking.tsx lines 219-250 inject a 3-item hardcoded fallback list when bookingItems is empty, and AllScreensView.tsx deviceFrame toggle is unused. AC: Replace with custom confirm modal, real empty state, and responsive device wrapper.",
        "In Progress",
        "Frontend",
        "Medium",
        "frontend/src/components/views/AdminPortalView.tsx (line 462); frontend/src/components/flow/Screen4Tracking.tsx (lines 219-250); frontend/src/components/views/AllScreensView.tsx",
        "Frontend Lead",
        3.5,
        "Fixes UI consistency and iFrame compliance.",
    ),

    # -------------------------------------------------------------------------
    # EPIC 9: Payments, Testing & Hostinger Deployment Readiness
    # -------------------------------------------------------------------------
    (
        "TASK-19",
        "Payments, Testing & Hostinger Deployment Readiness",
        "Task",
        "Production Payment Gateway & Refund Ledger",
        "Replace simulated payment checkout with a real Razorpay/Stripe payment intent + webhook flow and reconcile refunds on pre-OTP cancellation. AC: Cryptographically verified payment_status persisted to MySQL.",
        "To Do",
        "Full-Stack",
        "High",
        "frontend/src/components/flow/PaymentScreen.tsx (lines 102-112); backend/src/services/booking_service.py",
        "Full-Stack Engineer",
        8.0,
        "Currently uses setTimeout(1200) and generates random TXN- IDs.",
    ),
    (
        "TASK-19.1",
        "Payments, Testing & Hostinger Deployment Readiness",
        "Subtask",
        "Integrate Razorpay/Stripe checkout & backend signature verification",
        "Replace simulated timer in PaymentScreen.tsx with backend order-create endpoint, client SDK modal, and HMAC webhook verification before creating booking. AC: Only verified payments marked paid.",
        "To Do",
        "Full-Stack",
        "High",
        "frontend/src/components/flow/PaymentScreen.tsx (lines 102-112); backend/src/routes/bookings.py",
        "Full-Stack Engineer",
        5.0,
        "Required before accepting live patient payments.",
    ),
    (
        "TASK-19.2",
        "Payments, Testing & Hostinger Deployment Readiness",
        "Subtask",
        "Automate gateway refund trigger inside cancel_booking_in_db",
        "When cancelling a paid booking before OTP verification, call payment gateway refund API and record refund reference ID in MySQL. AC: payment_status='refunded' reflects actual gateway transaction.",
        "To Do",
        "Backend",
        "Medium",
        "backend/src/services/booking_service.py (lines 197-270)",
        "Backend Lead",
        3.0,
        "Currently only updates local booking column.",
    ),
    (
        "TASK-20",
        "Payments, Testing & Hostinger Deployment Readiness",
        "Task",
        "Automated QA Suite & Hostinger WSGI Production Deployment",
        "Maintain production WSGI/Vite build pipeline and build automated pytest + Playwright regression coverage across dispatch, privacy, and cancellation flows. AC: CI runs pytest + Playwright + tsc + vite build cleanly.",
        "In Progress",
        "QA / DevOps",
        "High",
        "backend/passenger_wsgi.py; backend/requirements.txt; package.json",
        "QA / DevOps",
        10.0,
        "WSGI/build pipeline ready; automated test suites not yet in repo.",
    ),
    (
        "TASK-20.1",
        "Payments, Testing & Hostinger Deployment Readiness",
        "Subtask",
        "Hostinger Passenger WSGI & Vite production build pipeline",
        "Configured backend/passenger_wsgi.py (a2wsgi ASGI-to-WSGI bridge), backend/requirements.txt, and root npm run build / tsc --noEmit verification. AC: Build passes with 0 TS errors.",
        "Done",
        "QA / DevOps",
        "High",
        "backend/passenger_wsgi.py; backend/requirements.txt; package.json",
        "QA / DevOps",
        2.0,
        "Verified build and lint pass cleanly.",
    ),
    (
        "TASK-20.2",
        "Payments, Testing & Hostinger Deployment Readiness",
        "Subtask",
        "Add pytest backend test suite for dispatch, privacy & cancellation",
        "Codify automated pytest tests under backend/tests/ covering active-booking exclusivity, 20s timeout Pass 1/Pass 2 rerouting, explicit DECLINE blacklisting, pre-accept PII redaction, and post-OTP 409 cancel lock. AC: pytest runs deterministically.",
        "To Do",
        "QA / DevOps",
        "High",
        "backend/src/services/dispatch_service.py; backend/src/services/booking_service.py",
        "QA / DevOps",
        4.0,
        "No backend/tests/ directory exists yet.",
    ),
    (
        "TASK-20.3",
        "Payments, Testing & Hostinger Deployment Readiness",
        "Subtask",
        "Add Playwright E2E suite for 5-screen patient & provider flows",
        "Create Playwright specs testing Screen 1-5 booking, self-selection timeout -> Switch to Auto, provider portal acceptance, OTP unlock, and pre-OTP cancellation reset. AC: All user journeys pass headless.",
        "To Do",
        "QA / DevOps",
        "Medium",
        "frontend/src/App.tsx; frontend/src/components/flow/*.tsx; frontend/src/components/views/ProviderPortalView.tsx",
        "QA / DevOps",
        4.0,
        "Replaces manual curl/browser verification.",
    ),
]

STATUS_STYLES: Dict[str, Tuple[str, str]] = {
    "Done": ("D1FAE5", "065F46"),
    "In Progress": ("FEF3C7", "92400E"),
    "Blocked / Needs Fix": ("FFE4E6", "9F1239"),
    "To Do": ("E2E8F0", "334155"),
}

PRIORITY_STYLES: Dict[str, Tuple[str, str]] = {
    "Critical": ("FEE2E2", "991B1B"),
    "High": ("FFEDD5", "9A3412"),
    "Medium": ("DBEAFE", "1E40AF"),
    "Low": ("F1F5F9", "475569"),
}


def build_workbook(output_path: Path) -> None:
    wb = openpyxl.Workbook()

    thin_side = Side(style="thin", color="CBD5E1")
    grid_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)

    header_fill = PatternFill("solid", fgColor="084D3E")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    title_font = Font(name="Calibri", size=16, bold=True, color="FFFFFF")
    section_font = Font(name="Calibri", size=12, bold=True, color="084D3E")

    # =========================================================================
    # SHEET 2 FIRST DATA SETUP (so Summary formulas reference exact range)
    # =========================================================================
    ws_tasks = wb.create_sheet(title="Kanban Tasks & Subtasks")
    ws_summary = wb.active
    ws_summary.title = "Kanban Summary"
    ws_board = wb.create_sheet(title="Kanban Board View")

    # Populate Sheet 2: Kanban Tasks & Subtasks
    ws_tasks.append(COLUMNS)
    ws_tasks.row_dimensions[1].height = 30
    for col_idx in range(1, len(COLUMNS) + 1):
        cell = ws_tasks.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = grid_border

    for row_idx, item in enumerate(KANBAN_ITEMS, start=2):
        is_parent = item[2] == "Task"
        row_values = list(item)
        if not is_parent:
            row_values[3] = f"  ↳ {item[3]}"
        ws_tasks.append(row_values)

        row_fill = PatternFill("solid", fgColor="F0FDF9" if is_parent else ("FFFFFF" if row_idx % 2 == 0 else "F8FAFC"))
        base_font = Font(name="Calibri", size=10, bold=is_parent, color="0F172A")

        # Estimate wrapped line height cleanly
        max_lines = max(
            math.ceil(len(str(row_values[3])) / 34),
            math.ceil(len(str(row_values[4])) / 52),
            math.ceil(len(str(row_values[8])) / 36),
            math.ceil(len(str(row_values[11])) / 30),
            2,
        )
        ws_tasks.row_dimensions[row_idx].height = max(26, min(115, max_lines * 14 + 8))

        for col_idx in range(1, len(COLUMNS) + 1):
            c = ws_tasks.cell(row=row_idx, column=col_idx)
            c.fill = row_fill
            c.font = base_font
            c.border = grid_border
            c.alignment = Alignment(
                horizontal="center" if col_idx in (1, 3, 6, 7, 8, 11) else "left",
                vertical="top" if col_idx in (4, 5, 9, 12) else "center",
                wrap_text=True,
            )

        # Color-coded Status badge (col 6)
        status_val = item[5]
        if status_val in STATUS_STYLES:
            bg, fg = STATUS_STYLES[status_val]
            sc = ws_tasks.cell(row=row_idx, column=6)
            sc.fill = PatternFill("solid", fgColor=bg)
            sc.font = Font(name="Calibri", size=10, bold=True, color=fg)

        # Color-coded Priority badge (col 8)
        prio_val = item[7]
        if prio_val in PRIORITY_STYLES:
            bg, fg = PRIORITY_STYLES[prio_val]
            pc = ws_tasks.cell(row=row_idx, column=8)
            pc.fill = PatternFill("solid", fgColor=bg)
            pc.font = Font(name="Calibri", size=10, bold=True, color=fg)

        # Hours numeric format
        hc = ws_tasks.cell(row=row_idx, column=11)
        hc.number_format = "0.0"

    last_row = len(KANBAN_ITEMS) + 1
    ws_tasks.freeze_panes = "A2"
    ws_tasks.auto_filter.ref = f"A1:L{last_row}"

    col_widths = [12, 34, 11, 38, 56, 20, 14, 12, 42, 18, 11, 34]
    for idx, width in enumerate(col_widths, start=1):
        ws_tasks.column_dimensions[get_column_letter(idx)].width = width

    # =========================================================================
    # SHEET 1: Kanban Summary (Dynamic Formulas)
    # =========================================================================
    ws_summary.merge_cells("A1:G1")
    ws_summary["A1"] = "Map2Medic — Evidence-Based Codebase Audit & Kanban Summary"
    ws_summary["A1"].fill = header_fill
    ws_summary["A1"].font = title_font
    ws_summary["A1"].alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws_summary.row_dimensions[1].height = 36

    ws_summary.merge_cells("A2:G2")
    ws_summary["A2"] = "Audited Paths: frontend/src/* & backend/src/* | Formula-driven live counts from 'Kanban Tasks & Subtasks'"
    ws_summary["A2"].fill = PatternFill("solid", fgColor="ECFDF5")
    ws_summary["A2"].font = Font(name="Calibri", size=10, italic=True, color="065F46")
    ws_summary["A2"].alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws_summary.row_dimensions[2].height = 22

    # Status Table
    ws_summary["A4"] = "1. Breakdown by Kanban Status (All Tasks & Subtasks)"
    ws_summary["A4"].font = section_font
    status_headers = ["Status", "Total Items", "Parent Tasks", "Subtasks", "Est. Hours", "% of Total", "Audit Interpretation"]
    ws_summary.row_dimensions[5].height = 24
    for col_idx, h in enumerate(status_headers, start=1):
        c = ws_summary.cell(row=5, column=col_idx, value=h)
        c.fill = header_fill
        c.font = header_font
        c.alignment = Alignment(horizontal="center", vertical="center")
        c.border = grid_border

    status_notes = {
        "Done": "End-to-end wired (UI + FastAPI + live Hostinger MySQL query).",
        "In Progress": "Partially built or requires non-breaking wiring / polish.",
        "Blocked / Needs Fix": "In-memory fallbacks, dual-completion bug, OTP bypass, mock modals, duplicate files.",
        "To Do": "Missing JWT RBAC, masked PSTN proxy, payment gateway, WebSockets, automated tests.",
    }
    statuses = ["Done", "In Progress", "Blocked / Needs Fix", "To Do"]
    for offset, st in enumerate(statuses):
        r = 6 + offset
        ws_summary.row_dimensions[r].height = 22
        bg, fg = STATUS_STYLES[st]
        ws_summary.cell(r, 1, st).fill = PatternFill("solid", fgColor=bg)
        ws_summary.cell(r, 1).font = Font(name="Calibri", size=10, bold=True, color=fg)
        ws_summary.cell(r, 2, f"=COUNTIF('Kanban Tasks & Subtasks'!$F$2:$F${last_row}, A{r})")
        ws_summary.cell(r, 3, f"=COUNTIFS('Kanban Tasks & Subtasks'!$F$2:$F${last_row}, A{r}, 'Kanban Tasks & Subtasks'!$C$2:$C${last_row}, \"Task\")")
        ws_summary.cell(r, 4, f"=COUNTIFS('Kanban Tasks & Subtasks'!$F$2:$F${last_row}, A{r}, 'Kanban Tasks & Subtasks'!$C$2:$C${last_row}, \"Subtask\")")
        ws_summary.cell(r, 5, f"=SUMIFS('Kanban Tasks & Subtasks'!$K$2:$K${last_row}, 'Kanban Tasks & Subtasks'!$F$2:$F${last_row}, A{r}, 'Kanban Tasks & Subtasks'!$C$2:$C${last_row}, \"Subtask\")")
        ws_summary.cell(r, 6, f"=B{r}/$B$10")
        ws_summary.cell(r, 7, status_notes[st])
        for c_i in range(1, 8):
            cell = ws_summary.cell(r, c_i)
            cell.border = grid_border
            if c_i in (2, 3, 4, 5, 6):
                cell.alignment = Alignment(horizontal="center", vertical="center")
            if c_i == 5:
                cell.number_format = "0.0"
            if c_i == 6:
                cell.number_format = "0.0%"

    # Total row for status table
    ws_summary.row_dimensions[10].height = 24
    ws_summary.cell(10, 1, "TOTAL")
    ws_summary.cell(10, 2, "=SUM(B6:B9)")
    ws_summary.cell(10, 3, "=SUM(C6:C9)")
    ws_summary.cell(10, 4, "=SUM(D6:D9)")
    ws_summary.cell(10, 5, "=SUM(E6:E9)")
    ws_summary.cell(10, 6, "=SUM(F6:F9)")
    ws_summary.cell(10, 7, "Subtask hours rolled up (avoiding double-count with parent tasks).")
    for c_i in range(1, 8):
        cell = ws_summary.cell(10, c_i)
        cell.fill = PatternFill("solid", fgColor="E2E8F0")
        cell.font = Font(name="Calibri", size=10, bold=True, color="0F172A")
        cell.border = grid_border
        if c_i in (2, 3, 4, 5, 6):
            cell.alignment = Alignment(horizontal="center", vertical="center")
        if c_i == 5:
            cell.number_format = "0.0"
        if c_i == 6:
            cell.number_format = "0.0%"

    # Epic Breakdown Table
    ws_summary["A12"] = "2. Breakdown by Epic / Feature Module"
    ws_summary["A12"].font = section_font
    epic_headers = ["Epic / Module", "Done", "In Progress", "Blocked / Needs Fix", "To Do", "Total Items", "Subtask Est. Hours"]
    ws_summary.row_dimensions[13].height = 24
    for col_idx, h in enumerate(epic_headers, start=1):
        c = ws_summary.cell(row=13, column=col_idx, value=h)
        c.fill = header_fill
        c.font = header_font
        c.alignment = Alignment(horizontal="center", vertical="center")
        c.border = grid_border

    epics: List[str] = []
    for item in KANBAN_ITEMS:
        if item[1] not in epics:
            epics.append(item[1])

    for idx, epic_name in enumerate(epics):
        r = 14 + idx
        ws_summary.row_dimensions[r].height = 22
        ws_summary.cell(r, 1, epic_name)
        ws_summary.cell(r, 2, f"=COUNTIFS('Kanban Tasks & Subtasks'!$B$2:$B${last_row}, A{r}, 'Kanban Tasks & Subtasks'!$F$2:$F${last_row}, \"Done\")")
        ws_summary.cell(r, 3, f"=COUNTIFS('Kanban Tasks & Subtasks'!$B$2:$B${last_row}, A{r}, 'Kanban Tasks & Subtasks'!$F$2:$F${last_row}, \"In Progress\")")
        ws_summary.cell(r, 4, f"=COUNTIFS('Kanban Tasks & Subtasks'!$B$2:$B${last_row}, A{r}, 'Kanban Tasks & Subtasks'!$F$2:$F${last_row}, \"Blocked / Needs Fix\")")
        ws_summary.cell(r, 5, f"=COUNTIFS('Kanban Tasks & Subtasks'!$B$2:$B${last_row}, A{r}, 'Kanban Tasks & Subtasks'!$F$2:$F${last_row}, \"To Do\")")
        ws_summary.cell(r, 6, f"=SUM(B{r}:E{r})")
        ws_summary.cell(r, 7, f"=SUMIFS('Kanban Tasks & Subtasks'!$K$2:$K${last_row}, 'Kanban Tasks & Subtasks'!$B$2:$B${last_row}, A{r}, 'Kanban Tasks & Subtasks'!$C$2:$C${last_row}, \"Subtask\")")
        for c_i in range(1, 8):
            cell = ws_summary.cell(r, c_i)
            cell.border = grid_border
            cell.font = Font(name="Calibri", size=10, bold=(c_i == 1))
            if c_i > 1:
                cell.alignment = Alignment(horizontal="center", vertical="center")
            if c_i == 7:
                cell.number_format = "0.0"

    summary_widths = [46, 14, 14, 20, 14, 14, 52]
    for idx, w in enumerate(summary_widths, start=1):
        ws_summary.column_dimensions[get_column_letter(idx)].width = w

    # =========================================================================
    # SHEET 3: Kanban Board View (4-Column Visual Matrix)
    # =========================================================================
    ws_board.merge_cells("A1:D1")
    ws_board["A1"] = "Map2Medic — Visual Kanban Board (Tasks & Subtasks by Status)"
    ws_board["A1"].fill = header_fill
    ws_board["A1"].font = title_font
    ws_board["A1"].alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws_board.row_dimensions[1].height = 34

    board_cols = ["Done", "In Progress", "Blocked / Needs Fix", "To Do"]
    ws_board.row_dimensions[2].height = 28
    grouped: Dict[str, List[Tuple[str, str, str, str, str, str, str, str, str, str, float, str]]] = {k: [] for k in board_cols}
    for item in KANBAN_ITEMS:
        grouped[item[5]].append(item)

    for col_idx, st in enumerate(board_cols, start=1):
        bg, fg = STATUS_STYLES[st]
        cell = ws_board.cell(row=2, column=col_idx, value=f"{st.upper()} ({len(grouped[st])})")
        cell.fill = PatternFill("solid", fgColor=bg)
        cell.font = Font(name="Calibri", size=11, bold=True, color=fg)
        cell.alignment = Alignment(horizontal="center", vertical="center")
        cell.border = grid_border
        ws_board.column_dimensions[get_column_letter(col_idx)].width = 44

    max_cards = max(len(v) for v in grouped.values())
    for card_idx in range(max_cards):
        r = 3 + card_idx
        ws_board.row_dimensions[r].height = 48
        for col_idx, st in enumerate(board_cols, start=1):
            cell = ws_board.cell(row=r, column=col_idx)
            cell.border = grid_border
            if card_idx < len(grouped[st]):
                it = grouped[st][card_idx]
                cell.value = f"[{it[0]}] ({it[2]}) {it[3]}\n{it[6]} • {it[7]} • {it[10]:.1f}h"
                cell.fill = PatternFill("solid", fgColor="F0FDF9" if it[2] == "Task" else "FFFFFF")
                cell.font = Font(name="Calibri", size=9.5, bold=(it[2] == "Task"), color="0F172A")
                cell.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)

    ws_board.freeze_panes = "A3"
    wb.save(output_path)


if __name__ == "__main__":
    out = Path(__file__).resolve().parent / "Map2Medic_Kanban_Tasks.xlsx"
    build_workbook(out)
    print(f"Generated {out} with {len(KANBAN_ITEMS)} items across 3 sheets.")
