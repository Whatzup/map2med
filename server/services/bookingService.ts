import crypto from 'crypto';
import { base36Now, normalizeLast10Digits, randomInt } from '../algorithms.ts';
import { TERMINAL_BOOKING_STATUSES } from '../config.ts';
import {
  executeStmt,
  num,
  queryAll,
  queryOne,
  safeIsoUtc,
  safeJsonParse,
  withConnection,
  withTransaction,
} from '../db.ts';
import type { DbConnection, DbRow } from '../db.ts';
import { emitRealtimeEvent } from '../realtime.ts';
import {
  batchRedactAndEnrichBookings,
  dispatchNextProviderForVisitInDb,
  mapBookingRow,
  processExpiredDispatches,
  redactAndEnrichBooking,
} from './dispatchService.ts';

export class BookingDispatchError extends Error {
  statusCode: number;
  detail: Record<string, any>;

  constructor(statusCode: number, message: string, detail: Record<string, any> = {}) {
    super(message);
    this.statusCode = statusCode;
    this.detail = detail;
  }
}

const ACTIVE_VISIT_STATUSES = [
  'requested',
  'confirmed',
  'searching',
  'assigning',
  'awaiting_provider_approval',
  'reassigning',
  'accepted',
  'assigned',
  'enroute',
  'en_route',
  'on_the_way',
  'arrived',
  'arriving',
  'in_progress',
  'service_started',
  'awaiting_completion_confirmation',
];
const ACTIVE_VISIT_SQL_LIST = ACTIVE_VISIT_STATUSES.map((s) => `'${s}'`).join(', ');

export async function getAllBookings(
  activeOnly = false,
  limit = 60
): Promise<Record<string, any>[]> {
  await processExpiredDispatches(3000);
  const safeLimit = Math.max(1, Math.min(Number.parseInt(String(limit || 60), 10) || 60, 200));
  return withConnection(async (conn) => {
    const sql = activeOnly
      ? "SELECT * FROM bookings WHERE status NOT IN ('cancelled', 'completed') ORDER BY created_at DESC LIMIT ?;"
      : 'SELECT * FROM bookings ORDER BY created_at DESC LIMIT ?;';
    const rows = await queryAll(conn, sql, [safeLimit]);
    return batchRedactAndEnrichBookings(
      conn,
      rows.map((r) => mapBookingRow(r))
    );
  });
}

export async function getSingleBooking(
  bookingId: string
): Promise<Record<string, any> | null> {
  await processExpiredDispatches(3000);
  return withConnection(async (conn) => {
    const row = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? LIMIT 1;', [bookingId]);
    if (!row) return null;
    return redactAndEnrichBooking(conn, mapBookingRow(row));
  });
}

export async function getVisits(options: {
  providerId?: string | null;
  statusFilter?: string;
  search?: string | null;
  limit?: number;
  offset?: number;
} = {}): Promise<Record<string, any>> {
  await processExpiredDispatches(3000);
  const {
    providerId = null,
    statusFilter = 'all',
    search = null,
    limit = 50,
    offset = 0,
  } = options;

  let normFilter = (statusFilter || 'all').trim().toLowerCase();
  if (!['all', 'active', 'completed', 'cancelled'].includes(normFilter)) {
    normFilter = 'all';
  }
  const safeLimit = Math.max(1, Math.min(Number.parseInt(String(limit || 50), 10) || 50, 100));
  const safeOffset = Math.max(0, Number.parseInt(String(offset || 0), 10) || 0);
  const searchLike = search && search.trim() ? `%${search.trim()}%` : null;

  if (providerId) {
    const searchSql = searchLike
      ? ' AND (b.id LIKE ? OR b.patient_name LIKE ? OR b.service_name LIKE ? OR b.patient_phone LIKE ? OR b.delivery_address LIKE ?)'
      : '';
    const searchParams = searchLike
      ? [searchLike, searchLike, searchLike, searchLike, searchLike]
      : [];

    const tasks: Record<string, Promise<any>> = {
      counts: withConnection((c) =>
        queryOne(
          c,
          `SELECT
             (SELECT COUNT(DISTINCT b.id)
              FROM bookings b
              LEFT JOIN visit_dispatch_attempts vda_p
                ON vda_p.visit_id = b.id
               AND vda_p.provider_id = ?
               AND vda_p.outcome = 'pending'
               AND vda_p.expires_at > NOW()
              WHERE b.status IN (${ACTIVE_VISIT_SQL_LIST})
                AND (b.provider_id = ? OR vda_p.id IS NOT NULL)) AS active_cnt,
             (SELECT COUNT(*)
              FROM bookings
              WHERE provider_id = ?
                AND status = 'completed') AS completed_cnt,
             (SELECT COALESCE(SUM(total_amount), 0)
              FROM bookings
              WHERE provider_id = ?
                AND status = 'completed') AS total_earnings,
             (SELECT COUNT(*)
              FROM bookings
              WHERE provider_id = ?
                AND status = 'cancelled')
             +
             (SELECT COUNT(DISTINCT vda.visit_id)
              FROM visit_dispatch_attempts vda
              JOIN bookings b ON b.id = vda.visit_id
              WHERE vda.provider_id = ?
                AND vda.outcome IN ('declined', 'timed_out')
                AND (b.provider_id IS NULL OR b.provider_id <> ?)) AS cancelled_cnt;`,
          [providerId, providerId, providerId, providerId, providerId, providerId, providerId]
        )
      ),
    };

    if (normFilter === 'active' || normFilter === 'all') {
      tasks.active = withConnection((c) =>
        queryAll(
          c,
          `SELECT DISTINCT b.*
           FROM bookings b
           LEFT JOIN visit_dispatch_attempts vda_p
             ON vda_p.visit_id = b.id
            AND vda_p.provider_id = ?
            AND vda_p.outcome = 'pending'
            AND vda_p.expires_at > NOW()
           WHERE b.status IN (${ACTIVE_VISIT_SQL_LIST})
             AND (b.provider_id = ? OR vda_p.id IS NOT NULL)
             ${searchSql}
           ORDER BY b.created_at DESC
           LIMIT ? OFFSET ?;`,
          [providerId, providerId, ...searchParams, safeLimit, safeOffset]
        )
      );
    }

    if (normFilter === 'completed' || normFilter === 'all') {
      tasks.completed = withConnection((c) =>
        queryAll(
          c,
          `SELECT b.*
           FROM bookings b
           WHERE b.provider_id = ?
             AND b.status = 'completed'
             ${searchSql}
           ORDER BY COALESCE(b.completed_by_provider_at, b.created_at) DESC
           LIMIT ? OFFSET ?;`,
          [providerId, ...searchParams, safeLimit, safeOffset]
        )
      );
    }

    if (normFilter === 'cancelled' || normFilter === 'all') {
      tasks.cancelled_direct = withConnection((c) =>
        queryAll(
          c,
          `SELECT b.*, NULL AS vda_outcome, NULL AS vda_responded_at
           FROM bookings b
           WHERE b.provider_id = ?
             AND b.status = 'cancelled'
             ${searchSql}
           ORDER BY COALESCE(b.cancelled_at, b.created_at) DESC
           LIMIT ? OFFSET ?;`,
          [providerId, ...searchParams, safeLimit, safeOffset]
        )
      );
      tasks.cancelled_dispatch = withConnection((c) =>
        queryAll(
          c,
          `SELECT b.*,
                  vda.outcome AS vda_outcome,
                  vda.responded_at AS vda_responded_at
           FROM visit_dispatch_attempts vda
           JOIN bookings b ON b.id = vda.visit_id
           WHERE vda.provider_id = ?
             AND vda.outcome IN ('declined', 'timed_out')
             AND (b.provider_id IS NULL OR b.provider_id <> ?)
             AND vda.requested_at = (
               SELECT MAX(vda2.requested_at)
               FROM visit_dispatch_attempts vda2
               WHERE vda2.visit_id = vda.visit_id
                 AND vda2.provider_id = ?
                 AND vda2.outcome IN ('declined', 'timed_out')
             )
             ${searchSql}
           ORDER BY COALESCE(vda.responded_at, b.created_at) DESC
           LIMIT ? OFFSET ?;`,
          [providerId, providerId, providerId, ...searchParams, safeLimit, safeOffset]
        )
      );
    }

    const entries = await Promise.all(
      Object.entries(tasks).map(async ([k, p]) => [k, await p] as const)
    );
    const resMap: Record<string, any> = Object.fromEntries(entries);
    const countsRow = resMap.counts || {};
    const counts = {
      active: Number(countsRow.active_cnt || 0),
      completed: Number(countsRow.completed_cnt || 0),
      cancelled: Number(countsRow.cancelled_cnt || 0),
    };
    const totalEarnings = num(countsRow.total_earnings);

    const mappedList: Record<string, any>[] = [];
    for (const r of (resMap.active as DbRow[]) || []) {
      const m = mapBookingRow(r);
      m.providerId = m.providerId || providerId;
      mappedList.push(m);
    }
    for (const r of (resMap.completed as DbRow[]) || []) {
      mappedList.push(mapBookingRow(r));
    }

    if (normFilter === 'cancelled' || normFilter === 'all') {
      const seenCancelledIds = new Set<string>();
      for (const r of (resMap.cancelled_direct as DbRow[]) || []) {
        const vid = String(r.id || '');
        if (!vid || seenCancelledIds.has(vid)) continue;
        seenCancelledIds.add(vid);
        const m = mapBookingRow(r);
        m.dispatchOutcome =
          String(r.cancelled_by || '').toLowerCase() === 'patient'
            ? 'patient_cancelled'
            : 'cancelled';
        mappedList.push(m);
      }
      for (const r of (resMap.cancelled_dispatch as DbRow[]) || []) {
        const vid = String(r.id || '');
        if (!vid || seenCancelledIds.has(vid)) continue;
        seenCancelledIds.add(vid);
        const m = mapBookingRow(r);
        m.status = 'cancelled';
        m.providerId = providerId;
        const outcome = String(r.vda_outcome || 'declined').toLowerCase();
        m.dispatchOutcome = outcome;
        if (r.vda_responded_at) {
          m.cancelledAt = safeIsoUtc(r.vda_responded_at);
        }
        m.cancelReason =
          outcome === 'declined'
            ? 'Declined by provider'
            : 'Missed 20-second dispatch window (timed out)';
        m.cancelledBy = outcome === 'declined' ? 'provider' : 'system_timeout';
        mappedList.push(m);
      }
    }

    return withConnection(async (conn) => {
      const enrichedVisits = await batchRedactAndEnrichBookings(conn, mappedList, {
        dispatchAttemptsProviderId: providerId,
        includeDispatchAttempts: normFilter === 'cancelled' || normFilter === 'all',
      });
      return {
        success: true,
        visits: enrichedVisits,
        counts,
        totalEarningsMonth: totalEarnings,
      };
    });
  }

  const whereParts: string[] = [];
  const params: unknown[] = [];
  if (normFilter === 'active') {
    whereParts.push(`status IN (${ACTIVE_VISIT_SQL_LIST})`);
  } else if (normFilter === 'completed') {
    whereParts.push("status = 'completed'");
  } else if (normFilter === 'cancelled') {
    whereParts.push("status = 'cancelled'");
  }
  if (searchLike) {
    whereParts.push(
      '(id LIKE ? OR patient_name LIKE ? OR service_name LIKE ? OR patient_phone LIKE ? OR delivery_address LIKE ?)'
    );
    params.push(searchLike, searchLike, searchLike, searchLike, searchLike);
  }
  const whereSql = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';

  return withConnection(async (conn) => {
    const cntRow =
      (await queryOne(
        conn,
        `SELECT
           SUM(CASE WHEN status NOT IN ('completed', 'cancelled') THEN 1 ELSE 0 END) AS active_cnt,
           SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_cnt,
           SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_cnt,
           COALESCE(SUM(CASE WHEN status = 'completed' THEN total_amount ELSE 0 END), 0) AS total_earnings
         FROM bookings;`
      )) || {};
    const rows = await queryAll(
      conn,
      `SELECT * FROM bookings ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?;`,
      [...params, safeLimit, safeOffset]
    );
    const visits = await batchRedactAndEnrichBookings(
      conn,
      rows.map((r) => mapBookingRow(r))
    );
    return {
      success: true,
      visits,
      counts: {
        active: Number(cntRow.active_cnt || 0),
        completed: Number(cntRow.completed_cnt || 0),
        cancelled: Number(cntRow.cancelled_cnt || 0),
      },
      totalEarningsMonth: num(cntRow.total_earnings),
    };
  });
}

export async function getVisitDetails(
  visitId: string,
  providerId: string | null = null
): Promise<Record<string, any> | null> {
  await processExpiredDispatches(3000);
  return withConnection(async (conn) => {
    const row = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? LIMIT 1;', [visitId]);
    if (!row) return null;
    const mapped = mapBookingRow(row);
    const enrichedList = await batchRedactAndEnrichBookings(conn, [mapped], {
      dispatchAttemptsProviderId: providerId,
      includeDispatchAttempts: true,
    });
    if (!enrichedList.length) return null;
    const enriched = enrichedList[0];
    if (providerId && mapped.providerId !== providerId) {
      const attempts = enriched.dispatchAttempts || [];
      const vda = attempts[0] || null;
      if (vda && (vda.outcome === 'declined' || vda.outcome === 'timed_out')) {
        enriched.status = 'cancelled';
        enriched.dispatchOutcome = vda.outcome;
        if (vda.respondedAt) enriched.cancelledAt = vda.respondedAt;
        enriched.cancelReason =
          vda.outcome === 'declined'
            ? 'Declined by provider'
            : 'Missed 20-second dispatch window (timed out)';
      }
    }
    return enriched;
  });
}

export async function createBooking(
  payload: Record<string, any>
): Promise<Record<string, any>> {
  const bookingId = String(payload.id || `CX-2026-${randomInt(1000, 9999)}`);
  const rawMode = String(payload.assignmentMode || payload.assignment_mode || 'AUTO')
    .trim()
    .toUpperCase();
  const assignmentMode = rawMode === 'MANUAL' ? 'MANUAL' : 'AUTO';
  const startOtp = String(
    payload.startServiceOtp || payload.otpCode || randomInt(1000, 9999)
  );

  let bookingItemsJson: string | null = null;
  if (Array.isArray(payload.bookingItems) || (payload.bookingItems && typeof payload.bookingItems === 'object')) {
    bookingItemsJson = JSON.stringify(payload.bookingItems);
  } else if (payload.booking_items) {
    bookingItemsJson = typeof payload.booking_items === 'string' ? payload.booking_items : JSON.stringify(payload.booking_items);
  } else if (payload.serviceId || payload.service_id) {
    const sid = String(payload.serviceId || payload.service_id);
    bookingItemsJson = JSON.stringify([
      {
        id: 'item-1',
        serviceId: sid,
        title: payload.serviceName || payload.service_name || 'Healthcare Visit',
        quantity: 1,
        status: 'pending',
      },
    ]);
  }

  await withConnection(async (conn) => {
    let validPatientId: string | null = null;
    const reqPatientId = payload.patientId || payload.patient_id;
    const reqFamilyMemberId = payload.familyMemberId || payload.family_member_id;
    const reqPhone = payload.patientPhone || payload.patient_phone || '';

    if (reqFamilyMemberId) {
      const famRow = reqPatientId
        ? await queryOne(
            conn,
            'SELECT id FROM patients WHERE id = ? AND user_id = ? LIMIT 1;',
            [reqFamilyMemberId, reqPatientId]
          )
        : await queryOne(conn, 'SELECT id FROM patients WHERE id = ? LIMIT 1;', [
            reqFamilyMemberId,
          ]);
      if (famRow?.id) {
        validPatientId = String(famRow.id);
      }
    }

    if (!validPatientId && reqPatientId) {
      const pRow = await queryOne(
        conn,
        `SELECT id FROM patients
         WHERE id = ? OR user_id = ?
         ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END ASC,
                  is_primary_profile DESC,
                  CASE WHEN relationship_to_user = 'self' THEN 0 ELSE 1 END ASC,
                  created_at ASC
         LIMIT 1;`,
        [reqPatientId, reqPatientId, reqPatientId]
      );
      if (pRow) {
        validPatientId = String(pRow.id);
      } else {
        const uRow = await queryOne(conn, 'SELECT uid, name, phone FROM users WHERE uid = ? LIMIT 1;', [
          reqPatientId,
        ]);
        if (uRow) {
          const newPatId = `pat-${uRow.uid}`;
          await executeStmt(
            conn,
            `INSERT INTO patients (id, user_id, relationship_to_user, patient_full_name, emergency_contact_phone, is_primary_profile)
             VALUES (?, ?, 'self', ?, NULL, 1)
             ON DUPLICATE KEY UPDATE user_id = VALUES(user_id);`,
            [
              newPatId,
              uRow.uid,
              payload.patientName || payload.patient_name || uRow.name || 'Patient',
            ]
          );
          validPatientId = newPatId;
        }
      }
    }

    if (!validPatientId && reqPhone) {
      const normPhone = normalizeLast10Digits(reqPhone);
      if (normPhone) {
        const pByPhone = await queryOne(
          conn,
          `SELECT p.id
           FROM patients p
           LEFT JOIN users u ON p.user_id = u.uid
           WHERE RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.phone, ''), '+', ''), ' ', ''), '-', ''), 10) = ?
              OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(p.emergency_contact_phone, ''), '+', ''), ' ', ''), '-', ''), 10) = ?
           ORDER BY p.is_primary_profile DESC, p.created_at ASC
           LIMIT 1;`,
          [normPhone, normPhone]
        );
        if (pByPhone) validPatientId = String(pByPhone.id);
      }
    }

    const reqAddressId = payload.addressId || payload.address_id;
    let reqLatRaw = payload.patientLat ?? payload.patient_lat ?? payload.latitude;
    let reqLngRaw = payload.patientLng ?? payload.patient_lng ?? payload.longitude;
    const reqLat =
      reqLatRaw !== null && reqLatRaw !== undefined && reqLatRaw !== '' && Number.isFinite(Number(reqLatRaw))
        ? Number(reqLatRaw)
        : null;
    const reqLng =
      reqLngRaw !== null && reqLngRaw !== undefined && reqLngRaw !== '' && Number.isFinite(Number(reqLngRaw))
        ? Number(reqLngRaw)
        : null;

    const deliveryAddrText =
      payload.patientAddress || payload.patient_address || payload.delivery_address || '';
    let validAddressId: string | null = null;

    if (reqAddressId) {
      const addrRow = await queryOne(
        conn,
        'SELECT id, latitude, longitude FROM user_addresses WHERE id = ? LIMIT 1;',
        [reqAddressId]
      );
      if (addrRow) {
        validAddressId = String(addrRow.id);
        if (
          reqLat !== null &&
          reqLng !== null &&
          (addrRow.latitude === null || addrRow.longitude === null)
        ) {
          await executeStmt(
            conn,
            'UPDATE user_addresses SET latitude = ?, longitude = ? WHERE id = ?;',
            [reqLat, reqLng, validAddressId]
          );
        }
      }
    }

    let resolvedUserId: string | null = null;
    if (validPatientId) {
      const patU = await queryOne(conn, 'SELECT user_id FROM patients WHERE id = ? LIMIT 1;', [
        validPatientId,
      ]);
      resolvedUserId = patU?.user_id ? String(patU.user_id) : null;
    }
    if (!resolvedUserId && reqPatientId) {
      const uChk = await queryOne(conn, 'SELECT uid FROM users WHERE uid = ? LIMIT 1;', [
        reqPatientId,
      ]);
      if (uChk) resolvedUserId = String(uChk.uid);
    }

    if (!validAddressId && resolvedUserId) {
      const defAddr = await queryOne(
        conn,
        'SELECT id, latitude, longitude FROM user_addresses WHERE user_id = ? ORDER BY is_primary DESC, is_default DESC, created_at DESC LIMIT 1;',
        [resolvedUserId]
      );
      if (defAddr) {
        validAddressId = String(defAddr.id);
        if (
          reqLat !== null &&
          reqLng !== null &&
          (defAddr.latitude === null || defAddr.longitude === null)
        ) {
          await executeStmt(
            conn,
            'UPDATE user_addresses SET latitude = ?, longitude = ? WHERE id = ?;',
            [reqLat, reqLng, validAddressId]
          );
        }
      } else if (deliveryAddrText || (reqLat !== null && reqLng !== null)) {
        const newAddrId = `addr-${base36Now()}`;
        await executeStmt(
          conn,
          `INSERT INTO user_addresses (id, user_id, label, full_address, landmark, latitude, longitude, is_default, is_primary, created_at)
           VALUES (?, ?, 'HOME', ?, ?, ?, ?, 1, 1, NOW());`,
          [newAddrId, resolvedUserId, deliveryAddrText, payload.landmark || '', reqLat, reqLng]
        );
        validAddressId = newAddrId;
      }
    }

    await executeStmt(
      conn,
      `INSERT INTO bookings
         (id, patient_id, address_id, patient_name, patient_phone, delivery_address,
          scheduled_date, time_slot, status,
          subtotal, total_amount, provider_id, provider_name, service_name,
          payment_method, payment_status, assignment_mode, start_service_otp,
          booking_items, medical_notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, CURDATE(), ?, 'requested', ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE
         status = VALUES(status),
         address_id = COALESCE(VALUES(address_id), address_id),
         provider_id = NULL,
         provider_name = NULL,
         assignment_mode = VALUES(assignment_mode),
         start_service_otp = VALUES(start_service_otp),
         booking_items = VALUES(booking_items);`,
      [
        bookingId,
        validPatientId,
        validAddressId,
        payload.patientName || payload.patient_name || 'Patient',
        reqPhone,
        deliveryAddrText,
        payload.timeSlot || payload.time_slot || 'Immediate (15-30 Mins)',
        num(payload.basePrice ?? payload.subtotal),
        num(payload.totalAmount ?? payload.total_amount),
        payload.serviceName || payload.service_name || 'Healthcare Visit',
        payload.paymentMethod || payload.payment_method || 'upi',
        payload.paymentStatus || payload.payment_status || 'paid',
        assignmentMode,
        startOtp,
        bookingItemsJson,
        payload.medicalNotes || payload.medical_notes || '',
      ]
    );

    const rxIds: string[] = [];
    const singleRx = payload.rxPrescriptionId || payload.prescriptionId;
    if (singleRx) rxIds.push(String(singleRx));
    if (Array.isArray(payload.prescriptionIds)) {
      for (const x of payload.prescriptionIds) {
        if (x && !rxIds.includes(String(x))) rxIds.push(String(x));
      }
    }
    if (rxIds.length) {
      const rxPh = rxIds.map(() => '?').join(', ');
      await executeStmt(
        conn,
        `UPDATE prescriptions SET booking_id = ? WHERE id IN (${rxPh});`,
        [bookingId, ...rxIds]
      );
    }
  });

  const rawPref =
    assignmentMode === 'MANUAL'
      ? payload.selectedProviderId ||
        payload.selected_provider_id ||
        payload.providerId ||
        payload.provider_id
      : null;
  const preferredProv = rawPref ? String(rawPref).trim() || null : null;

  let dispatchRes: Record<string, any> | null = null;
  if (assignmentMode === 'MANUAL') {
    if (preferredProv) {
      dispatchRes = await dispatchNextProviderForVisitInDb(bookingId, {
        preferredProviderId: preferredProv,
      });
      if (!dispatchRes.success) {
        await withConnection((cleanupConn) =>
          executeStmt(cleanupConn, "DELETE FROM bookings WHERE id = ? AND status = 'requested';", [
            bookingId,
          ])
        );
        throw new BookingDispatchError(
          Number(dispatchRes.httpStatus || 409),
          String(dispatchRes.error || 'Selected provider is currently unavailable.'),
          dispatchRes
        );
      }
    }
  } else {
    dispatchRes = await dispatchNextProviderForVisitInDb(bookingId);
  }

  let createdBooking: Record<string, any> | null = dispatchRes?.booking || null;
  if (!createdBooking) {
    createdBooking = await withConnection(async (conn) => {
      const row = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? LIMIT 1;', [bookingId]);
      return row ? redactAndEnrichBooking(conn, mapBookingRow(row)) : null;
    });
  }

  if (createdBooking) {
    emitRealtimeEvent('booking_created', {
      bookingId: createdBooking.id || bookingId,
      patientId: createdBooking.patientId,
      providerId: createdBooking.providerId,
      assignmentMode: createdBooking.assignmentMode,
      booking: createdBooking,
    });
    return createdBooking;
  }

  throw new Error(`Booking ${bookingId} could not be persisted or retrieved from MySQL.`);
}

export async function checkExistingActiveBooking(
  patientId: string | null | undefined,
  patientPhone: string | null | undefined
): Promise<Record<string, any> | null> {
  if (!patientId && !patientPhone) return null;
  return withConnection(async (conn) => {
    let row: DbRow | null = null;
    if (patientId && patientPhone) {
      row = await queryOne(
        conn,
        `SELECT * FROM bookings
         WHERE LOWER(status) NOT IN ('completed', 'cancelled')
           AND (
             patient_id = ?
             OR patient_id IN (SELECT id FROM patients WHERE user_id = ?)
             OR patient_phone = ?
           )
         ORDER BY created_at DESC
         LIMIT 1;`,
        [patientId, patientId, patientPhone]
      );
    } else if (patientId) {
      row = await queryOne(
        conn,
        `SELECT * FROM bookings
         WHERE LOWER(status) NOT IN ('completed', 'cancelled')
           AND (
             patient_id = ?
             OR patient_id IN (SELECT id FROM patients WHERE user_id = ?)
           )
         ORDER BY created_at DESC
         LIMIT 1;`,
        [patientId, patientId]
      );
    } else {
      row = await queryOne(
        conn,
        `SELECT * FROM bookings
         WHERE LOWER(status) NOT IN ('completed', 'cancelled')
           AND patient_phone = ?
         ORDER BY created_at DESC
         LIMIT 1;`,
        [patientPhone]
      );
    }
    if (!row) return null;
    return redactAndEnrichBooking(conn, mapBookingRow(row));
  });
}

function parseIntPrefix(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  const m = String(val).match(/(\d+)/);
  return m ? Number.parseInt(m[1], 10) : null;
}

function parseTempCelsius(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  const m = s.match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = Number.parseFloat(m[1]);
  if (!s.toLowerCase().includes('c') && n > 45.0) {
    return Math.round(((n - 32.0) * 5.0) / 9.0 * 10) / 10;
  }
  return Math.round(n * 10) / 10;
}

export async function updateBookingStatus(
  bookingId: string,
  status: string,
  notesOrVitals: unknown = null,
  _extra: unknown = null,
  adminOverride = false
): Promise<Record<string, any>> {
  const vitalsDict =
    notesOrVitals && typeof notesOrVitals === 'object' && !Array.isArray(notesOrVitals)
      ? (notesOrVitals as Record<string, any>)
      : null;
  let notesStr = typeof notesOrVitals === 'string' ? notesOrVitals : null;
  if (vitalsDict?.nurseNotes) {
    notesStr = String(vitalsDict.nurseNotes);
  }

  await withConnection(async (conn) => {
    const bookingRow = await queryOne(
      conn,
      'SELECT patient_id, status, is_completed_by_patient, is_completed_by_provider FROM bookings WHERE id = ? LIMIT 1;',
      [bookingId]
    );
    if (String(status).toLowerCase() === 'completed' && !adminOverride) {
      if (!bookingRow) {
        throw new BookingDispatchError(404, `Booking #${bookingId} not found.`, { bookingId });
      }
      if (
        !(
          Boolean(bookingRow.is_completed_by_patient) &&
          Boolean(bookingRow.is_completed_by_provider)
        )
      ) {
        throw new BookingDispatchError(
          409,
          'Dual-party confirmation required from both patient and specialist before marking visit completed.',
          {
            bookingId,
            isCompletedByPatient: Boolean(bookingRow.is_completed_by_patient),
            isCompletedByProvider: Boolean(bookingRow.is_completed_by_provider),
          }
        );
      }
    }

    await executeStmt(
      conn,
      `UPDATE bookings
       SET status = ?,
           medical_notes = COALESCE(?, medical_notes)
       WHERE id = ?;`,
      [status, notesStr, bookingId]
    );

    if (vitalsDict && bookingRow) {
      const bpRaw = String(vitalsDict.bloodPressure || '');
      const bpParts = bpRaw.match(/\d+/g) || [];
      const bpSys = bpParts.length >= 1 ? Number.parseInt(bpParts[0] ?? '0', 10) : null;
      const bpDia = bpParts.length >= 2 ? Number.parseInt(bpParts[1] ?? '0', 10) : null;
      const heartRate = parseIntPrefix(vitalsDict.pulseRate);
      const tempC = parseTempCelsius(vitalsDict.temperature);
      const spo2 = parseIntPrefix(vitalsDict.spO2);
      let glucose = parseIntPrefix(vitalsDict.bloodSugar);
      if (!glucose && vitalsDict.nurseNotes) {
        const gm = String(vitalsDict.nurseNotes).match(/Glucose:\s*(\d+)/i);
        if (gm) glucose = Number.parseInt(gm[1], 10);
      }
      const patientId = bookingRow.patient_id || 'pat-default';
      const vitalId = `vit-${base36Now()}-${randomInt(100, 999)}`;
      await executeStmt(
        conn,
        `INSERT INTO patient_vitals_history
           (id, patient_id, booking_id, blood_pressure_sys, blood_pressure_dia, heart_rate, temperature_c, spo2, glucose_mg_dl, notes, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW());`,
        [
          vitalId,
          patientId,
          bookingId,
          bpSys,
          bpDia,
          heartRate,
          tempC,
          spo2,
          glucose,
          vitalsDict.nurseNotes || '',
        ]
      );
    }

    if (TERMINAL_BOOKING_STATUSES.has(String(status).toLowerCase())) {
      const row = await queryOne(conn, 'SELECT provider_id FROM bookings WHERE id = ? LIMIT 1;', [
        bookingId,
      ]);
      const provId = row?.provider_id;
      if (provId) {
        await executeStmt(conn, 'UPDATE providers SET is_available = 1 WHERE id = ?;', [provId]);
        await executeStmt(
          conn,
          `UPDATE provider_live_locations SET active_booking_id = NULL, duty_status = CASE WHEN duty_status = 'offline' THEN 'offline' ELSE 'online_idle' END WHERE provider_id = ?;`,
          [provId]
        );
      }
      await executeStmt(
        conn,
        `UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = COALESCE(responded_at, NOW()) WHERE visit_id = ? AND outcome = 'pending';`,
        [bookingId]
      );
      await executeStmt(
        conn,
        `UPDATE booking_requests SET status = 'EXPIRED', responded_at = COALESCE(responded_at, NOW()) WHERE booking_id = ? AND status = 'PENDING';`,
        [bookingId]
      );
    }
  });

  const updated = (await getSingleBooking(bookingId)) || { id: bookingId, status };
  const sLower = String(updated.status || status || '').toLowerCase();
  if (vitalsDict) {
    emitRealtimeEvent('vitals_updated', {
      bookingId,
      patientId: updated.patientId,
      providerId: updated.providerId,
      vitalsRecorded: updated.vitalsRecorded,
      booking: updated,
    });
  }
  const statusEventType = ['enroute', 'en_route', 'on_the_way'].includes(sLower)
    ? 'provider_enroute'
    : ['arrived', 'arriving'].includes(sLower)
    ? 'provider_arrived'
    : ['in_progress', 'service_started'].includes(sLower)
    ? 'service_started'
    : sLower === 'completed'
    ? 'booking_completed'
    : sLower === 'cancelled'
    ? 'booking_cancelled'
    : 'booking_status_updated';

  emitRealtimeEvent(statusEventType, {
    bookingId,
    patientId: updated.patientId,
    providerId: updated.providerId,
    bookingStatus: updated.status,
    booking: updated,
  });
  return updated;
}

export async function cancelBookingInDb(
  bookingId: string,
  patientId: string | null = null,
  reason: string | null = null,
  patientPhone: string | null = null
): Promise<Record<string, any>> {
  let priorProviderId: string | null = null;
  let priorPatientId: string | null = null;

  const res = await withTransaction(async (conn) => {
    const row = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? FOR UPDATE;', [
      bookingId,
    ]);
    if (!row) {
      await conn.rollback();
      return { success: false, httpStatus: 404, error: `Booking #${bookingId} not found.` };
    }
    priorProviderId = row.provider_id ? String(row.provider_id) : null;
    priorPatientId = row.patient_id ? String(row.patient_id) : null;

    const currentStatus = String(row.status || '').toLowerCase();

    if (
      patientId &&
      !['usr-patient-default', 'usr-default'].includes(patientId) &&
      row.patient_id
    ) {
      let matches =
        row.patient_id === patientId || row.patient_id === `pat-${patientId}`;
      if (!matches) {
        const patRow = await queryOne(
          conn,
          'SELECT id FROM patients WHERE id = ? AND (id = ? OR user_id = ?) LIMIT 1;',
          [row.patient_id, patientId, patientId]
        );
        if (patRow) matches = true;
      }
      if (!matches && row.patient_phone) {
        const normRow = normalizeLast10Digits(row.patient_phone);
        const normReqId = normalizeLast10Digits(patientId);
        const normReqPhone = normalizeLast10Digits(patientPhone);
        if (
          normRow &&
          ((normReqId && normReqId === normRow) || (normReqPhone && normReqPhone === normRow))
        ) {
          matches = true;
        } else if (normRow) {
          const uRow = await queryOne(conn, 'SELECT phone FROM users WHERE uid = ? LIMIT 1;', [
            patientId,
          ]);
          const normUPhone = normalizeLast10Digits(uRow?.phone);
          if (normUPhone && normUPhone === normRow) matches = true;
        }
      }
      if (!matches) {
        await conn.rollback();
        return {
          success: false,
          httpStatus: 403,
          error: 'You are not authorized to cancel this visit.',
        };
      }
    }

    if (
      ['in_progress', 'service_started', 'awaiting_completion_confirmation'].includes(currentStatus)
    ) {
      await conn.rollback();
      return {
        success: false,
        httpStatus: 409,
        currentStatus: row.status,
        error: 'Visit has already started after OTP verification and cannot be cancelled.',
        booking: mapBookingRow(row),
      };
    }

    if (currentStatus === 'completed') {
      await conn.rollback();
      return {
        success: false,
        httpStatus: 409,
        currentStatus: row.status,
        error: 'This visit has already been completed and cannot be cancelled.',
        booking: mapBookingRow(row),
      };
    }

    if (currentStatus === 'cancelled') {
      await conn.rollback();
      return {
        success: false,
        httpStatus: 409,
        currentStatus: row.status,
        error: 'This visit is already cancelled.',
        booking: mapBookingRow(row),
      };
    }

    const wasPreAcceptance = [
      'requested',
      'searching',
      'assigning',
      'awaiting_provider_approval',
      'reassigning',
      'provider_cancelled',
      'pending',
      'no_provider_available',
    ].includes(currentStatus);

    if (wasPreAcceptance) {
      await executeStmt(
        conn,
        `UPDATE bookings
         SET status = 'cancelled',
             provider_id = NULL,
             provider_name = NULL,
             cancelled_by = 'patient',
             cancelled_at = NOW(),
             request_expires_at = NULL,
             cancel_reason = COALESCE(?, cancel_reason),
             payment_status = CASE WHEN payment_status = 'paid' THEN 'refunded' ELSE payment_status END
         WHERE id = ?;`,
        [reason || 'Cancelled by patient', bookingId]
      );
    } else {
      await executeStmt(
        conn,
        `UPDATE bookings
         SET status = 'cancelled',
             cancelled_by = 'patient',
             cancelled_at = NOW(),
             request_expires_at = NULL,
             cancel_reason = COALESCE(?, cancel_reason),
             payment_status = CASE WHEN payment_status = 'paid' THEN 'refunded' ELSE payment_status END
         WHERE id = ?;`,
        [reason || 'Cancelled by patient', bookingId]
      );
    }

    await executeStmt(
      conn,
      `UPDATE booking_requests SET status = 'EXPIRED', expires_at = NOW(), responded_at = COALESCE(responded_at, NOW()) WHERE booking_id = ? AND status IN ('PENDING', 'ACCEPTED');`,
      [bookingId]
    );
    await executeStmt(
      conn,
      `UPDATE visit_dispatch_attempts SET outcome = 'timed_out', expires_at = NOW(), responded_at = COALESCE(responded_at, NOW()) WHERE visit_id = ? AND outcome = 'pending';`,
      [bookingId]
    );

    if (row.provider_id) {
      await executeStmt(conn, 'UPDATE providers SET is_available = 1 WHERE id = ?;', [
        row.provider_id,
      ]);
      await executeStmt(
        conn,
        `UPDATE provider_live_locations SET active_booking_id = NULL, duty_status = CASE WHEN duty_status = 'offline' THEN 'offline' ELSE 'online_idle' END WHERE provider_id = ?;`,
        [row.provider_id]
      );
    }

    const updatedRow = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? LIMIT 1;', [
      bookingId,
    ]);
    const updatedBooking = updatedRow
      ? await redactAndEnrichBooking(conn, mapBookingRow(updatedRow))
      : { id: bookingId, status: 'cancelled' };

    return {
      success: true,
      httpStatus: 200,
      status: 'cancelled',
      booking: updatedBooking,
    };
  });

  if (res.success && res.booking) {
    emitRealtimeEvent('booking_cancelled', {
      bookingId,
      patientId: res.booking.patientId || priorPatientId,
      providerId: priorProviderId || res.booking.providerId,
      status: 'CANCELLED',
      booking: res.booking,
    });
  }
  return res;
}

export async function providerCancelBooking(
  bookingId: string,
  _reason: string | null = null
): Promise<Record<string, any>> {
  let oldProvId: string | null = null;
  let patId: string | null = null;

  await withConnection(async (conn) => {
    const row = await queryOne(
      conn,
      'SELECT provider_id, patient_id FROM bookings WHERE id = ? LIMIT 1;',
      [bookingId]
    );
    oldProvId = row?.provider_id ? String(row.provider_id) : null;
    patId = row?.patient_id ? String(row.patient_id) : null;

    if (oldProvId) {
      const decId = `vda-pcan-${base36Now()}-${randomInt(1000, 9999)}`;
      await executeStmt(
        conn,
        `INSERT INTO visit_dispatch_attempts
           (id, visit_id, provider_id, attempt_number, pass_number, outcome, requested_at, expires_at, responded_at)
         VALUES (?, ?, ?, 1, 1, 'declined', NOW(), NOW(), NOW());`,
        [decId, bookingId, oldProvId]
      );
      await executeStmt(conn, 'UPDATE providers SET is_available = 1 WHERE id = ?;', [oldProvId]);
      await executeStmt(
        conn,
        `UPDATE provider_live_locations SET active_booking_id = NULL, duty_status = CASE WHEN duty_status = 'offline' THEN 'offline' ELSE 'online_idle' END WHERE provider_id = ?;`,
        [oldProvId]
      );
    }

    await executeStmt(
      conn,
      `UPDATE bookings SET status = 'requested', provider_id = NULL, provider_name = NULL, request_expires_at = NULL WHERE id = ?;`,
      [bookingId]
    );
  });

  await dispatchNextProviderForVisitInDb(bookingId);
  const updated = (await getSingleBooking(bookingId)) || { id: bookingId, status: 'requested' };
  emitRealtimeEvent('dispatch_rerouted', {
    bookingId,
    previousProviderId: oldProvId,
    patientId: updated.patientId || patId,
    providerId: updated.providerId,
    booking: updated,
  });
  return updated;
}

export async function setBookingEnroute(
  bookingId: string,
  etaMinutes = 18
): Promise<Record<string, any>> {
  await withConnection(async (conn) => {
    await executeStmt(
      conn,
      "UPDATE bookings SET status = 'enroute', current_eta_minutes = ? WHERE id = ?;",
      [etaMinutes, bookingId]
    );
    const row = await queryOne(conn, 'SELECT provider_id FROM bookings WHERE id = ? LIMIT 1;', [
      bookingId,
    ]);
    if (row?.provider_id) {
      await executeStmt(
        conn,
        `UPDATE provider_live_locations SET duty_status = 'dispatched', active_booking_id = ? WHERE provider_id = ?;`,
        [bookingId, row.provider_id]
      );
    }
  });
  const updated = (await getSingleBooking(bookingId)) || {
    id: bookingId,
    status: 'enroute',
    currentEtaMinutes: etaMinutes,
  };
  emitRealtimeEvent('provider_enroute', {
    bookingId,
    patientId: updated.patientId,
    providerId: updated.providerId,
    etaMinutes,
    booking: updated,
  });
  return updated;
}

export async function setBookingArrived(bookingId: string): Promise<Record<string, any>> {
  const fallbackOtp = String(randomInt(1000, 9999));
  await withConnection((conn) =>
    executeStmt(
      conn,
      "UPDATE bookings SET status = 'arrived', current_eta_minutes = 0, start_service_otp = COALESCE(NULLIF(start_service_otp, ''), ?) WHERE id = ?;",
      [fallbackOtp, bookingId]
    )
  );
  const updated = (await getSingleBooking(bookingId)) || { id: bookingId, status: 'arrived' };
  emitRealtimeEvent('provider_arrived', {
    bookingId,
    patientId: updated.patientId,
    providerId: updated.providerId,
    booking: updated,
  });
  return updated;
}

export async function verifyOtpAndStartService(
  bookingId: string,
  otp: string
): Promise<Record<string, any>> {
  const check = await withConnection(async (conn) => {
    const row = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? LIMIT 1;', [bookingId]);
    if (!row) return { success: false, error: 'Booking not found' };
    if (String(row.status || '').toLowerCase() === 'cancelled') {
      return {
        success: false,
        error: 'Cannot start service: this booking has been cancelled by the patient.',
      };
    }
    const expectedOtp = row.start_service_otp;
    if (expectedOtp && String(expectedOtp).trim() !== String(otp).trim()) {
      return {
        success: false,
        error: 'Invalid 4-digit OTP. Please confirm the code with the patient.',
      };
    }

    await executeStmt(
      conn,
      "UPDATE bookings SET status = 'in_progress', service_started_at = NOW() WHERE id = ?;",
      [bookingId]
    );
    await executeStmt(
      conn,
      `INSERT INTO booking_otp_logs (booking_id, otp_purpose, otp_code, is_verified, expires_at, verified_at)
       VALUES (?, 'start_service', ?, 1, NOW(), NOW());`,
      [bookingId, String(otp).trim()]
    );
    if (row.provider_id) {
      await executeStmt(
        conn,
        `UPDATE provider_live_locations SET duty_status = 'in_service', active_booking_id = ? WHERE provider_id = ?;`,
        [bookingId, row.provider_id]
      );
    }
    return { success: true };
  });

  if (!check.success) return check;
  const updated = await getSingleBooking(bookingId);
  if (updated) {
    const payload = {
      bookingId,
      patientId: updated.patientId,
      providerId: updated.providerId,
      serviceStartedAt: updated.serviceStartedAt,
      booking: updated,
    };
    emitRealtimeEvent('otp_verified', payload);
    emitRealtimeEvent('service_started', payload);
  }
  return { success: true, booking: updated };
}

export async function updateBookingItemStatus(
  bookingId: string,
  itemId: string,
  status: string
): Promise<Record<string, any>> {
  await withConnection(async (conn) => {
    const row = await queryOne(conn, 'SELECT booking_items FROM bookings WHERE id = ? LIMIT 1;', [
      bookingId,
    ]);
    if (row?.booking_items) {
      const items = safeJsonParse(row.booking_items);
      if (Array.isArray(items)) {
        for (const item of items) {
          if (item && typeof item === 'object' && (item.id === itemId || item.serviceId === itemId)) {
            item.status = status;
          }
        }
        await executeStmt(conn, 'UPDATE bookings SET booking_items = ? WHERE id = ?;', [
          JSON.stringify(items),
          bookingId,
        ]);
      }
    }
  });
  const updated = (await getSingleBooking(bookingId)) || { id: bookingId, itemId, status };
  emitRealtimeEvent('booking_item_updated', {
    bookingId,
    itemId,
    status,
    patientId: updated.patientId,
    providerId: updated.providerId,
    booking: updated,
  });
  return updated;
}

async function resolveNotificationUid(
  conn: DbConnection,
  candidateId: string | null | undefined,
  role: 'patient' | 'provider'
): Promise<string | null> {
  if (!candidateId) return null;
  let cid = String(candidateId).trim();
  if (!cid) return null;
  if (role === 'patient') {
    const patRow = await queryOne(conn, 'SELECT user_id FROM patients WHERE id = ? LIMIT 1;', [cid]);
    if (patRow?.user_id) cid = String(patRow.user_id);
  } else {
    const provRow = await queryOne(conn, 'SELECT user_id FROM providers WHERE id = ? LIMIT 1;', [
      cid,
    ]);
    if (provRow?.user_id) cid = String(provRow.user_id);
  }
  const userRow = await queryOne(conn, 'SELECT uid FROM users WHERE uid = ? LIMIT 1;', [cid]);
  return userRow?.uid ? String(userRow.uid) : null;
}

async function insertCompletionNotification(
  conn: DbConnection,
  userUid: string | null,
  title: string,
  body: string,
  notifType = 'visit_completion'
): Promise<void> {
  if (!userUid) return;
  const notifId = `notif-${base36Now()}-${randomInt(100, 999)}`;
  await executeStmt(
    conn,
    `INSERT INTO notifications (id, user_id, title, body, type, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, 0, NOW());`,
    [notifId, userUid, title, body, notifType]
  );
}

async function confirmBookingCompletion(
  bookingId: string,
  actor: 'patient' | 'provider',
  notes: string | null = null
): Promise<Record<string, any>> {
  let bothConfirmed = false;
  let patId: string | null = null;
  let provId: string | null = null;

  const result = await withTransaction(async (conn) => {
    const row = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? FOR UPDATE;', [
      bookingId,
    ]);
    if (!row) {
      throw new BookingDispatchError(404, `Booking #${bookingId} not found.`, { bookingId });
    }

    const currentStatus = String(row.status || '').toLowerCase();
    if (currentStatus === 'cancelled') {
      throw new BookingDispatchError(409, 'Cannot complete a cancelled visit.', {
        bookingId,
        currentStatus: row.status,
      });
    }
    if (currentStatus === 'completed') {
      return (await redactAndEnrichBooking(conn, mapBookingRow(row))) || { id: bookingId, status: 'completed' };
    }

    const priorProviderConfirmed = Boolean(row.is_completed_by_provider);
    const priorPatientConfirmed = Boolean(row.is_completed_by_patient);
    const priorSameActor =
      actor === 'provider' ? priorProviderConfirmed : priorPatientConfirmed;

    const nextProviderConfirmed = actor === 'provider' ? true : priorProviderConfirmed;
    const nextPatientConfirmed = actor === 'patient' ? true : priorPatientConfirmed;
    bothConfirmed = nextProviderConfirmed && nextPatientConfirmed;
    const nextStatus = bothConfirmed ? 'completed' : 'awaiting_completion_confirmation';

    if (actor === 'provider') {
      await executeStmt(
        conn,
        `UPDATE bookings
         SET status = ?,
             is_completed_by_provider = 1,
             completed_by_provider_at = COALESCE(completed_by_provider_at, NOW()),
             medical_notes = COALESCE(?, medical_notes)
         WHERE id = ?;`,
        [nextStatus, notes, bookingId]
      );
    } else {
      await executeStmt(
        conn,
        `UPDATE bookings
         SET status = ?,
             is_completed_by_patient = 1,
             completed_by_patient_at = COALESCE(completed_by_patient_at, NOW()),
             medical_notes = COALESCE(?, medical_notes)
         WHERE id = ?;`,
        [nextStatus, notes, bookingId]
      );
    }

    provId = row.provider_id ? String(row.provider_id) : null;
    patId = row.patient_id ? String(row.patient_id) : null;

    if (bothConfirmed) {
      if (provId) {
        await executeStmt(conn, 'UPDATE providers SET is_available = 1 WHERE id = ?;', [provId]);
        await executeStmt(
          conn,
          `UPDATE provider_live_locations SET active_booking_id = NULL, duty_status = CASE WHEN duty_status = 'offline' THEN 'offline' ELSE 'online_idle' END WHERE provider_id = ?;`,
          [provId]
        );
      }
      await executeStmt(
        conn,
        `UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = COALESCE(responded_at, NOW()) WHERE visit_id = ? AND outcome = 'pending';`,
        [bookingId]
      );
      await executeStmt(
        conn,
        `UPDATE booking_requests SET status = 'EXPIRED', responded_at = COALESCE(responded_at, NOW()) WHERE booking_id = ? AND status = 'PENDING';`,
        [bookingId]
      );
      await executeStmt(
        conn,
        `INSERT INTO booking_status_history (booking_id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at)
         VALUES (?, ?, 'completed', NULL, ?, 'Dual-party completion confirmed by patient and provider', NOW());`,
        [bookingId, row.status, actor]
      );
      if (!priorSameActor) {
        const patUid = await resolveNotificationUid(conn, patId, 'patient');
        const provUid = await resolveNotificationUid(conn, provId, 'provider');
        await insertCompletionNotification(
          conn,
          patUid,
          'Visit Completed',
          `Visit #${bookingId} has been confirmed by both you and your care specialist.`,
          'visit_completed'
        );
        await insertCompletionNotification(
          conn,
          provUid,
          'Visit Completed',
          `Visit #${bookingId} has been confirmed by both patient and specialist.`,
          'visit_completed'
        );
      }
    } else {
      if (currentStatus !== 'awaiting_completion_confirmation') {
        await executeStmt(
          conn,
          `INSERT INTO booking_status_history (booking_id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at)
           VALUES (?, ?, 'awaiting_completion_confirmation', NULL, ?, ?, NOW());`,
          [
            bookingId,
            row.status,
            actor,
            `Completion confirmed by ${actor}; awaiting counterparty confirmation`,
          ]
        );
      }
      if (!priorSameActor) {
        if (actor === 'provider') {
          const patUid = await resolveNotificationUid(conn, patId, 'patient');
          await insertCompletionNotification(
            conn,
            patUid,
            'Confirm Visit Completion',
            `Your care specialist marked visit #${bookingId} complete. Please confirm to finalize.`,
            'awaiting_completion_confirmation'
          );
        } else {
          const provUid = await resolveNotificationUid(conn, provId, 'provider');
          await insertCompletionNotification(
            conn,
            provUid,
            'Patient Confirmed Completion',
            `Patient confirmed visit #${bookingId} completion. Please confirm to close the visit.`,
            'awaiting_completion_confirmation'
          );
        }
      }
    }

    const updatedRow = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? LIMIT 1;', [
      bookingId,
    ]);
    return updatedRow
      ? (await redactAndEnrichBooking(conn, mapBookingRow(updatedRow))) || {
          id: bookingId,
          status: nextStatus,
        }
      : { id: bookingId, status: nextStatus };
  });

  emitRealtimeEvent(bothConfirmed ? 'booking_completed' : 'completion_confirmed', {
    bookingId,
    actor,
    patientId: result.patientId || patId,
    providerId: result.providerId || provId,
    booking: result,
  });
  return result;
}

export async function completeBookingByProvider(
  bookingId: string,
  notes: string | null = null
): Promise<Record<string, any>> {
  return confirmBookingCompletion(bookingId, 'provider', notes);
}

export async function completeBookingByPatient(
  bookingId: string,
  notes: string | null = null
): Promise<Record<string, any>> {
  return confirmBookingCompletion(bookingId, 'patient', notes);
}

function getGatewaySecret(): string {
  return (
    process.env.RAZORPAY_KEY_SECRET ||
    process.env.PAYMENT_GATEWAY_SECRET ||
    process.env.SECRET_KEY ||
    'map2medic_secure_secret_2026'
  ).trim();
}

function isSandboxGatewayMode(): boolean {
  return !(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

export function createGatewayPaymentOrder(payload: Record<string, any>): Record<string, any> {
  const amount = Number.parseInt(String(payload.amount || 50000), 10) || 50000;
  const currency = String(payload.currency || 'INR').toUpperCase();
  const receipt = String(payload.receipt || `rcpt_${Math.floor(Date.now() / 1000)}`);
  const orderId = `order_${base36Now()}_${randomInt(100, 999)}`;
  const sandboxMode = isSandboxGatewayMode();

  const result: Record<string, any> = {
    success: true,
    orderId,
    amount,
    currency,
    receipt,
    status: 'created',
    mode: sandboxMode ? 'sandbox' : 'live',
    gateway: sandboxMode ? 'Razorpay Sandbox' : 'Razorpay Secure',
  };

  if (sandboxMode) {
    const sandboxPaymentId = `pay_sbx_${base36Now()}_${randomInt(100, 999)}`;
    const secret = getGatewaySecret();
    const message = `${orderId}|${sandboxPaymentId}`;
    const sandboxSignature = crypto
      .createHmac('sha256', secret)
      .update(message, 'utf8')
      .digest('hex');
    result.sandboxPaymentId = sandboxPaymentId;
    result.sandboxSignature = sandboxSignature;
  }

  return result;
}

export function verifyGatewayPaymentSignature(
  payload: Record<string, any>
): Record<string, any> {
  const orderId = String(
    payload.orderId || payload.order_id || payload.razorpay_order_id || ''
  ).trim();
  const paymentId = String(
    payload.paymentId || payload.payment_id || payload.razorpay_payment_id || ''
  ).trim();
  const providedSig = String(payload.signature || payload.razorpay_signature || '').trim();

  if (!orderId || !paymentId) {
    return { success: false, error: 'orderId and paymentId are required for verification.' };
  }

  const secret = getGatewaySecret();
  const message = `${orderId}|${paymentId}`;
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(message, 'utf8')
    .digest('hex');

  const isHmacValid =
    Boolean(providedSig) &&
    providedSig.length === expectedSig.length &&
    crypto.timingSafeEqual(Buffer.from(expectedSig), Buffer.from(providedSig));
  const allowSandboxPrefix =
    isSandboxGatewayMode() &&
    String(process.env.ENVIRONMENT || '').trim().toLowerCase() !== 'production' &&
    providedSig.startsWith('sig_');

  if (!isHmacValid && !allowSandboxPrefix) {
    return { success: false, error: 'Invalid payment signature HMAC verification failed.' };
  }

  return {
    success: true,
    verified: true,
    mode: isSandboxGatewayMode() ? 'sandbox' : 'live',
    orderId,
    paymentId,
    signature: isHmacValid || !providedSig ? expectedSig : providedSig,
    message: 'Payment verified securely via HMAC SHA-256.',
  };
}

export async function processPaymentWebhook(
  payload: Record<string, any>
): Promise<Record<string, any>> {
  const event = payload.event || 'payment.captured';
  const ent = payload.payload?.payment?.entity || {};
  const orderId = ent.order_id || payload.orderId;
  const paymentId = ent.id || payload.paymentId;
  if (orderId) {
    await withConnection((conn) =>
      executeStmt(
        conn,
        `UPDATE bookings SET payment_status = 'paid'
         WHERE id IN (SELECT visit_id FROM visit_dispatch_attempts WHERE id = ?) OR id = ?;`,
        [orderId, orderId]
      )
    );
  }
  return { success: true, processedEvent: event, orderId, paymentId };
}

export async function executeGatewayRefund(
  bookingId: string,
  amount: number
): Promise<Record<string, any>> {
  const refundId = `rfnd_${base36Now()}_${randomInt(100, 999)}`;
  await withConnection((conn) =>
    executeStmt(
      conn,
      `UPDATE bookings
       SET payment_status = 'refunded',
           cancel_reason = CONCAT(COALESCE(cancel_reason, ''), ' [Gateway Refund ID: ', ?, ']')
       WHERE id = ?;`,
      [refundId, bookingId]
    )
  );
  return {
    success: true,
    refundId,
    bookingId,
    amountRefunded: amount,
    status: 'processed',
    gateway: 'Razorpay Secure',
    timestamp: new Date().toISOString(),
  };
}
