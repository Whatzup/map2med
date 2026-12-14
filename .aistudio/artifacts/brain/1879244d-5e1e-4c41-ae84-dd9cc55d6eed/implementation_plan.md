# Implementation Plan - Enable Telehealth Category & Wire Live 24/7 Doctor Tele-Consult Workflow (TASK-23.4)

## User Request Summary
- **Enable Telehealth Category**: Flip `ENABLE_TELE_CATEGORY = true` in `Screen1Home.tsx`.
- **Expose Tele-Consult Services**: Ensure 24/7 Doctor Tele-Consults appear in the single-row category strip and service grid with mobile-first 2-column image cards.
- **Backend Integration**: Wire FastAPI endpoints and Hostinger MySQL `teleconsult_sessions` table for tele-consult creation, doctor assignment, room tokens/URLs, live session status, and clinical notes/prescriptions persistence.
- **Frontend Workflow**: Adapt booking and tracking flow for virtual consultations to skip physical address/on-site arrival and transition smoothly into a live Tele-Consult waiting room and consultation screen.

---

## Proposed Changes

### 1. Frontend: Enable Tele Category & Tele-Consult Flow
- **`frontend/src/components/flow/Screen1Home.tsx`**:
  - Change `export const ENABLE_TELE_CATEGORY = false;` to `true`.
  - Ensure category code matching correctly maps `emergency_consult`, `tele`, `teleconsult` to render the Telehealth category card with icon.
- **Teleconsult Waiting Room & Active Session (`Screen3Assignment.tsx` / `Screen5ServiceStarted.tsx` or dedicated Tele-Consult component)**:
  - Add or wire virtual consultation views where physical en-route/arrived steps are replaced by "Waiting for Doctor" / "Doctor Connected (Live Video / Chat Room)" / "Clinical Summary & Prescription".
- **Provider Portal View (`ProviderPortalView.tsx`)**:
  - Wire incoming tele-consult requests for online doctors to accept, join video/chat room, and submit diagnosis/prescription notes.

### 2. Backend: Tele-Consult Endpoints & Service Logic
- **`backend/src/routes/teleconsult.py` (or `backend/main.py` / `bookings.py`)**:
  - `POST /api/teleconsult/sessions`: Create tele-consult session linked to a booking.
  - `GET /api/teleconsult/sessions/{session_id}`: Retrieve session state, room URL/token, and doctor/patient details.
  - `PATCH /api/teleconsult/sessions/{session_id}/start`: Start session (`status = 'live'`, set `started_at`).
  - `PATCH /api/teleconsult/sessions/{session_id}/complete`: Complete session, save clinical notes / prescriptions, and update booking status.
- **`backend/src/services/teleconsult_service.py`**:
  - Encapsulate MySQL CRUD operations for `teleconsult_sessions`, doctor matching, and notification broadcasting via WebSocket (`/ws/events`).

---

## Verification Plan
1. **Automated Tests**:
   - Add backend pytest unit tests under `backend/tests/test_teleconsult.py` covering session creation, doctor assignment, status transitions, and clinical notes persistence.
2. **Build & Lint**:
   - Run `compile_applet` and `lint_applet` to ensure zero compilation or TypeScript errors.
