import {
  ACCEPTANCE_WINDOW_SECONDS,
  ACTIVE_PROVIDER_BOOKING_STATUSES,
  PRE_ACCEPTANCE_REDACTION_STATUSES,
} from '../config.ts';
import {
  base36Now,
  calculateEtaMinutes,
  calculateHaversineDistance,
  randomInt,
} from '../algorithms.ts';
import {
  executeStmt,
  isMysqlDisconnectError,
  num,
  queryAll,
  queryOne,
  safeDateStr,
  safeIsoUtc,
  safeJsonParse,
  withConnection,
  withTransaction,
} from '../db.ts';
import type { DbConnection, DbRow } from '../db.ts';
import { emitRealtimeEvent } from '../realtime.ts';

export const ACTIVE_STATUS_SQL_LIST = ACTIVE_PROVIDER_BOOKING_STATUSES.map(
  (s) => `'${s}'`
).join(', ');

const OTP_VISIBLE_STATUSES = new Set([
  'accepted',
  'assigned',
  'confirmed',
  'enroute',
  'en_route',
  'on_the_way',
  'arrived',
  'arriving',
]);

export const PROVIDER_EXCLUSIVITY_SQL = `
  p.is_available = 1
  AND u.role = 'provider'
  AND COALESCE(u.account_status, 'active') = 'active'
  AND COALESCE(p.verification_status, 'pending_review') = 'approved'
  AND (p.license_expires_at IS NULL OR p.license_expires_at >= CURDATE())
  AND NOT EXISTS (
    SELECT 1 FROM provider_documents pd_rej
    WHERE pd_rej.provider_id = p.id
      AND pd_rej.status = 'rejected'
      AND NOT EXISTS (
        SELECT 1 FROM provider_documents pd_ok
        WHERE pd_ok.provider_id = p.id
          AND pd_ok.status = 'verified'
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM bookings b_act
    WHERE b_act.provider_id = p.id
      AND LOWER(b_act.status) IN (${ACTIVE_STATUS_SQL_LIST})
  )
  AND NOT EXISTS (
    SELECT 1 FROM visit_dispatch_attempts vda_act
    WHERE vda_act.provider_id = p.id
      AND vda_act.outcome = 'pending'
      AND vda_act.expires_at > NOW()
  )
  AND NOT EXISTS (
    SELECT 1 FROM booking_requests br_act
    WHERE br_act.provider_id = p.id
      AND br_act.status = 'PENDING'
      AND br_act.expires_at > NOW()
  )
`;

let lastSweepMs = 0;
let activeSweepPromise: Promise<void> | null = null;

export function mapBookingRow(b: DbRow): Record<string, any> {
  const subtotal = num(b.subtotal);
  const platformFee = num(b.platform_fee);
  const discount = num(b.discount);
  const totalAmount = num(b.total_amount);
  const statusLower = String(b.status || '').toLowerCase();
  const rawOtp = String(b.start_service_otp || '').trim() || null;
  const visibleOtp = OTP_VISIBLE_STATUSES.has(statusLower) ? rawOtp : null;

  return {
    id: b.id,
    patientId: b.patient_id,
    serviceId: b.service_id || '',
    serviceName: b.service_name || 'Healthcare Visit',
    category: b.category || 'clinical_procedures',
    serviceType: b.service_type || 'Home Visit',
    patientName: b.patient_name || 'Patient User',
    patientPhone: b.patient_phone || '',
    patientAddress: b.delivery_address || '',
    date: b.date || safeDateStr(b.scheduled_date, b.created_at),
    timeSlot: b.time_slot || 'Immediate',
    status: b.status,
    providerId: b.provider_id,
    providerName: b.provider_name,
    basePrice: subtotal,
    platformFee,
    discount,
    addons: [],
    totalAmount,
    providerPayout: Math.max(0, totalAmount - platformFee),
    paymentMethod: b.payment_method || 'upi',
    paymentStatus: b.payment_status || 'paid',
    medicalNotes: b.medical_notes || '',
    intakeIntent: b.intake_intent || '',
    careDuration: b.care_duration || '',
    assignmentMode: String(b.assignment_mode || 'AUTO').toUpperCase(),
    startServiceOtp: visibleOtp,
    otpCode: visibleOtp,
    start_otp: visibleOtp,
    visit_otp: visibleOtp,
    serviceStartedAt: safeIsoUtc(b.service_started_at),
    cancelledBy: b.cancelled_by ?? null,
    cancelledAt: safeIsoUtc(b.cancelled_at),
    cancelReason: b.cancel_reason ?? null,
    requestExpiresAt: safeIsoUtc(b.request_expires_at),
    currentEtaMinutes: Number.parseInt(String(b.current_eta_minutes ?? 15), 10) || 15,
    bookingItems: safeJsonParse(b.booking_items),
    vitalsRecorded: safeJsonParse(b.vitals_recorded),
    addressId: b.address_id ?? null,
    isCompletedByProvider: Boolean(b.is_completed_by_provider),
    completedByProviderAt: safeIsoUtc(b.completed_by_provider_at),
    isCompletedByPatient: Boolean(b.is_completed_by_patient),
    completedByPatientAt: safeIsoUtc(b.completed_by_patient_at),
    has_review: false,
    hasReview: false,
    review: null,
    createdAt: safeIsoUtc(b.created_at),
  };
}

export async function resolvePatientCoordinates(
  conn: DbConnection,
  bookingRow?: DbRow | null,
  addressId?: string | null,
  patientId?: string | null
): Promise<[number | null, number | null]> {
  const addrId = addressId || bookingRow?.address_id;
  if (addrId) {
    const row = await queryOne(
      conn,
      `SELECT latitude, longitude
       FROM user_addresses
       WHERE id = ? AND latitude IS NOT NULL AND longitude IS NOT NULL
       LIMIT 1;`,
      [addrId]
    );
    if (row) {
      return [Number(row.latitude), Number(row.longitude)];
    }
  }

  const patOrUser = patientId || bookingRow?.patient_id;
  if (patOrUser) {
    const row = await queryOne(
      conn,
      `SELECT ua.latitude, ua.longitude
       FROM user_addresses ua
       LEFT JOIN patients p ON ua.user_id = p.user_id
       WHERE (ua.user_id = ? OR p.id = ?)
         AND ua.latitude IS NOT NULL
         AND ua.longitude IS NOT NULL
       ORDER BY ua.is_primary DESC, ua.is_default DESC, ua.created_at DESC
       LIMIT 1;`,
      [patOrUser, patOrUser]
    );
    if (row) {
      return [Number(row.latitude), Number(row.longitude)];
    }
  }

  return [null, null];
}

function formatVitalsRow(vrow: DbRow): Record<string, any> {
  const sysVal = vrow.blood_pressure_sys;
  const diaVal = vrow.blood_pressure_dia;
  const bpStr =
    sysVal && diaVal
      ? `${sysVal}/${diaVal} mmHg`
      : sysVal
      ? `${sysVal} mmHg`
      : null;
  const hr = vrow.heart_rate;
  const tempC = vrow.temperature_c;
  const tempF =
    tempC !== null && tempC !== undefined
      ? Math.round((Number(tempC) * 9.0) / 5.0 + 32.0 * 10) / 10
      : null;
  const tempFComputed =
    tempC !== null && tempC !== undefined
      ? Math.round(((Number(tempC) * 9.0) / 5.0 + 32.0) * 10) / 10
      : null;
  void tempF;
  const spo2 = vrow.spo2;
  const glucose = vrow.glucose_mg_dl;
  return {
    bloodPressure: bpStr,
    pulseRate: hr !== null && hr !== undefined ? `${hr} bpm` : null,
    temperature: tempFComputed !== null ? `${tempFComputed} °F` : null,
    spO2: spo2 !== null && spo2 !== undefined ? `${spo2}%` : null,
    bloodSugar: glucose !== null && glucose !== undefined ? `${glucose} mg/dL` : null,
    nurseNotes: vrow.notes || '',
    recordedAt: safeIsoUtc(vrow.recorded_at),
  };
}

export async function batchRedactAndEnrichBookings(
  conn: DbConnection,
  mappedList: Record<string, any>[],
  options: {
    dispatchAttemptsProviderId?: string | null;
    includeDispatchAttempts?: boolean;
  } = {}
): Promise<Record<string, any>[]> {
  if (!mappedList.length) return [];

  const statusMessages: Record<string, string> = {
    accepted: 'Care specialist confirmed your visit and is preparing for departure.',
    assigned: 'Care specialist confirmed your visit and is preparing for departure.',
    enroute: 'Your care specialist is on the way to you.',
    en_route: 'Your care specialist is on the way to you.',
    on_the_way: 'Your care specialist is on the way to you.',
    arrived: 'Your care specialist has arrived at your doorstep.',
    arriving: 'Your care specialist has arrived at your doorstep.',
    in_progress: 'Clinical care is currently underway.',
    service_started: 'Clinical care is currently underway.',
    awaiting_completion_confirmation:
      'Awaiting confirmation from both patient and care specialist to finalize visit.',
    completed: 'Visit completed.',
    cancelled: 'Visit cancelled.',
  };

  const nonRedactedSet = new Set<string>();
  const needVitalsSet = new Set<string>();
  const providerIdSet = new Set<string>();
  const allVisitIdSet = new Set<string>();
  const addressIdSet = new Set<string>();
  const patientIdSet = new Set<string>();

  for (const m of mappedList) {
    if (!m) continue;
    const vid = String(m.id || '');
    if (vid) allVisitIdSet.add(vid);
    if (m.addressId) addressIdSet.add(String(m.addressId));
    if (m.patientId) patientIdSet.add(String(m.patientId));
    const statusLower = String(m.status || '').toLowerCase();
    if (!PRE_ACCEPTANCE_REDACTION_STATUSES.has(statusLower)) {
      if (vid) {
        nonRedactedSet.add(vid);
        if (!m.vitalsRecorded) needVitalsSet.add(vid);
      }
      const pid = m.providerId;
      if (pid && statusLower !== 'cancelled') {
        providerIdSet.add(String(pid));
      }
    }
  }

  const nonRedactedIds = Array.from(nonRedactedSet);
  const needVitalsIds = Array.from(needVitalsSet);
  const providerIds = Array.from(providerIdSet);
  const allVisitIds = Array.from(allVisitIdSet);
  const addressIds = Array.from(addressIdSet);
  const patientIds = Array.from(patientIdSet);

  const fetched: Record<string, DbRow[]> = {};
  const runSeq = async (key: string, fn: (c: DbConnection) => Promise<DbRow[]>) => {
    fetched[key] = await fn(conn);
  };

  if (addressIds.length) {
    const ph = addressIds.map(() => '?').join(', ');
    await runSeq('addresses', (c) =>
      queryAll(
        c,
        `SELECT id, latitude, longitude FROM user_addresses WHERE id IN (${ph}) AND latitude IS NOT NULL AND longitude IS NOT NULL;`,
        addressIds
      )
    );
  }

  if (patientIds.length) {
    const ph = patientIds.map(() => '?').join(', ');
    await runSeq('patient_meta', (c) =>
      queryAll(
        c,
        `SELECT id, user_id, relationship_to_user, is_primary_profile
         FROM patients
         WHERE id IN (${ph});`,
        patientIds
      )
    );
    await runSeq('patient_addresses', (c) =>
      queryAll(
        c,
        `SELECT p.id AS patient_id, ua.latitude, ua.longitude
         FROM patients p
         JOIN user_addresses ua ON ua.user_id = p.user_id
         WHERE p.id IN (${ph}) AND ua.latitude IS NOT NULL AND ua.longitude IS NOT NULL
         ORDER BY ua.is_primary DESC, ua.is_default DESC, ua.created_at DESC;`,
        patientIds
      )
    );
  }

  if (needVitalsIds.length) {
    const ph = needVitalsIds.map(() => '?').join(', ');
    await runSeq('vitals', (c) =>
      queryAll(
        c,
        `SELECT booking_id, blood_pressure_sys, blood_pressure_dia, heart_rate, temperature_c, spo2, glucose_mg_dl, notes, recorded_at
         FROM patient_vitals_history
         WHERE booking_id IN (${ph})
         ORDER BY recorded_at DESC;`,
        needVitalsIds
      )
    );
  }

  if (nonRedactedIds.length) {
    const ph = nonRedactedIds.map(() => '?').join(', ');
    await runSeq('otp', (c) =>
      queryAll(
        c,
        `SELECT booking_id, otp_purpose, is_verified, verified_at
         FROM booking_otp_logs
         WHERE booking_id IN (${ph}) AND is_verified = 1
         ORDER BY verified_at DESC;`,
        nonRedactedIds
      )
    );
  }

  if (providerIds.length) {
    const ph = providerIds.map(() => '?').join(', ');
    await runSeq('providers', (c) =>
      queryAll(
        c,
        `SELECT p.id, p.title, p.avatar, p.experience_years,
                u.name, u.phone,
                pp.qualifications, pp.profession,
                loc.latitude, loc.longitude
         FROM providers p
         LEFT JOIN users u ON p.user_id = u.uid
         LEFT JOIN provider_profiles pp ON pp.user_id = p.user_id
         LEFT JOIN provider_live_locations loc ON loc.provider_id = p.id
         WHERE p.id IN (${ph});`,
        providerIds
      )
    );
    await runSeq('skills', (c) =>
      queryAll(
        c,
        `SELECT ps.provider_id, cs.skill_name
         FROM provider_skills ps
         JOIN clinical_skills cs ON ps.skill_id = cs.id
         WHERE ps.provider_id IN (${ph}) AND ps.is_verified = 1;`,
        providerIds
      )
    );
    await runSeq('reviews', (c) =>
      queryAll(
        c,
        `SELECT p.id AS provider_id,
                COALESCE(
                  (SELECT ROUND(AVG(vr.rating), 2) FROM visit_reviews vr WHERE vr.provider_id = p.id),
                  p.average_rating,
                  (SELECT ROUND(AVG(r.rating), 2) FROM reviews r JOIN bookings b2 ON r.booking_id = b2.id WHERE b2.provider_id = p.id)
                ) AS avg_rating,
                GREATEST(
                  COALESCE(p.total_reviews, 0),
                  (SELECT COUNT(*) FROM visit_reviews vr WHERE vr.provider_id = p.id),
                  (SELECT COUNT(*) FROM reviews r JOIN bookings b2 ON r.booking_id = b2.id WHERE b2.provider_id = p.id)
                ) AS review_count
         FROM providers p
         WHERE p.id IN (${ph});`,
        providerIds
      )
    );
  }

  if (options.includeDispatchAttempts && allVisitIds.length) {
    const ph = allVisitIds.map(() => '?').join(', ');
    const targetPid = options.dispatchAttemptsProviderId;
    await runSeq('attempts', (c) =>
      targetPid
        ? queryAll(
            c,
            `SELECT id, visit_id, provider_id, attempt_number, pass_number, outcome, requested_at, expires_at, responded_at
             FROM visit_dispatch_attempts
             WHERE visit_id IN (${ph}) AND provider_id = ?
             ORDER BY pass_number DESC, attempt_number DESC, requested_at DESC;`,
            [...allVisitIds, targetPid]
          )
        : queryAll(
            c,
            `SELECT id, visit_id, provider_id, attempt_number, pass_number, outcome, requested_at, expires_at, responded_at
             FROM visit_dispatch_attempts
             WHERE visit_id IN (${ph})
             ORDER BY pass_number DESC, attempt_number DESC, requested_at DESC;`,
            allVisitIds
          )
    );
  }

  if (allVisitIds.length) {
    const ph = allVisitIds.map(() => '?').join(', ');
    await runSeq('prescriptions', (c) =>
      queryAll(
        c,
        `SELECT id, booking_id, patient_id, provider_id, medication_name, dosage, frequency, instructions, duration_days, issued_at
         FROM prescriptions
         WHERE booking_id IN (${ph})
         ORDER BY issued_at DESC;`,
        allVisitIds
      )
    );
    await runSeq('visit_reviews', (c) =>
      queryAll(
        c,
        `SELECT id, booking_id, patient_id, provider_id, rating, tags, review_text, created_at
         FROM visit_reviews
         WHERE booking_id IN (${ph});`,
        allVisitIds
      )
    );
  }

  const vitalsByBooking: Record<string, Record<string, any>> = {};
  for (const vr of fetched.vitals || []) {
    const bid = String(vr.booking_id || '');
    if (bid && !vitalsByBooking[bid]) {
      vitalsByBooking[bid] = formatVitalsRow(vr);
    }
  }

  const otpByBooking: Record<string, Record<string, any>> = {};
  for (const orow of fetched.otp || []) {
    const bid = String(orow.booking_id || '');
    if (bid && !otpByBooking[bid]) {
      otpByBooking[bid] = {
        otpPurpose: orow.otp_purpose,
        isVerified: Boolean(orow.is_verified),
        verifiedAt: safeIsoUtc(orow.verified_at),
      };
    }
  }

  const providersMap: Record<string, DbRow> = {};
  for (const pr of fetched.providers || []) {
    if (pr.id) providersMap[String(pr.id)] = pr;
  }

  const skillsByProvider: Record<string, string[]> = {};
  for (const sr of fetched.skills || []) {
    const pid = String(sr.provider_id || '');
    if (pid && sr.skill_name) {
      if (!skillsByProvider[pid]) skillsByProvider[pid] = [];
      skillsByProvider[pid].push(String(sr.skill_name));
    }
  }

  const reviewsByProvider: Record<string, { rating: number | null; reviewCount: number }> = {};
  for (const rr of fetched.reviews || []) {
    const pid = String(rr.provider_id || '');
    if (pid) {
      reviewsByProvider[pid] = {
        rating: rr.avg_rating !== null && rr.avg_rating !== undefined ? num(rr.avg_rating) : null,
        reviewCount: Number.parseInt(String(rr.review_count || 0), 10) || 0,
      };
    }
  }

  const attemptsByVisit: Record<string, Record<string, any>[]> = {};
  for (const a of fetched.attempts || []) {
    const vid = String(a.visit_id || '');
    if (!vid) continue;
    if (!attemptsByVisit[vid]) attemptsByVisit[vid] = [];
    attemptsByVisit[vid].push({
      id: a.id,
      providerId: a.provider_id,
      attemptNumber: a.attempt_number || 1,
      passNumber: a.pass_number || 1,
      outcome: a.outcome,
      requestedAt: safeIsoUtc(a.requested_at),
      expiresAt: safeIsoUtc(a.expires_at),
      respondedAt: safeIsoUtc(a.responded_at),
    });
  }

  const prescriptionsByBooking: Record<string, Record<string, any>[]> = {};
  for (const rxr of fetched.prescriptions || []) {
    const bid = String(rxr.booking_id || '');
    if (!bid) continue;
    const notes = String(rxr.instructions || '');
    const mF = notes.match(/\[File:\s*([^|\]]+)(?:\|([^\]]+))?\]/);
    const fUrl = mF ? mF[1].trim() : null;
    const fName = mF ? (mF[2] || '').trim() || null : null;
    if (!prescriptionsByBooking[bid]) prescriptionsByBooking[bid] = [];
    prescriptionsByBooking[bid].push({
      id: rxr.id,
      bookingId: bid,
      patientId: rxr.patient_id,
      medicationName: rxr.medication_name,
      dosage: rxr.dosage,
      frequency: rxr.frequency,
      instructions: mF ? notes.replace(/\[File:\s*[^\]]+\]/g, '').trim() : notes,
      fileUrl: fUrl,
      fileName: fName,
      issuedAt: safeIsoUtc(rxr.issued_at),
    });
  }

  const visitReviewsByBooking: Record<string, Record<string, any>> = {};
  for (const vr of fetched.visit_reviews || []) {
    const bid = String(vr.booking_id || '');
    if (!bid) continue;
    const parsedTags = safeJsonParse(vr.tags);
    let tagList: string[] = [];
    if (Array.isArray(parsedTags)) {
      tagList = parsedTags.map((t) => String(t).trim()).filter(Boolean);
    } else if (typeof vr.tags === 'string' && vr.tags.trim()) {
      tagList = vr.tags
        .split(',')
        .map((t: string) => t.trim())
        .filter(Boolean);
    }
    visitReviewsByBooking[bid] = {
      id: vr.id,
      bookingId: bid,
      patientId: vr.patient_id,
      providerId: vr.provider_id,
      rating: Number.parseInt(String(vr.rating || 0), 10) || 0,
      tags: tagList,
      reviewText: vr.review_text || '',
      createdAt: safeIsoUtc(vr.created_at),
    };
  }

  const coordsByAddress: Record<string, [number, number]> = {};
  for (const ar of fetched.addresses || []) {
    if (ar.id && ar.latitude !== null && ar.longitude !== null) {
      coordsByAddress[String(ar.id)] = [Number(ar.latitude), Number(ar.longitude)];
    }
  }

  const coordsByPatient: Record<string, [number, number]> = {};
  for (const par of fetched.patient_addresses || []) {
    const pidKey = String(par.patient_id || '');
    if (pidKey && !coordsByPatient[pidKey] && par.latitude !== null && par.longitude !== null) {
      coordsByPatient[pidKey] = [Number(par.latitude), Number(par.longitude)];
    }
  }

  const patientMetaById: Record<
    string,
    { userId: string | null; relationship: string; isFamilyBooking: boolean }
  > = {};
  for (const pm of fetched.patient_meta || []) {
    const pidKey = String(pm.id || '');
    if (pidKey) {
      const rel = String(pm.relationship_to_user || 'self');
      const isPrimaryProf = Boolean(pm.is_primary_profile);
      patientMetaById[pidKey] = {
        userId: pm.user_id ? String(pm.user_id) : null,
        relationship: rel,
        isFamilyBooking: !isPrimaryProf && rel !== 'self',
      };
    }
  }

  const out: Record<string, any>[] = [];
  for (const mapped of mappedList) {
    if (!mapped) continue;
    const vid = String(mapped.id || '');
    const statusLower = String(mapped.status || '').toLowerCase();
    const addrCoords =
      coordsByAddress[String(mapped.addressId || '')] ||
      coordsByPatient[String(mapped.patientId || '')];
    const patientLatVal = addrCoords ? addrCoords[0] : null;
    const patientLngVal = addrCoords ? addrCoords[1] : null;
    const rxList = prescriptionsByBooking[vid] || [];
    const firstRx = rxList[0] || null;
    const revObj = visitReviewsByBooking[vid] || null;
    const pMeta = patientMetaById[String(mapped.patientId || '')] || null;

    if (PRE_ACCEPTANCE_REDACTION_STATUSES.has(statusLower)) {
      const item: Record<string, any> = {
        ...mapped,
        patientUserId: pMeta?.userId || null,
        patientRelationship: pMeta?.relationship || 'self',
        isFamilyBooking: pMeta?.isFamilyBooking || false,
        patientLat: patientLatVal,
        patientLng: patientLngVal,
        providerId: null,
        providerName: null,
        providerPhone: null,
        providerTitle: null,
        providerAvatar: null,
        providerRating: null,
        providerExperienceYears: null,
        providerSkills: [],
        providerQualifications: null,
        licenseNumber: null,
        exactCoordinates: null,
        startServiceOtp: null,
        otpCode: null,
        start_otp: null,
        visit_otp: null,
        has_review: false,
        hasReview: false,
        review: null,
        maskedCallEnabled: false,
        prescriptions: rxList,
        prescriptionUrl: firstRx ? firstRx.fileUrl : null,
        prescriptionFileName: firstRx ? firstRx.fileName : null,
        statusMessage:
          statusLower === 'no_provider_available'
            ? 'No providers are currently available. Please retry.'
            : 'Finding and confirming your care provider...',
      };
      if (options.includeDispatchAttempts) {
        item.dispatchAttempts = attemptsByVisit[vid] || [];
      }
      out.push(item);
      continue;
    }

    const vitalsData = mapped.vitalsRecorded || vitalsByBooking[vid] || null;
    const otpLog = otpByBooking[vid];
    const visibleOtp = OTP_VISIBLE_STATUSES.has(statusLower)
      ? String(mapped.startServiceOtp || '').trim() || null
      : null;

    const enriched: Record<string, any> = {
      ...mapped,
      patientUserId: pMeta?.userId || null,
      patientRelationship: pMeta?.relationship || 'self',
      isFamilyBooking: pMeta?.isFamilyBooking || false,
      patientLat: patientLatVal,
      patientLng: patientLngVal,
      startServiceOtp: visibleOtp,
      otpCode: visibleOtp,
      start_otp: visibleOtp,
      visit_otp: visibleOtp,
      vitalsRecorded: vitalsData,
      prescriptions: rxList,
      prescriptionUrl: firstRx ? firstRx.fileUrl : null,
      prescriptionFileName: firstRx ? firstRx.fileName : null,
      otpVerified: Boolean(otpLog?.isVerified) || Boolean(mapped.serviceStartedAt),
      otpVerifiedAt: otpLog?.verifiedAt || mapped.serviceStartedAt || null,
      maskedCallEnabled: true,
      has_review: Boolean(revObj),
      hasReview: Boolean(revObj),
      review: revObj,
      statusMessage: statusMessages[statusLower] || 'Care visit active.',
    };

    const pid = String(mapped.providerId || '');
    if (pid && statusLower !== 'cancelled' && providersMap[pid]) {
      const pr = providersMap[pid];
      const revInfo = reviewsByProvider[pid] || { rating: null, reviewCount: 0 };
      enriched.providerName = mapped.providerName || pr.name || 'Care Specialist';
      enriched.providerTitle = pr.title || 'Registered Nurse (RN)';
      enriched.providerAvatar = pr.avatar || '';
      enriched.providerPhone = pr.phone || '';
      enriched.providerRating = revInfo.rating;
      enriched.providerReviewCount = revInfo.reviewCount;
      enriched.providerExperienceYears = Number.parseInt(String(pr.experience_years || 0), 10) || 0;
      enriched.providerSkills = skillsByProvider[pid] || [];
      enriched.providerQualifications = pr.qualifications || pr.title || '';
      if (pr.latitude !== null && pr.latitude !== undefined && pr.longitude !== null && pr.longitude !== undefined) {
        enriched.exactCoordinates = {
          latitude: Number(pr.latitude),
          longitude: Number(pr.longitude),
        };
      }
    }

    if (options.includeDispatchAttempts) {
      enriched.dispatchAttempts = attemptsByVisit[vid] || [];
    }

    out.push(enriched);
  }

  return out;
}

export async function redactAndEnrichBooking(
  conn: DbConnection,
  mapped: Record<string, any> | null
): Promise<Record<string, any> | null> {
  if (!mapped) return null;
  const res = await batchRedactAndEnrichBookings(conn, [mapped]);
  return res[0] || null;
}

export function extractServiceIdsFromBookingRow(b: DbRow): string[] {
  const serviceIds: string[] = [];
  const items = safeJsonParse(b.booking_items);
  if (Array.isArray(items)) {
    for (const item of items) {
      if (item && typeof item === 'object') {
        const sid = item.serviceId || item.id;
        if (sid) serviceIds.push(String(sid));
      }
    }
  }
  if (!serviceIds.length && b.service_id) {
    serviceIds.push(String(b.service_id));
  }
  return serviceIds;
}

export async function queryEligibleProvidersInDb(
  conn: DbConnection,
  serviceIds: string[],
  patientLat: number | null = null,
  patientLng: number | null = null,
  excludeProviderIds: string[] = [],
  _mode: string | null = null
): Promise<Record<string, any>[]> {
  let requiredSkillIds: string[] = [];
  if (serviceIds.length) {
    const ph = serviceIds.map(() => '?').join(', ');
    const reqRows = await queryAll(
      conn,
      `SELECT DISTINCT skill_id FROM service_required_skills WHERE service_id IN (${ph});`,
      serviceIds
    );
    requiredSkillIds = reqRows.map((r) => r.skill_id).filter(Boolean).map(String);
  }

  const providers = await queryAll(
    conn,
    `SELECT
       p.id,
       p.title,
       p.avatar,
       p.experience_years,
       p.distance_km,
       p.eta_minutes,
       p.hourly_rate,
       p.bio,
       p.current_location_name,
       u.name,
       pp.qualifications,
       loc.latitude,
       loc.longitude
     FROM providers p
     JOIN users u ON p.user_id = u.uid
     LEFT JOIN provider_profiles pp ON pp.user_id = p.user_id
     LEFT JOIN provider_live_locations loc ON p.id = loc.provider_id
     WHERE ${PROVIDER_EXCLUSIVITY_SQL};`
  );

  if (!providers.length) return [];

  const excludeSet = new Set(excludeProviderIds);
  const candidateIds = providers
    .map((p) => String(p.id || ''))
    .filter((id) => id && !excludeSet.has(id));
  if (!candidateIds.length) return [];

  const candPh = candidateIds.map(() => '?').join(', ');

  const allSkillRows = await queryAll(
    conn,
    `SELECT ps.provider_id, ps.skill_id, ps.proficiency_level, ps.is_verified, cs.skill_name
     FROM provider_skills ps
     JOIN clinical_skills cs ON ps.skill_id = cs.id
     WHERE ps.provider_id IN (${candPh})
     ORDER BY ps.is_verified DESC;`,
    candidateIds
  );
  const skillsByProvider: Record<string, DbRow[]> = {};
  for (const srow of allSkillRows) {
    const pid = String(srow.provider_id || '');
    if (pid) {
      if (!skillsByProvider[pid]) skillsByProvider[pid] = [];
      skillsByProvider[pid].push(srow);
    }
  }

  const badgeRows = await queryAll(
    conn,
    `SELECT provider_id, badge_name FROM provider_badges WHERE provider_id IN (${candPh}) ORDER BY id ASC;`,
    candidateIds
  );
  const badgesByProvider: Record<string, string[]> = {};
  for (const brow of badgeRows) {
    const pid = String(brow.provider_id || '');
    if (pid && brow.badge_name) {
      if (!badgesByProvider[pid]) badgesByProvider[pid] = [];
      badgesByProvider[pid].push(String(brow.badge_name));
    }
  }

  const reviewRows = await queryAll(
    conn,
    `SELECT p.id AS provider_id,
            COALESCE(
              (SELECT ROUND(AVG(vr.rating), 2) FROM visit_reviews vr WHERE vr.provider_id = p.id),
              p.average_rating,
              (SELECT ROUND(AVG(r.rating), 2) FROM reviews r JOIN bookings b2 ON r.booking_id = b2.id WHERE b2.provider_id = p.id)
            ) AS avg_rating,
            GREATEST(
              COALESCE(p.total_reviews, 0),
              (SELECT COUNT(*) FROM visit_reviews vr WHERE vr.provider_id = p.id),
              (SELECT COUNT(*) FROM reviews r JOIN bookings b2 ON r.booking_id = b2.id WHERE b2.provider_id = p.id)
            ) AS review_count
     FROM providers p
     WHERE p.id IN (${candPh});`,
    candidateIds
  );
  const reviewsByProvider: Record<string, { rating: number | null; reviewCount: number }> = {};
  for (const rrow of reviewRows) {
    const pid = String(rrow.provider_id || '');
    if (pid) {
      reviewsByProvider[pid] = {
        rating: rrow.avg_rating !== null && rrow.avg_rating !== undefined ? num(rrow.avg_rating) : null,
        reviewCount: Number.parseInt(String(rrow.review_count || 0), 10) || 0,
      };
    }
  }

  const completedRows = await queryAll(
    conn,
    `SELECT provider_id, COUNT(*) AS completed_cnt
     FROM bookings
     WHERE provider_id IN (${candPh}) AND status = 'completed'
     GROUP BY provider_id;`,
    candidateIds
  );
  const completedByProvider: Record<string, number> = {};
  for (const crow of completedRows) {
    const pid = String(crow.provider_id || '');
    if (pid) completedByProvider[pid] = Number.parseInt(String(crow.completed_cnt || 0), 10) || 0;
  }

  const requiredSet = new Set(requiredSkillIds);
  const results: Record<string, any>[] = [];

  for (const prov of providers) {
    const pid = String(prov.id);
    if (excludeSet.has(pid)) continue;

    const skillsRows = skillsByProvider[pid] || [];
    const provSkillIds = new Set(skillsRows.map((s) => s.skill_id).filter(Boolean).map(String));

    let missingSkill = false;
    for (const reqId of requiredSet) {
      if (!provSkillIds.has(reqId)) {
        missingSkill = true;
        break;
      }
    }
    if (missingSkill) continue;

    let prioritizedSkills = [
      ...skillsRows
        .filter((s) => s.skill_name && requiredSet.has(String(s.skill_id)))
        .map((s) => String(s.skill_name)),
      ...skillsRows
        .filter((s) => s.skill_name && !requiredSet.has(String(s.skill_id)))
        .map((s) => String(s.skill_name)),
    ];
    if (!prioritizedSkills.length) {
      prioritizedSkills = badgesByProvider[pid] || [];
    }

    let distanceKm: number | null = null;
    let etaMinutes: number | null = null;
    const hasValidPatientCoords =
      patientLat !== null &&
      patientLng !== null &&
      !(Math.abs(patientLat) < 0.0001 && Math.abs(patientLng) < 0.0001);
    const hasValidProvCoords =
      prov.latitude !== null &&
      prov.latitude !== undefined &&
      prov.longitude !== null &&
      prov.longitude !== undefined &&
      !(Math.abs(Number(prov.latitude)) < 0.0001 && Math.abs(Number(prov.longitude)) < 0.0001);
    if (hasValidPatientCoords && hasValidProvCoords) {
      distanceKm = calculateHaversineDistance(
        patientLat as number,
        patientLng as number,
        Number(prov.latitude),
        Number(prov.longitude)
      );
      etaMinutes = calculateEtaMinutes(distanceKm);
    } else {
      distanceKm =
        prov.distance_km !== null && prov.distance_km !== undefined
          ? Math.round(Number(prov.distance_km) * 100) / 100
          : null;
      etaMinutes =
        prov.eta_minutes !== null && prov.eta_minutes !== undefined
          ? Number.parseInt(String(prov.eta_minutes), 10)
          : null;
    }

    const revInfo = reviewsByProvider[pid] || { rating: null, reviewCount: 0 };

    results.push({
      id: pid,
      name: prov.name || 'Care Specialist',
      title: prov.title || 'Registered Nurse (RN)',
      avatar: prov.avatar || '',
      rating: revInfo.rating,
      reviewCount: revInfo.reviewCount,
      completedVisits: completedByProvider[pid] || 0,
      experienceYears: Number.parseInt(String(prov.experience_years || 0), 10) || 0,
      hourlyRate: num(prov.hourly_rate),
      qualifications: prov.qualifications || prov.title || '',
      currentLocationName: prov.current_location_name || '',
      distanceKm,
      etaMinutes,
      matchedSkills: Array.from(new Set(prioritizedSkills)),
      isVerified: true,
      isAvailable: true,
      matchScore: 100,
    });
  }

  results.sort((a, b) => {
    if (a.matchScore !== b.matchScore) return b.matchScore - a.matchScore;
    const dA = a.distanceKm ?? 9999.0;
    const dB = b.distanceKm ?? 9999.0;
    if (dA !== dB) return dA - dB;
    const rA = a.rating ?? 0.0;
    const rB = b.rating ?? 0.0;
    if (rA !== rB) return rB - rA;
    return (b.experienceYears || 0) - (a.experienceYears || 0);
  });

  return results;
}

async function dispatchWithConn(
  conn: DbConnection,
  visitId: string,
  preferredProviderId: string | null = null,
  ignorePriorTimeouts = false
): Promise<Record<string, any>> {
  await executeStmt(
    conn,
    `UPDATE visit_dispatch_attempts
     SET outcome = 'timed_out', responded_at = COALESCE(responded_at, NOW())
     WHERE outcome = 'pending' AND expires_at <= NOW();`
  );
  await executeStmt(
    conn,
    `UPDATE booking_requests
     SET status = 'EXPIRED', responded_at = COALESCE(responded_at, NOW())
     WHERE status = 'PENDING' AND expires_at <= NOW();`
  );

  const booking = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? FOR UPDATE;', [
    visitId,
  ]);
  if (!booking) {
    return { success: false, httpStatus: 404, status: 'NOT_FOUND', error: 'Booking not found' };
  }

  const currentStatus = String(booking.status || '').toLowerCase();
  const nonDispatchable = new Set([
    'accepted',
    'assigned',
    'enroute',
    'on_the_way',
    'en_route',
    'arriving',
    'arrived',
    'in_progress',
    'service_started',
    'awaiting_completion_confirmation',
    'completed',
    'cancelled',
  ]);
  if (nonDispatchable.has(currentStatus)) {
    return {
      success: true,
      status: 'ALREADY_CLAIMED_OR_TERMINAL',
      bookingStatus: booking.status,
      booking: await redactAndEnrichBooking(conn, mapBookingRow(booking)),
    };
  }

  const attemptRows = await queryAll(
    conn,
    `SELECT *, (TIMESTAMPDIFF(SECOND, NOW(), expires_at)) AS remaining_seconds
     FROM visit_dispatch_attempts
     WHERE visit_id = ?
     ORDER BY requested_at ASC, pass_number ASC, attempt_number ASC
     FOR UPDATE;`,
    [visitId]
  );

  const activePending = attemptRows.find(
    (a) => a.outcome === 'pending' && Number(a.remaining_seconds || 0) > 0
  );
  if (activePending && !preferredProviderId) {
    return {
      success: true,
      status: 'PENDING',
      requestId: activePending.id,
      bookingId: visitId,
      bookingStatus: booking.status,
      attemptNumber: activePending.attempt_number,
      passNumber: activePending.pass_number,
      expiresAt: safeIsoUtc(activePending.expires_at),
    };
  }

  if (activePending && preferredProviderId) {
    await executeStmt(
      conn,
      `UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = NOW() WHERE visit_id = ? AND outcome = 'pending';`,
      [visitId]
    );
    await executeStmt(
      conn,
      `UPDATE booking_requests SET status = 'EXPIRED', responded_at = NOW() WHERE booking_id = ? AND status = 'PENDING';`,
      [visitId]
    );
  }

  const declinedIds = new Set<string>();
  const timedOutIds = new Set<string>();
  const attemptCountByProvider: Record<string, number> = {};

  for (const a of attemptRows) {
    const pid = String(a.provider_id || '');
    const outcome = a.outcome;
    if (outcome === 'declined') declinedIds.add(pid);
    else if (outcome === 'timed_out') timedOutIds.add(pid);
    if (!ignorePriorTimeouts || outcome !== 'timed_out') {
      attemptCountByProvider[pid] = (attemptCountByProvider[pid] || 0) + 1;
    }
  }

  await executeStmt(
    conn,
    `UPDATE bookings
     SET provider_id = NULL, provider_name = NULL, request_expires_at = NULL
     WHERE id = ?
       AND LOWER(status) IN (
         'requested', 'assigning', 'searching',
         'awaiting_provider_approval', 'reassigning',
         'provider_cancelled', 'no_provider_available'
       );`,
    [visitId]
  );

  const serviceIds = extractServiceIdsFromBookingRow(booking);
  const [patientLat, patientLng] = await resolvePatientCoordinates(conn, booking);
  const eligible = await queryEligibleProvidersInDb(
    conn,
    serviceIds,
    patientLat,
    patientLng,
    Array.from(declinedIds),
    preferredProviderId ? 'choose' : 'auto'
  );

  let orderedCandidates: Record<string, any>[];
  if (preferredProviderId) {
    if (declinedIds.has(preferredProviderId)) {
      return {
        success: false,
        httpStatus: 409,
        status: 'PROVIDER_DECLINED',
        error: 'This provider already declined your visit request. Please choose another specialist.',
      };
    }
    const match = eligible.find((p) => p.id === preferredProviderId);
    if (!match) {
      return {
        success: false,
        httpStatus: 409,
        status: 'PROVIDER_BUSY',
        error: 'Selected provider is currently unavailable or handling another active visit.',
      };
    }
    orderedCandidates = [match];
  } else {
    const fresh = eligible.filter((p) => (attemptCountByProvider[p.id] || 0) === 0);
    const retry = eligible.filter(
      (p) =>
        !declinedIds.has(p.id) &&
        timedOutIds.has(p.id) &&
        (attemptCountByProvider[p.id] || 0) === 1
    );
    orderedCandidates = [...fresh, ...retry];
  }

  let dispatchedAttempt: Record<string, any> | null = null;

  for (const cand of orderedCandidates) {
    const lockProv = await queryOne(
      conn,
      'SELECT p.id, p.is_available FROM providers p WHERE p.id = ? FOR UPDATE;',
      [cand.id]
    );
    if (!lockProv || !lockProv.is_available) continue;

    const busyRow = await queryOne(
      conn,
      `SELECT
         (SELECT COUNT(*) FROM bookings b2
          WHERE b2.provider_id = ? AND b2.id <> ?
            AND LOWER(b2.status) IN (${ACTIVE_STATUS_SQL_LIST}))
         +
         (SELECT COUNT(*) FROM visit_dispatch_attempts vda2
          WHERE vda2.provider_id = ? AND vda2.outcome = 'pending' AND vda2.expires_at > NOW()) AS busy_cnt;`,
      [cand.id, visitId, cand.id]
    );
    if (Number(busyRow?.busy_cnt || 0) > 0) continue;

    const prevCount = attemptCountByProvider[cand.id] || 0;
    const attemptNumber = prevCount + 1;
    const passNumber = attemptNumber > 1 ? 2 : 1;
    const reqId = `vda-${base36Now()}-${randomInt(1000, 9999)}`;

    await executeStmt(
      conn,
      `INSERT INTO visit_dispatch_attempts
         (id, visit_id, provider_id, attempt_number, pass_number, outcome, requested_at, expires_at)
       VALUES (?, ?, ?, ?, ?, 'pending', NOW(), DATE_ADD(NOW(), INTERVAL ${ACCEPTANCE_WINDOW_SECONDS} SECOND));`,
      [reqId, visitId, cand.id, attemptNumber, passNumber]
    );
    await executeStmt(
      conn,
      `INSERT INTO booking_requests
         (id, booking_id, provider_id, status, requested_at, expires_at)
       VALUES (?, ?, ?, 'PENDING', NOW(), DATE_ADD(NOW(), INTERVAL ${ACCEPTANCE_WINDOW_SECONDS} SECOND));`,
      [reqId, visitId, cand.id]
    );
    await executeStmt(
      conn,
      `UPDATE bookings
       SET status = 'requested',
           provider_id = ?,
           provider_name = NULL,
           request_expires_at = DATE_ADD(NOW(), INTERVAL ${ACCEPTANCE_WINDOW_SECONDS} SECOND)
       WHERE id = ?;`,
      [cand.id, visitId]
    );

    const expRow = await queryOne(
      conn,
      'SELECT expires_at FROM visit_dispatch_attempts WHERE id = ? LIMIT 1;',
      [reqId]
    );
    dispatchedAttempt = {
      requestId: reqId,
      bookingId: visitId,
      providerId: cand.id,
      attemptNumber,
      passNumber,
      expiresInSeconds: ACCEPTANCE_WINDOW_SECONDS,
      expiresAt: safeIsoUtc(expRow?.expires_at),
      assignmentMode: String(booking.assignment_mode || 'AUTO').toUpperCase(),
      patientId: booking.patient_id,
      serviceName: booking.service_name,
      patientName: booking.patient_name,
      deliveryAddress: booking.delivery_address,
      totalAmount: num(booking.total_amount),
      bookingItems: safeJsonParse(booking.booking_items),
    };
    break;
  }

  if (!dispatchedAttempt) {
    await executeStmt(
      conn,
      `UPDATE bookings
       SET status = 'no_provider_available',
           provider_id = NULL,
           provider_name = NULL,
           request_expires_at = NULL
       WHERE id = ?;`,
      [visitId]
    );
    const exhaustedRow = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? LIMIT 1;', [
      visitId,
    ]);
    const exhaustedBooking = exhaustedRow
      ? await redactAndEnrichBooking(conn, mapBookingRow(exhaustedRow))
      : { id: visitId, status: 'no_provider_available' };
    return {
      success: true,
      status: 'NO_PROVIDER_AVAILABLE',
      bookingStatus: 'no_provider_available',
      bookingId: visitId,
      patientId: booking.patient_id,
      booking: exhaustedBooking,
    };
  }

  const updatedBk = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? LIMIT 1;', [visitId]);
  const enrichedBk = updatedBk
    ? await redactAndEnrichBooking(conn, mapBookingRow(updatedBk))
    : null;
  return {
    success: true,
    status: 'PENDING',
    bookingStatus: 'requested',
    requestId: dispatchedAttempt.requestId,
    bookingId: visitId,
    providerId: dispatchedAttempt.providerId,
    patientId: dispatchedAttempt.patientId,
    attemptNumber: dispatchedAttempt.attemptNumber,
    passNumber: dispatchedAttempt.passNumber,
    expiresInSeconds: ACCEPTANCE_WINDOW_SECONDS,
    expiresAt: dispatchedAttempt.expiresAt,
    offer: dispatchedAttempt,
    booking: enrichedBk,
  };
}

export function emitDispatchResultEvent(
  res: Record<string, any> | null,
  isReroute = false
): void {
  if (!res || !res.success) return;
  const status = res.status;
  const bookingId = res.bookingId;
  const patientId = res.patientId || res.booking?.patientId;
  if (status === 'PENDING') {
    const offer = res.offer || {};
    const payload: Record<string, any> = {
      bookingId,
      patientId,
      providerId: res.providerId || offer.providerId,
      requestId: res.requestId,
      attemptNumber: res.attemptNumber,
      passNumber: res.passNumber,
      remainingSeconds: res.expiresInSeconds ?? ACCEPTANCE_WINDOW_SECONDS,
      expiresInSeconds: res.expiresInSeconds ?? ACCEPTANCE_WINDOW_SECONDS,
      expiresAt: res.expiresAt,
      assignmentMode: offer.assignmentMode || res.booking?.assignmentMode || 'AUTO',
      serviceName: offer.serviceName || res.booking?.serviceName,
      patientName: offer.patientName || res.booking?.patientName,
      deliveryAddress: offer.deliveryAddress || res.booking?.patientAddress,
      totalAmount: offer.totalAmount || res.booking?.totalAmount,
      timeSlot: offer.timeSlot || res.booking?.timeSlot,
      bookingItems: offer.bookingItems || res.booking?.bookingItems,
      status: 'PENDING',
      booking: res.booking,
    };
    emitRealtimeEvent('dispatch_offer', payload);
    if (
      isReroute ||
      Number(res.attemptNumber || 1) > 1 ||
      Number(res.passNumber || 1) > 1
    ) {
      emitRealtimeEvent('dispatch_rerouted', payload);
    }
  } else if (status === 'NO_PROVIDER_AVAILABLE') {
    emitRealtimeEvent('no_provider_available', {
      bookingId,
      patientId,
      status: 'NO_PROVIDER_AVAILABLE',
      remainingSeconds: 0,
      booking: res.booking,
      message: 'No providers are currently available. Please retry.',
    });
  }
}

export async function dispatchNextProviderForVisitInDb(
  visitId: string,
  options: {
    preferredProviderId?: string | null;
    conn?: DbConnection | null;
    ignorePriorTimeouts?: boolean;
  } = {}
): Promise<Record<string, any>> {
  const { preferredProviderId = null, conn = null, ignorePriorTimeouts = false } = options;
  if (conn) {
    return dispatchWithConn(conn, visitId, preferredProviderId, ignorePriorTimeouts);
  }

  const res = await withTransaction(async (txConn) => {
    const inner = await dispatchWithConn(txConn, visitId, preferredProviderId, ignorePriorTimeouts);
    if (!inner.success) {
      await txConn.rollback();
    }
    return inner;
  });

  if (res.success) {
    emitDispatchResultEvent(res);
  }
  return res;
}

async function runDispatchSweepOnce(): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await withConnection(async (conn) => {
        const expiredRows = await queryAll(
          conn,
          `SELECT vda.id AS request_id, vda.visit_id, vda.provider_id,
                  b.patient_id, b.assignment_mode
           FROM visit_dispatch_attempts vda
           JOIN bookings b ON vda.visit_id = b.id
           WHERE vda.outcome = 'pending'
             AND vda.expires_at <= NOW()
             AND b.status IN ('requested', 'awaiting_provider_approval', 'assigning');`
        );
        if (!expiredRows.length) {
          await executeStmt(
            conn,
            `UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = COALESCE(responded_at, NOW()) WHERE outcome = 'pending' AND expires_at <= NOW();`
          );
          return;
        }

        const seenVisits = new Map<string, DbRow>();
        for (const row of expiredRows) {
          emitRealtimeEvent('dispatch_expired', {
            bookingId: row.visit_id,
            providerId: row.provider_id,
            patientId: row.patient_id,
            requestId: row.request_id,
            assignmentMode: String(row.assignment_mode || 'AUTO').toUpperCase(),
            status: 'EXPIRED',
            remainingSeconds: 0,
          });
          seenVisits.set(String(row.visit_id), row);
        }

        for (const [visitId, row] of seenVisits.entries()) {
          const mode = String(row.assignment_mode || 'AUTO').toUpperCase();
          if (mode === 'AUTO') {
            try {
              await dispatchNextProviderForVisitInDb(visitId);
            } catch (err) {
              console.warn('Auto-reroute expired dispatch notice:', err);
            }
          } else {
            await executeStmt(
              conn,
              `UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = COALESCE(responded_at, NOW()) WHERE visit_id = ? AND outcome = 'pending' AND expires_at <= NOW();`,
              [visitId]
            );
            await executeStmt(
              conn,
              `UPDATE booking_requests SET status = 'EXPIRED', responded_at = COALESCE(responded_at, NOW()) WHERE booking_id = ? AND status = 'PENDING' AND expires_at <= NOW();`,
              [visitId]
            );
            await executeStmt(
              conn,
              `UPDATE bookings SET provider_id = NULL, provider_name = NULL, request_expires_at = NULL WHERE id = ? AND status IN ('requested', 'awaiting_provider_approval');`,
              [visitId]
            );
          }
        }
      });
      return;
    } catch (err) {
      if (attempt === 0 && isMysqlDisconnectError(err)) {
        continue;
      }
      console.warn('processExpiredDispatches notice:', err);
      return;
    }
  }
}

export async function processExpiredDispatches(minIntervalMs = 2800): Promise<void> {
  const now = Date.now();
  if (now - lastSweepMs < minIntervalMs) return;
  if (activeSweepPromise) {
    await activeSweepPromise;
    return;
  }
  lastSweepMs = now;
  activeSweepPromise = runDispatchSweepOnce().finally(() => {
    activeSweepPromise = null;
  });
  await activeSweepPromise;
}

export async function respondToVisitOfferInDb(
  attemptOrRequestId: string | null,
  bookingId: string | null,
  action: string,
  providerId: string | null = null
): Promise<Record<string, any>> {
  let nextAutoDispatchResult: Record<string, any> | null = null;

  const result = await withTransaction(async (conn) => {
    await executeStmt(
      conn,
      `UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = COALESCE(responded_at, NOW()) WHERE outcome = 'pending' AND expires_at <= NOW();`
    );
    await executeStmt(
      conn,
      `UPDATE booking_requests SET status = 'EXPIRED', responded_at = COALESCE(responded_at, NOW()) WHERE status = 'PENDING' AND expires_at <= NOW();`
    );

    let attemptRow: DbRow | null = null;
    if (attemptOrRequestId) {
      attemptRow = await queryOne(
        conn,
        `SELECT vda.*, (TIMESTAMPDIFF(SECOND, NOW(), vda.expires_at)) AS remaining_seconds
         FROM visit_dispatch_attempts vda
         WHERE vda.id = ?
         FOR UPDATE;`,
        [attemptOrRequestId]
      );
    } else if (bookingId) {
      if (providerId) {
        attemptRow = await queryOne(
          conn,
          `SELECT vda.*, (TIMESTAMPDIFF(SECOND, NOW(), vda.expires_at)) AS remaining_seconds
           FROM visit_dispatch_attempts vda
           WHERE vda.visit_id = ? AND vda.provider_id = ?
           ORDER BY vda.requested_at DESC LIMIT 1 FOR UPDATE;`,
          [bookingId, providerId]
        );
      } else {
        attemptRow = await queryOne(
          conn,
          `SELECT vda.*, (TIMESTAMPDIFF(SECOND, NOW(), vda.expires_at)) AS remaining_seconds
           FROM visit_dispatch_attempts vda
           WHERE vda.visit_id = ?
           ORDER BY vda.requested_at DESC LIMIT 1 FOR UPDATE;`,
          [bookingId]
        );
      }
    }

    const resolvedBookingId = String(attemptRow?.visit_id || bookingId || '').trim();
    if (!resolvedBookingId) {
      await conn.rollback();
      return {
        success: false,
        httpStatus: 404,
        error: 'Dispatch request or booking not found.',
      };
    }

    const booking = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? FOR UPDATE;', [
      resolvedBookingId,
    ]);
    if (!booking) {
      await conn.rollback();
      return { success: false, httpStatus: 404, error: 'Booking not found.' };
    }

    const resolvedProviderId = String(providerId || attemptRow?.provider_id || '').trim();
    if (!resolvedProviderId) {
      await conn.rollback();
      return { success: false, httpStatus: 400, error: 'providerId is required.' };
    }

    if (attemptRow) {
      if (attemptRow.provider_id !== resolvedProviderId) {
        await conn.rollback();
        return {
          success: false,
          httpStatus: 403,
          error: 'This dispatch offer belongs to another provider.',
        };
      }
      if (attemptRow.outcome !== 'pending' || Number(attemptRow.remaining_seconds || 0) <= 0) {
        await conn.rollback();
        return {
          success: false,
          httpStatus: 409,
          error: `Acceptance window expired (${ACCEPTANCE_WINDOW_SECONDS}s limit) or offer already resolved (${attemptRow.outcome}).`,
        };
      }
    }

    const bkStatusLower = String(booking.status || '').toLowerCase();
    if (
      !['requested', 'awaiting_provider_approval', 'assigning', 'confirmed'].includes(bkStatusLower)
    ) {
      await conn.rollback();
      return {
        success: false,
        httpStatus: 409,
        error: `Visit #${resolvedBookingId} is no longer accepting responses (current status: ${booking.status}).`,
      };
    }

    const actionUpper = action.toUpperCase();
    if (actionUpper === 'ACCEPT') {
      const provLock = await queryOne(
        conn,
        `SELECT p.*, u.name, u.phone
         FROM providers p
         LEFT JOIN users u ON p.user_id = u.uid
         WHERE p.id = ?
         FOR UPDATE;`,
        [resolvedProviderId]
      );
      if (!provLock) {
        await conn.rollback();
        return { success: false, httpStatus: 404, error: 'Provider profile not found.' };
      }

      const otherActive = await queryOne(
        conn,
        `SELECT id FROM bookings
         WHERE provider_id = ? AND id <> ?
           AND LOWER(status) IN (
             'accepted', 'enroute', 'on_the_way', 'en_route',
             'arriving', 'arrived', 'assigned', 'in_progress',
             'service_started', 'awaiting_completion_confirmation'
           )
         LIMIT 1;`,
        [resolvedProviderId, resolvedBookingId]
      );
      if (otherActive) {
        await conn.rollback();
        return {
          success: false,
          httpStatus: 409,
          error: `Provider already has active visit #${otherActive.id} and cannot accept another concurrently.`,
        };
      }

      const provName = String(provLock.name || 'Care Specialist');
      const provPhone = String(provLock.phone || '');
      const provTitle = String(provLock.title || 'Registered Nurse (RN)');
      const generatedOtp = booking.start_service_otp || String(randomInt(1000, 9999));

      if (attemptRow) {
        await executeStmt(
          conn,
          `UPDATE visit_dispatch_attempts SET outcome = 'accepted', responded_at = NOW() WHERE id = ?;`,
          [attemptRow.id]
        );
        await executeStmt(
          conn,
          `UPDATE booking_requests SET status = 'ACCEPTED', responded_at = NOW() WHERE id = ?;`,
          [attemptRow.id]
        );
      }

      await executeStmt(
        conn,
        `UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = NOW() WHERE visit_id = ? AND outcome = 'pending';`,
        [resolvedBookingId]
      );
      await executeStmt(
        conn,
        `UPDATE booking_requests SET status = 'EXPIRED', responded_at = NOW() WHERE booking_id = ? AND status = 'PENDING';`,
        [resolvedBookingId]
      );
      await executeStmt(
        conn,
        `UPDATE bookings
         SET status = 'accepted',
             provider_id = ?,
             provider_name = ?,
             request_expires_at = NULL,
             start_service_otp = COALESCE(NULLIF(start_service_otp, ''), ?),
             current_eta_minutes = COALESCE(current_eta_minutes, 15)
         WHERE id = ?;`,
        [resolvedProviderId, provName, generatedOtp, resolvedBookingId]
      );
      await executeStmt(conn, 'UPDATE providers SET is_available = 0 WHERE id = ?;', [
        resolvedProviderId,
      ]);
      await executeStmt(
        conn,
        `UPDATE provider_live_locations SET duty_status = 'dispatched', active_booking_id = ? WHERE provider_id = ?;`,
        [resolvedBookingId, resolvedProviderId]
      );

      const updatedRow = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? LIMIT 1;', [
        resolvedBookingId,
      ]);
      const enriched = updatedRow
        ? await redactAndEnrichBooking(conn, mapBookingRow(updatedRow))
        : null;
      return {
        success: true,
        httpStatus: 200,
        status: 'ACCEPTED',
        bookingStatus: 'accepted',
        bookingId: resolvedBookingId,
        patientId: booking.patient_id,
        providerId: resolvedProviderId,
        providerName: provName,
        providerPhone: provPhone,
        providerTitle: provTitle,
        booking: enriched,
      };
    }

    if (actionUpper === 'DECLINE') {
      if (attemptRow) {
        await executeStmt(
          conn,
          `UPDATE visit_dispatch_attempts SET outcome = 'declined', responded_at = NOW() WHERE id = ?;`,
          [attemptRow.id]
        );
        await executeStmt(
          conn,
          `UPDATE booking_requests SET status = 'REJECTED', responded_at = NOW() WHERE id = ?;`,
          [attemptRow.id]
        );
      } else {
        const declineId = `vda-dec-${base36Now()}-${randomInt(1000, 9999)}`;
        await executeStmt(
          conn,
          `INSERT INTO visit_dispatch_attempts
             (id, visit_id, provider_id, attempt_number, pass_number, outcome, requested_at, expires_at, responded_at)
           VALUES (?, ?, ?, 1, 1, 'declined', NOW(), NOW(), NOW());`,
          [declineId, resolvedBookingId, resolvedProviderId]
        );
      }

      await executeStmt(
        conn,
        `UPDATE bookings
         SET status = 'requested', provider_id = NULL, provider_name = NULL, request_expires_at = NULL
         WHERE id = ?;`,
        [resolvedBookingId]
      );

      const mode = String(booking.assignment_mode || 'AUTO').toUpperCase();
      if (mode === 'AUTO') {
        nextAutoDispatchResult = await dispatchNextProviderForVisitInDb(resolvedBookingId, {
          conn,
        });
      }

      return {
        success: true,
        httpStatus: 200,
        status: 'DECLINED',
        bookingId: resolvedBookingId,
        patientId: booking.patient_id,
        providerId: resolvedProviderId,
        requestId: attemptRow?.id || null,
        assignmentMode: mode,
        nextDispatch: nextAutoDispatchResult,
        message:
          mode === 'AUTO'
            ? 'Request declined. Immediately routed to next eligible specialist.'
            : 'Request declined by provider.',
      };
    }

    await conn.rollback();
    return {
      success: false,
      httpStatus: 400,
      error: 'Invalid action. Expected ACCEPT or DECLINE.',
    };
  });

  if (result.status === 'ACCEPTED') {
    const bookingObj = result.booking || {};
    emitRealtimeEvent('booking_accepted', {
      bookingId: result.bookingId,
      patientId: result.patientId || bookingObj.patientId,
      providerId: result.providerId,
      providerName: result.providerName,
      providerTitle: result.providerTitle,
      status: 'ACCEPTED',
      bookingStatus: 'accepted',
      booking: bookingObj,
      provider: {
        id: result.providerId,
        name: bookingObj.providerName || result.providerName,
        title: bookingObj.providerTitle || result.providerTitle,
        avatar: bookingObj.providerAvatar,
        rating: bookingObj.providerRating,
        reviewCount: bookingObj.providerReviewCount,
        experienceYears: bookingObj.providerExperienceYears,
        skills: bookingObj.providerSkills || [],
        qualifications: bookingObj.providerQualifications,
        maskedCallEnabled: true,
      },
    });
  } else if (result.status === 'DECLINED') {
    emitRealtimeEvent('booking_declined', {
      bookingId: result.bookingId,
      patientId: result.patientId,
      providerId: result.providerId,
      requestId: result.requestId,
      assignmentMode: result.assignmentMode,
      status: 'REJECTED',
      remainingSeconds: 0,
      message: result.message,
    });
    if (result.nextDispatch) {
      emitDispatchResultEvent(result.nextDispatch, true);
    }
  }

  return result;
}
