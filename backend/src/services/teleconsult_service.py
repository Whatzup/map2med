import random
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from src.database import mysql_pool, query_one, execute_stmt
from src.services.realtime import realtime_manager


def _now_utc() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def get_or_create_teleconsult_session(booking_id: str, supervising_doctor_id: Optional[str] = None) -> Dict[str, Any]:
    with mysql_pool.connection() as conn:
        # Check if session exists for booking
        existing = query_one(
            conn,
            "SELECT * FROM teleconsult_sessions WHERE booking_id = %s LIMIT 1;",
            (booking_id,)
        )
        if existing:
            return dict(existing)

        # Find any doctor / provider if not provided
        doc_id = supervising_doctor_id
        if not doc_id:
            doc_row = query_one(
                conn,
                "SELECT id FROM providers WHERE is_active = 1 LIMIT 1;",
                ()
            )
            if doc_row:
                doc_id = doc_row["id"]
            else:
                doc_id = "prov-doctor-1"

        session_id = f"tc-{uuid.uuid4().hex[:12]}"
        channel_name = f"map2medic-tele-{booking_id.lower()}"

        execute_stmt(
            conn,
            """
            INSERT INTO teleconsult_sessions (id, booking_id, supervising_doctor_id, room_provider, channel_name, status)
            VALUES (%s, %s, %s, 'agora', %s, 'waiting_for_doctor');
            """,
            (session_id, booking_id, doc_id, channel_name)
        )

        row = query_one(
            conn,
            "SELECT * FROM teleconsult_sessions WHERE id = %s LIMIT 1;",
            (session_id,)
        )
        return dict(row) if row else {"id": session_id, "booking_id": booking_id, "status": "waiting_for_doctor"}


def get_teleconsult_session_by_booking(booking_id: str) -> Optional[Dict[str, Any]]:
    with mysql_pool.connection() as conn:
        row = query_one(
            conn,
            "SELECT * FROM teleconsult_sessions WHERE booking_id = %s LIMIT 1;",
            (booking_id,)
        )
        return dict(row) if row else None


def start_teleconsult_session(session_id: str) -> Dict[str, Any]:
    now = _now_utc()
    with mysql_pool.connection() as conn:
        execute_stmt(
            conn,
            """
            UPDATE teleconsult_sessions
            SET status = 'live', started_at = COALESCE(started_at, %s)
            WHERE id = %s;
            """,
            (now, session_id)
        )
        row = query_one(
            conn,
            "SELECT * FROM teleconsult_sessions WHERE id = %s LIMIT 1;",
            (session_id,)
        )
        session = dict(row) if row else {}
        if session.get("booking_id"):
            realtime_manager.emit_event_threadsafe({
                "type": "teleconsult_update",
                "bookingId": session["booking_id"],
                "session": session,
            })
        return session


def complete_teleconsult_session(
    session_id: str,
    clinical_directives: Optional[str] = None,
    prescription_notes: Optional[str] = None,
) -> Dict[str, Any]:
    now = _now_utc()
    with mysql_pool.connection() as conn:
        row = query_one(
            conn,
            "SELECT * FROM teleconsult_sessions WHERE id = %s LIMIT 1;",
            (session_id,)
        )
        if not row:
            return {"success": False, "error": "Teleconsult session not found"}
        
        session = dict(row)
        booking_id = session.get("booking_id")

        directives = clinical_directives or session.get("clinical_directives") or "Consultation completed successfully."

        execute_stmt(
            conn,
            """
            UPDATE teleconsult_sessions
            SET status = 'completed', ended_at = %s, clinical_directives = %s
            WHERE id = %s;
            """,
            (now, directives, session_id)
        )

        if booking_id:
            execute_stmt(
                conn,
                """
                UPDATE bookings
                SET status = 'awaiting_completion_confirmation',
                    medical_notes = COALESCE(CONCAT(COALESCE(medical_notes, ''), '\n[Tele-Consult Notes]: ', %s), %s),
                    is_completed_by_provider = 1,
                    completed_by_provider_at = %s
                WHERE id = %s;
                """,
                (directives, directives, now, booking_id)
            )

        updated_row = query_one(
            conn,
            "SELECT * FROM teleconsult_sessions WHERE id = %s LIMIT 1;",
            (session_id,)
        )
        result = dict(updated_row) if updated_row else session
        if booking_id:
            realtime_manager.emit_event_threadsafe({
                "type": "teleconsult_update",
                "bookingId": booking_id,
                "session": result,
            })
        return {"success": True, "session": result}
