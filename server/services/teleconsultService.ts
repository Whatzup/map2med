import crypto from 'crypto';
import { executeStmt, queryOne, withConnection } from '../db.ts';
import { emitRealtimeEvent } from '../realtime.ts';

export async function getOrCreateTeleconsultSession(
  bookingId: string,
  supervisingDoctorId?: string | null
): Promise<Record<string, any>> {
  return withConnection(async (conn) => {
    const existing = await queryOne(
      conn,
      'SELECT * FROM teleconsult_sessions WHERE booking_id = ? LIMIT 1;',
      [bookingId]
    );
    if (existing) return { ...existing };

    let docId = supervisingDoctorId || null;
    if (!docId) {
      const docRow = await queryOne(conn, 'SELECT id FROM providers WHERE is_active = 1 LIMIT 1;');
      docId = docRow?.id ? String(docRow.id) : 'prov-doctor-1';
    }

    const sessionId = `tc-${crypto.randomBytes(6).toString('hex')}`;
    const channelName = `map2medic-tele-${bookingId.toLowerCase()}`;

    await executeStmt(
      conn,
      `INSERT INTO teleconsult_sessions (id, booking_id, supervising_doctor_id, room_provider, channel_name, status)
       VALUES (?, ?, ?, 'agora', ?, 'waiting_for_doctor');`,
      [sessionId, bookingId, docId, channelName]
    );

    const row = await queryOne(conn, 'SELECT * FROM teleconsult_sessions WHERE id = ? LIMIT 1;', [
      sessionId,
    ]);
    return row ? { ...row } : { id: sessionId, booking_id: bookingId, status: 'waiting_for_doctor' };
  });
}

export async function getTeleconsultSessionByBooking(
  bookingId: string
): Promise<Record<string, any> | null> {
  return withConnection(async (conn) => {
    const row = await queryOne(
      conn,
      'SELECT * FROM teleconsult_sessions WHERE booking_id = ? LIMIT 1;',
      [bookingId]
    );
    return row ? { ...row } : null;
  });
}

export async function startTeleconsultSession(sessionId: string): Promise<Record<string, any>> {
  return withConnection(async (conn) => {
    await executeStmt(
      conn,
      `UPDATE teleconsult_sessions
       SET status = 'live', started_at = COALESCE(started_at, UTC_TIMESTAMP())
       WHERE id = ?;`,
      [sessionId]
    );
    const row = await queryOne(conn, 'SELECT * FROM teleconsult_sessions WHERE id = ? LIMIT 1;', [
      sessionId,
    ]);
    const session = row ? { ...row } : {};
    if (session.booking_id) {
      emitRealtimeEvent('teleconsult_update', {
        bookingId: session.booking_id,
        session,
      });
    }
    return session;
  });
}

export async function completeTeleconsultSession(
  sessionId: string,
  clinicalDirectives?: string | null,
  _prescriptionNotes?: string | null
): Promise<Record<string, any>> {
  return withConnection(async (conn) => {
    const row = await queryOne(conn, 'SELECT * FROM teleconsult_sessions WHERE id = ? LIMIT 1;', [
      sessionId,
    ]);
    if (!row) {
      return { success: false, error: 'Teleconsult session not found' };
    }

    const session = { ...row };
    const bookingId = session.booking_id;
    const directives =
      clinicalDirectives || session.clinical_directives || 'Consultation completed successfully.';

    await executeStmt(
      conn,
      `UPDATE teleconsult_sessions
       SET status = 'completed', ended_at = UTC_TIMESTAMP(), clinical_directives = ?
       WHERE id = ?;`,
      [directives, sessionId]
    );

    if (bookingId) {
      await executeStmt(
        conn,
        `UPDATE bookings
         SET status = 'awaiting_completion_confirmation',
             medical_notes = COALESCE(CONCAT(COALESCE(medical_notes, ''), '\n[Tele-Consult Notes]: ', ?), ?),
             is_completed_by_provider = 1,
             completed_by_provider_at = UTC_TIMESTAMP()
         WHERE id = ?;`,
        [directives, directives, bookingId]
      );
    }

    const updatedRow = await queryOne(
      conn,
      'SELECT * FROM teleconsult_sessions WHERE id = ? LIMIT 1;',
      [sessionId]
    );
    const result = updatedRow ? { ...updatedRow } : session;
    if (bookingId) {
      emitRealtimeEvent('teleconsult_update', {
        bookingId,
        session: result,
      });
    }
    return { success: true, session: result };
  });
}
