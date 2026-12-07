import crypto from 'crypto';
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
import type { DbRow } from '../db.ts';
import { emitRealtimeEvent } from '../realtime.ts';
import {
  ADMIN_ROLES,
  HttpError,
  getJwtSecret,
  hashPassword,
  writeAdminAuditLog,
} from './adminAuth.ts';
import type { AdminPrincipal } from './adminAuth.ts';
import { ensureAdminSchema } from './adminSchema.ts';
import { extractDoctorAndNotes, extractFileUrlAndName } from './catalogService.ts';
import { dispatchNextProviderForVisitInDb } from './dispatchService.ts';

const VALID_PROVIDER_VERIFICATION_STATUSES = new Set([
  'unverified',
  'pending_review',
  'under_review',
  'approved',
  'rejected',
  'suspended',
]);
const VALID_USER_ACCOUNT_STATUSES = new Set(['active', 'suspended', 'deactivated']);
const ADMIN_ROLE_SET = new Set<string>(ADMIN_ROLES);

function fernetEncrypt(plaintext: string): string {
  const key = crypto.createHash('sha256').update(getJwtSecret(), 'utf8').digest();
  const signingKey = key.subarray(0, 16);
  const encryptionKey = key.subarray(16, 32);

  const version = Buffer.from([0x80]);
  const timestamp = Buffer.alloc(8);
  timestamp.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)), 0);
  const iv = crypto.randomBytes(16);

  const cipher = crypto.createCipheriv('aes-128-cbc', encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);

  const body = Buffer.concat([version, timestamp, iv, ciphertext]);
  const hmac = crypto.createHmac('sha256', signingKey).update(body).digest();
  return Buffer.concat([body, hmac])
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function maskAccountNumber(raw: string): string {
  const clean = (raw || '').replace(/\s+/g, '');
  if (clean.length <= 4) return `XXXX${clean}`;
  return `${'X'.repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
}

function pagination(page: number, limit: number, total: number) {
  const totalPages = total > 0 ? Math.max(1, Math.ceil(total / limit)) : 1;
  return { page, limit, total, totalPages };
}

export async function getOverviewMetrics(): Promise<Record<string, any>> {
  await ensureAdminSchema();
  return withConnection(async (conn) => {
    const [
      activeRow,
      stuckRow,
      kycRow,
      docsRow,
      gmvRow,
      usersRow,
      feedbackRow,
      stuckBookings,
      pendingProviders,
    ] = await Promise.all([
      queryOne(
        conn,
        `SELECT COUNT(*) AS cnt FROM bookings WHERE LOWER(status) NOT IN ('completed', 'cancelled');`
      ),
      queryOne(
        conn,
        `SELECT COUNT(*) AS cnt FROM bookings
         WHERE LOWER(status) IN ('requested','searching','assigning','awaiting_provider_approval','reassigning','provider_cancelled','no_provider_available','pending');`
      ),
      queryOne(
        conn,
        `SELECT COUNT(*) AS cnt FROM providers
         WHERE COALESCE(verification_status, 'pending_review') IN ('unverified','pending_review','under_review');`
      ),
      queryOne(conn, `SELECT COUNT(*) AS cnt FROM provider_documents WHERE status = 'pending_review';`),
      queryOne(
        conn,
        `SELECT
           COALESCE(SUM(CASE WHEN LOWER(status) <> 'cancelled' THEN total_amount ELSE 0 END), 0) AS total_gmv,
           COALESCE(SUM(CASE WHEN DATE(created_at) = CURDATE() AND LOWER(status) <> 'cancelled' THEN total_amount ELSE 0 END), 0) AS today_gmv,
           COUNT(*) AS total_bookings
         FROM bookings;`
      ),
      queryOne(
        conn,
        `SELECT
           SUM(CASE WHEN role = 'patient' THEN 1 ELSE 0 END) AS patient_count,
           SUM(CASE WHEN role = 'provider' THEN 1 ELSE 0 END) AS provider_count
         FROM users;`
      ),
      queryOne(conn, 'SELECT COUNT(*) AS low_ratings FROM visit_reviews WHERE rating <= 2;'),
      queryAll(
        conn,
        `SELECT id, patient_name, service_name, status, assignment_mode, total_amount, created_at, delivery_address
         FROM bookings
         WHERE LOWER(status) IN ('requested','searching','assigning','awaiting_provider_approval','reassigning','provider_cancelled','no_provider_available','pending')
         ORDER BY created_at ASC
         LIMIT 6;`
      ),
      queryAll(
        conn,
        `SELECT p.id, p.title, p.verification_status, p.created_at, u.name, u.email,
                (SELECT COUNT(*) FROM provider_documents pd WHERE pd.provider_id = p.id AND pd.status = 'pending_review') AS pending_docs
         FROM providers p
         JOIN users u ON p.user_id = u.uid
         WHERE COALESCE(p.verification_status, 'pending_review') IN ('unverified','pending_review','under_review')
            OR EXISTS (SELECT 1 FROM provider_documents pd2 WHERE pd2.provider_id = p.id AND pd2.status = 'pending_review')
         ORDER BY p.created_at DESC
         LIMIT 6;`
      ),
    ]);

    return {
      kpis: {
        activeVisits: Number(activeRow?.cnt || 0),
        needsAttentionVisits: Number(stuckRow?.cnt || 0),
        pendingProviderKyc: Number(kycRow?.cnt || 0),
        pendingDocuments: Number(docsRow?.cnt || 0),
        todayGmvInr: num(gmvRow?.today_gmv),
        totalGmvInr: num(gmvRow?.total_gmv),
        totalBookings: Number(gmvRow?.total_bookings || 0),
        totalPatients: Number(usersRow?.patient_count || 0),
        totalProviders: Number(usersRow?.provider_count || 0),
        lowRatingAlerts: Number(feedbackRow?.low_ratings || 0),
      },
      actionQueue: {
        stuckBookings: stuckBookings.map((r) => ({
          id: r.id,
          patientName: r.patient_name || 'Patient',
          serviceName: r.service_name || 'Home Care Visit',
          status: r.status,
          assignmentMode: r.assignment_mode || 'AUTO',
          totalAmount: num(r.total_amount),
          deliveryAddress: r.delivery_address || '',
          createdAt: safeIsoUtc(r.created_at),
        })),
        pendingProviders: pendingProviders.map((r) => ({
          id: r.id,
          name: r.name || 'Clinician',
          email: r.email || '',
          title: r.title || '',
          verificationStatus: r.verification_status || 'pending_review',
          pendingDocs: Number(r.pending_docs || 0),
          createdAt: safeIsoUtc(r.created_at),
        })),
      },
    };
  });
}

export async function listProvidersForVerification(opts: {
  statusFilter?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<Record<string, any>> {
  await ensureAdminSchema();
  const { statusFilter = 'all', search = '', page = 1, limit = 20 } = opts;
  const clauses: string[] = [];
  const params: unknown[] = [];

  const normStatus = (statusFilter || 'all').trim().toLowerCase();
  if (normStatus && normStatus !== 'all') {
    if (normStatus === 'queue') {
      clauses.push(
        "COALESCE(p.verification_status, 'pending_review') IN ('unverified','pending_review','under_review')"
      );
    } else if (VALID_PROVIDER_VERIFICATION_STATUSES.has(normStatus)) {
      clauses.push("COALESCE(p.verification_status, 'pending_review') = ?");
      params.push(normStatus);
    }
  }

  const cleanSearch = (search || '').trim();
  if (cleanSearch) {
    const like = `%${cleanSearch}%`;
    clauses.push(
      '(u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ? OR p.id LIKE ? OR p.title LIKE ?)'
    );
    params.push(like, like, like, like, like);
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const offset = (page - 1) * limit;

  return withConnection(async (conn) => {
    const countRow = await queryOne(
      conn,
      `SELECT COUNT(*) AS cnt FROM providers p JOIN users u ON p.user_id = u.uid ${whereSql};`,
      params
    );
    const total = Number(countRow?.cnt || 0);

    const rows = await queryAll(
      conn,
      `SELECT p.id, p.user_id, p.title, p.avatar, p.experience_years, p.is_available,
              p.current_location_name, p.hourly_rate, p.bio, p.average_rating, p.total_reviews,
              p.verification_status, p.verified_by, p.verified_at, p.rejection_reason,
              p.license_expires_at, p.commission_rate_pct, p.cash_credit_limit_paise, p.created_at,
              u.name, u.email, u.phone, u.account_status,
              pp.profession, pp.licence_number, pp.issuing_body, pp.qualifications
       FROM providers p
       JOIN users u ON p.user_id = u.uid
       LEFT JOIN provider_profiles pp ON pp.user_id = p.user_id
       ${whereSql}
       ORDER BY
         CASE COALESCE(p.verification_status, 'pending_review')
           WHEN 'pending_review' THEN 0
           WHEN 'under_review' THEN 1
           WHEN 'unverified' THEN 2
           WHEN 'rejected' THEN 3
           WHEN 'suspended' THEN 4
           ELSE 5
         END ASC,
         p.created_at DESC
       LIMIT ? OFFSET ?;`,
      [...params, limit, offset]
    );

    const provIds = rows.map((r) => String(r.id));
    const docsByProv: Record<string, Record<string, any>[]> = {};
    const bankByProv: Record<string, Record<string, any>> = {};
    const logsByProv: Record<string, Record<string, any>[]> = {};
    const skillsByProv: Record<string, Record<string, any>[]> = {};

    if (provIds.length) {
      const ph = provIds.map(() => '?').join(', ');
      const [docRows, bankRows, skillRows, logRows] = await Promise.all([
        queryAll(
          conn,
          `SELECT id, provider_id, doc_type, file_name, uploaded_at, status,
                  rejection_reason, expiry_date, document_expiry_date, reviewed_by, reviewed_at, review_notes
           FROM provider_documents
           WHERE provider_id IN (${ph})
           ORDER BY uploaded_at DESC;`,
          provIds
        ),
        queryAll(
          conn,
          `SELECT id, provider_id, account_holder_name, account_number_masked,
                  ifsc_code, upi_id, pan_number, penny_drop_status, verified_by, verified_at, created_at
           FROM provider_bank_accounts
           WHERE provider_id IN (${ph});`,
          provIds
        ),
        queryAll(
          conn,
          `SELECT ps.provider_id, ps.skill_id, ps.proficiency_level, ps.is_verified, cs.skill_name
           FROM provider_skills ps
           JOIN clinical_skills cs ON ps.skill_id = cs.id
           WHERE ps.provider_id IN (${ph});`,
          provIds
        ),
        queryAll(
          conn,
          `SELECT pvl.id, pvl.provider_id, pvl.document_id, pvl.previous_status, pvl.new_status,
                  pvl.actor_user_id, pvl.notes, pvl.created_at, u.name AS actor_name
           FROM provider_verification_logs pvl
           LEFT JOIN users u ON pvl.actor_user_id = u.uid
           WHERE pvl.provider_id IN (${ph})
           ORDER BY pvl.created_at DESC
           LIMIT 60;`,
          provIds
        ),
      ]);

      for (const d of docRows) {
        const pid = String(d.provider_id);
        if (!docsByProv[pid]) docsByProv[pid] = [];
        docsByProv[pid].push({
          id: d.id,
          docType: d.doc_type,
          fileName: d.file_name,
          uploadedAt: safeIsoUtc(d.uploaded_at),
          status: d.status || 'pending_review',
          rejectionReason: d.rejection_reason ?? null,
          documentExpiryDate: safeIsoUtc(d.document_expiry_date || d.expiry_date),
          reviewedBy: d.reviewed_by ?? null,
          reviewedAt: safeIsoUtc(d.reviewed_at),
          reviewNotes: d.review_notes ?? null,
        });
      }
      for (const b of bankRows) {
        bankByProv[String(b.provider_id)] = {
          id: b.id,
          accountHolderName: b.account_holder_name,
          accountNumberMasked: b.account_number_masked,
          ifscCode: b.ifsc_code,
          upiId: b.upi_id || '',
          panNumber: b.pan_number,
          pennyDropStatus: b.penny_drop_status || 'pending',
          verifiedBy: b.verified_by ?? null,
          verifiedAt: safeIsoUtc(b.verified_at),
        };
      }
      for (const s of skillRows) {
        const pid = String(s.provider_id);
        if (!skillsByProv[pid]) skillsByProv[pid] = [];
        skillsByProv[pid].push({
          skillId: s.skill_id,
          skillName: s.skill_name,
          proficiencyLevel: s.proficiency_level || 'experienced',
          isVerified: Boolean(s.is_verified),
        });
      }
      for (const l of logRows) {
        const pid = String(l.provider_id);
        if (!logsByProv[pid]) logsByProv[pid] = [];
        logsByProv[pid].push({
          id: l.id,
          documentId: l.document_id ?? null,
          previousStatus: l.previous_status ?? null,
          newStatus: l.new_status ?? null,
          actorUserId: l.actor_user_id ?? null,
          actorName: l.actor_name || 'Admin',
          notes: l.notes ?? null,
          createdAt: safeIsoUtc(l.created_at),
        });
      }
    }

    const items = rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      name: r.name || 'Clinician',
      email: r.email || '',
      phone: r.phone || '',
      title: r.title || '',
      avatar: r.avatar || '',
      experienceYears: Number.parseInt(String(r.experience_years || 1), 10) || 1,
      isAvailable: Boolean(r.is_available),
      currentLocationName: r.current_location_name || '',
      hourlyRate: Number.parseInt(String(r.hourly_rate || 0), 10) || 0,
      bio: r.bio || '',
      averageRating:
        r.average_rating !== null && r.average_rating !== undefined ? num(r.average_rating) : null,
      totalReviews: Number.parseInt(String(r.total_reviews || 0), 10) || 0,
      accountStatus: r.account_status || 'active',
      verificationStatus: r.verification_status || 'pending_review',
      verifiedBy: r.verified_by ?? null,
      verifiedAt: safeIsoUtc(r.verified_at),
      rejectionReason: r.rejection_reason ?? null,
      licenseExpiresAt: safeIsoUtc(r.license_expires_at),
      commissionRatePct: num(r.commission_rate_pct, 15.0),
      cashCreditLimitInr:
        Math.round((Number.parseInt(String(r.cash_credit_limit_paise || 500000), 10) / 100) * 100) /
        100,
      profession: r.profession || 'nurse',
      licenceNumber: r.licence_number || '',
      issuingBody: r.issuing_body || '',
      qualifications: r.qualifications || '',
      documents: docsByProv[r.id] || [],
      bankAccount: bankByProv[r.id] ?? null,
      skills: skillsByProv[r.id] || [],
      verificationLogs: logsByProv[r.id] || [],
      createdAt: safeIsoUtc(r.created_at),
    }));

    return { items, ...pagination(page, limit, total) };
  });
}

function parseYyyyMmDd(raw: string | null | undefined, fieldLabel: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new HttpError(400, `${fieldLabel} must be YYYY-MM-DD format.`);
  }
  const d = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== trimmed) {
    throw new HttpError(400, `${fieldLabel} must be YYYY-MM-DD format.`);
  }
  return trimmed;
}

export async function verifyProviderAccount(opts: {
  admin: AdminPrincipal;
  providerId: string;
  verificationStatus: string;
  rejectionReason?: string | null;
  licenseExpiresAt?: string | null;
  commissionRatePct?: number | null;
  notes?: string | null;
}): Promise<Record<string, any>> {
  await ensureAdminSchema();
  const {
    admin,
    providerId,
    verificationStatus,
    rejectionReason = null,
    licenseExpiresAt = null,
    commissionRatePct = null,
    notes = null,
  } = opts;
  const nextStatus = (verificationStatus || '').trim().toLowerCase();
  if (!VALID_PROVIDER_VERIFICATION_STATUSES.has(nextStatus)) {
    throw new HttpError(400, 'Invalid verificationStatus.');
  }
  if (['rejected', 'suspended'].includes(nextStatus) && !(rejectionReason || notes || '').trim()) {
    throw new HttpError(400, 'A rejection or suspension reason is required.');
  }
  const parsedExpiry = parseYyyyMmDd(licenseExpiresAt, 'licenseExpiresAt');

  await withTransaction(async (conn) => {
    const prov = await queryOne(
      conn,
      'SELECT id, user_id, verification_status, is_available, license_expires_at, commission_rate_pct FROM providers WHERE id = ? LIMIT 1 FOR UPDATE;',
      [providerId]
    );
    if (!prov) throw new HttpError(404, 'Provider not found.');

    const prevStatus = String(prov.verification_status || 'pending_review');
    const reasonVal = (rejectionReason || notes || '').trim() || null;
    const isAvail = ['rejected', 'suspended'].includes(nextStatus)
      ? 0
      : nextStatus === 'approved'
      ? 1
      : prov.is_available;

    await executeStmt(
      conn,
      `UPDATE providers
       SET verification_status = ?,
           verified_by = ?,
           verified_at = CASE WHEN ? = 'approved' THEN NOW() ELSE verified_at END,
           rejection_reason = ?,
           license_expires_at = COALESCE(?, license_expires_at),
           commission_rate_pct = COALESCE(?, commission_rate_pct),
           is_available = ?
       WHERE id = ?;`,
      [
        nextStatus,
        admin.uid,
        nextStatus,
        ['rejected', 'suspended', 'under_review'].includes(nextStatus) ? reasonVal : null,
        parsedExpiry,
        commissionRatePct,
        isAvail,
        providerId,
      ]
    );

    if (nextStatus === 'approved') {
      await executeStmt(
        conn,
        'UPDATE provider_skills SET is_verified = 1, verified_at = COALESCE(verified_at, NOW()) WHERE provider_id = ?;',
        [providerId]
      );
    }

    const logId = `pvl-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    await executeStmt(
      conn,
      `INSERT INTO provider_verification_logs
         (id, provider_id, previous_status, new_status, actor_user_id, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NOW());`,
      [logId, providerId, prevStatus, nextStatus, admin.uid, reasonVal || `Status set to ${nextStatus}`]
    );

    await writeAdminAuditLog(conn, {
      admin,
      action: `PROVIDER_${nextStatus.toUpperCase()}`,
      targetType: 'provider',
      targetId: providerId,
      beforeState: {
        verification_status: prevStatus,
        is_available: Boolean(prov.is_available),
      },
      afterState: {
        verification_status: nextStatus,
        is_available: Boolean(isAvail),
        license_expires_at: parsedExpiry || safeIsoUtc(prov.license_expires_at),
      },
      reason: reasonVal,
    });
  });

  return {
    success: true,
    providerId,
    verificationStatus: nextStatus,
    verifiedBy: admin.uid,
  };
}

export async function verifyProviderDocumentAdmin(opts: {
  admin: AdminPrincipal;
  providerId: string;
  docId: string;
  status: string;
  rejectionReason?: string | null;
  documentExpiryDate?: string | null;
  reviewNotes?: string | null;
}): Promise<Record<string, any>> {
  await ensureAdminSchema();
  const {
    admin,
    providerId,
    docId,
    status,
    rejectionReason = null,
    documentExpiryDate = null,
    reviewNotes = null,
  } = opts;

  const normStatus = (status || '').trim().toLowerCase();
  if (!['verified', 'rejected', 'pending_review'].includes(normStatus)) {
    throw new HttpError(
      400,
      'Invalid document status. Expected verified, rejected, or pending_review.'
    );
  }
  if (normStatus === 'rejected' && !(rejectionReason || reviewNotes || '').trim()) {
    throw new HttpError(400, 'Rejection reason is required when rejecting a document.');
  }
  const parsedExpiry = parseYyyyMmDd(documentExpiryDate, 'documentExpiryDate');

  await withTransaction(async (conn) => {
    const doc = await queryOne(
      conn,
      'SELECT id, provider_id, doc_type, status, rejection_reason FROM provider_documents WHERE id = ? AND provider_id = ? LIMIT 1 FOR UPDATE;',
      [docId, providerId]
    );
    if (!doc) throw new HttpError(404, 'Provider document not found.');

    const prevStatus = String(doc.status || 'pending_review');
    const reasonVal = (rejectionReason || '').trim() || null;
    const notesVal = (reviewNotes || reasonVal || '').trim() || null;

    await executeStmt(
      conn,
      `UPDATE provider_documents
       SET status = ?,
           rejection_reason = ?,
           document_expiry_date = COALESCE(?, document_expiry_date),
           expiry_date = COALESCE(?, expiry_date),
           reviewed_by = ?,
           reviewed_at = NOW(),
           review_notes = ?
       WHERE id = ?;`,
      [
        normStatus,
        normStatus === 'rejected' ? reasonVal : null,
        parsedExpiry,
        parsedExpiry,
        admin.uid,
        notesVal,
        docId,
      ]
    );

    const logId = `pvl-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    await executeStmt(
      conn,
      `INSERT INTO provider_verification_logs
         (id, provider_id, document_id, previous_status, new_status, actor_user_id, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW());`,
      [logId, providerId, docId, prevStatus, normStatus, admin.uid, notesVal]
    );

    await writeAdminAuditLog(conn, {
      admin,
      action: `PROVIDER_DOC_${normStatus.toUpperCase()}`,
      targetType: 'provider_document',
      targetId: docId,
      beforeState: {
        status: prevStatus,
        provider_id: providerId,
        doc_type: doc.doc_type,
      },
      afterState: {
        status: normStatus,
        document_expiry_date: parsedExpiry,
      },
      reason: notesVal,
    });
  });

  return { success: true, documentId: docId, providerId, status: normStatus };
}

export async function upsertAndVerifyProviderBank(opts: {
  admin: AdminPrincipal;
  providerId: string;
  accountHolderName: string;
  accountNumber?: string | null;
  ifscCode: string;
  upiId?: string | null;
  panNumber: string;
  pennyDropStatus?: string;
}): Promise<Record<string, any>> {
  await ensureAdminSchema();
  const {
    admin,
    providerId,
    accountHolderName,
    accountNumber = null,
    ifscCode,
    upiId = null,
    panNumber,
    pennyDropStatus = 'verified',
  } = opts;

  const holder = (accountHolderName || '').trim();
  const ifsc = (ifscCode || '').trim().toUpperCase();
  const pan = (panNumber || '').trim().toUpperCase();
  const pdStatus = (pennyDropStatus || 'pending').trim().toLowerCase();

  if (!holder || !ifsc || !pan) {
    throw new HttpError(400, 'Account holder name, IFSC code, and PAN number are required.');
  }
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
    throw new HttpError(400, 'Invalid IFSC code format (expected 11 chars like HDFC0001234).');
  }
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) {
    throw new HttpError(400, 'Invalid PAN format (expected 10 chars like ABCDE1234F).');
  }
  if (!['pending', 'verified', 'failed'].includes(pdStatus)) {
    throw new HttpError(400, 'Invalid pennyDropStatus.');
  }

  return withTransaction(async (conn) => {
    const prov = await queryOne(conn, 'SELECT id FROM providers WHERE id = ? LIMIT 1;', [
      providerId,
    ]);
    if (!prov) throw new HttpError(404, 'Provider not found.');

    const existing = await queryOne(
      conn,
      'SELECT * FROM provider_bank_accounts WHERE provider_id = ? LIMIT 1 FOR UPDATE;',
      [providerId]
    );

    let masked: string;
    let encrypted: string | null;
    if (accountNumber && accountNumber.trim()) {
      const cleanAcct = accountNumber.trim().replace(/\s+/g, '');
      if (cleanAcct.length < 6) {
        throw new HttpError(400, 'Bank account number is too short.');
      }
      masked = maskAccountNumber(cleanAcct);
      encrypted = fernetEncrypt(cleanAcct);
    } else if (existing) {
      masked = String(existing.account_number_masked);
      encrypted = existing.account_number_encrypted ?? null;
    } else {
      throw new HttpError(400, 'Bank account number is required for initial KYC.');
    }

    const bankId = existing
      ? String(existing.id)
      : `bnk-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const cleanUpi = (upiId || '').trim() || null;

    if (existing) {
      await executeStmt(
        conn,
        `UPDATE provider_bank_accounts
         SET account_holder_name = ?,
             account_number_masked = ?,
             account_number_encrypted = ?,
             ifsc_code = ?,
             upi_id = ?,
             pan_number = ?,
             penny_drop_status = ?,
             verified_by = CASE WHEN ? = 'verified' THEN ? ELSE verified_by END,
             verified_at = CASE WHEN ? = 'verified' THEN NOW() ELSE verified_at END
         WHERE id = ?;`,
        [
          holder,
          masked,
          encrypted,
          ifsc,
          cleanUpi,
          pan,
          pdStatus,
          pdStatus,
          admin.uid,
          pdStatus,
          bankId,
        ]
      );
    } else {
      await executeStmt(
        conn,
        `INSERT INTO provider_bank_accounts
           (id, provider_id, account_holder_name, account_number_masked, account_number_encrypted,
            ifsc_code, upi_id, pan_number, penny_drop_status, verified_by, verified_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW());`,
        [
          bankId,
          providerId,
          holder,
          masked,
          encrypted,
          ifsc,
          cleanUpi,
          pan,
          pdStatus,
          pdStatus === 'verified' ? admin.uid : null,
          pdStatus === 'verified'
            ? new Date().toISOString().slice(0, 19).replace('T', ' ')
            : null,
        ]
      );
    }

    await writeAdminAuditLog(conn, {
      admin,
      action: 'PROVIDER_BANK_KYC_UPDATED',
      targetType: 'provider_bank_account',
      targetId: providerId,
      beforeState: existing
        ? {
            ifsc_code: existing.ifsc_code,
            pan_number: existing.pan_number,
            penny_drop_status: existing.penny_drop_status,
          }
        : null,
      afterState: {
        account_holder_name: holder,
        account_number_masked: masked,
        ifsc_code: ifsc,
        pan_number: pan,
        penny_drop_status: pdStatus,
      },
    });

    return {
      success: true,
      bankAccount: {
        id: bankId,
        providerId,
        accountHolderName: holder,
        accountNumberMasked: masked,
        ifscCode: ifsc,
        upiId: (upiId || '').trim(),
        panNumber: pan,
        pennyDropStatus: pdStatus,
      },
    };
  });
}

export async function listAdminBookings(opts: {
  bucket?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<Record<string, any>> {
  await ensureAdminSchema();
  const { bucket = 'all', search = '', page = 1, limit = 20 } = opts;
  const clauses: string[] = [];
  const params: unknown[] = [];

  const normBucket = (bucket || 'all').trim().toLowerCase();
  if (normBucket === 'needs_attention') {
    clauses.push(
      "LOWER(b.status) IN ('requested','searching','assigning','awaiting_provider_approval','reassigning','provider_cancelled','no_provider_available','pending')"
    );
  } else if (normBucket === 'active') {
    clauses.push(
      "LOWER(b.status) IN ('accepted','assigned','confirmed','enroute','en_route','on_the_way','arriving','arrived','in_progress','service_started','awaiting_completion_confirmation')"
    );
  } else if (normBucket === 'completed') {
    clauses.push("LOWER(b.status) = 'completed'");
  } else if (normBucket === 'cancelled') {
    clauses.push("LOWER(b.status) = 'cancelled'");
  }

  const cleanSearch = (search || '').trim();
  if (cleanSearch) {
    const like = `%${cleanSearch}%`;
    clauses.push(
      "(b.id LIKE ? OR b.patient_name LIKE ? OR b.patient_phone LIKE ? OR b.service_name LIKE ? OR COALESCE(b.provider_name, '') LIKE ?)"
    );
    params.push(like, like, like, like, like);
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const offset = (page - 1) * limit;

  return withConnection(async (conn) => {
    const countRow = await queryOne(
      conn,
      `SELECT COUNT(*) AS cnt FROM bookings b ${whereSql};`,
      params
    );
    const total = Number(countRow?.cnt || 0);

    const rows = await queryAll(
      conn,
      `SELECT b.*, u_prov.name AS live_provider_name, p.title AS provider_title,
              (SELECT COUNT(*) FROM prescriptions rx WHERE rx.booking_id = b.id) AS rx_count
       FROM bookings b
       LEFT JOIN providers p ON b.provider_id = p.id
       LEFT JOIN users u_prov ON p.user_id = u_prov.uid
       ${whereSql}
       ORDER BY b.created_at DESC
       LIMIT ? OFFSET ?;`,
      [...params, limit, offset]
    );

    const items = rows.map((r) => ({
      id: r.id,
      patientId: r.patient_id,
      patientName: r.patient_name || 'Patient',
      patientPhone: r.patient_phone || '',
      providerId: r.provider_id,
      providerName: r.live_provider_name || r.provider_name || null,
      providerTitle: r.provider_title || null,
      serviceName: r.service_name || 'Home Visit',
      deliveryAddress: r.delivery_address || '',
      status: r.status || 'requested',
      assignmentMode: r.assignment_mode || 'AUTO',
      totalAmount: num(r.total_amount),
      paymentMethod: r.payment_method || 'upi',
      paymentStatus: r.payment_status || 'pending',
      startServiceOtp: r.start_service_otp,
      isCompletedByPatient: Boolean(r.is_completed_by_patient),
      isCompletedByProvider: Boolean(r.is_completed_by_provider),
      rxCount: Number(r.rx_count || 0),
      scheduledDate: safeIsoUtc(r.scheduled_date),
      timeSlot: r.time_slot || '',
      createdAt: safeIsoUtc(r.created_at),
    }));

    return { items, ...pagination(page, limit, total) };
  });
}

export async function getAdminBookingTimeline(
  admin: AdminPrincipal,
  bookingId: string
): Promise<Record<string, any>> {
  await ensureAdminSchema();
  return withTransaction(async (conn) => {
    const b = await queryOne(
      conn,
      `SELECT b.*, u_prov.name AS live_provider_name, p.title AS provider_title, u_prov.phone AS provider_phone
       FROM bookings b
       LEFT JOIN providers p ON b.provider_id = p.id
       LEFT JOIN users u_prov ON p.user_id = u_prov.uid
       WHERE b.id = ?
       LIMIT 1;`,
      [bookingId]
    );
    if (!b) throw new HttpError(404, 'Booking not found.');

    const [history, attempts, rxRows, vitalsRows, eligibleProviders] = await Promise.all([
      queryAll(
        conn,
        `SELECT id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at
         FROM booking_status_history
         WHERE booking_id = ?
         ORDER BY created_at ASC, id ASC;`,
        [bookingId]
      ),
      queryAll(
        conn,
        `SELECT vda.id, vda.provider_id, vda.attempt_number, vda.pass_number, vda.outcome,
                vda.requested_at, vda.expires_at, vda.responded_at, u.name AS provider_name
         FROM visit_dispatch_attempts vda
         LEFT JOIN providers p ON vda.provider_id = p.id
         LEFT JOIN users u ON p.user_id = u.uid
         WHERE vda.visit_id = ?
         ORDER BY vda.pass_number ASC, vda.attempt_number ASC, vda.requested_at ASC;`,
        [bookingId]
      ),
      queryAll(
        conn,
        `SELECT id, medication_name, dosage, frequency, instructions, duration_days, issued_at
         FROM prescriptions
         WHERE booking_id = ?
         ORDER BY issued_at DESC;`,
        [bookingId]
      ),
      queryAll(
        conn,
        `SELECT id, blood_pressure_sys, blood_pressure_dia, heart_rate, temperature_c, spo2, glucose_mg_dl, recorded_at
         FROM patient_vitals_history
         WHERE booking_id = ?
         ORDER BY recorded_at DESC;`,
        [bookingId]
      ),
      queryAll(
        conn,
        `SELECT p.id, u.name, p.title, p.is_available, p.verification_status, p.current_location_name
         FROM providers p
         JOIN users u ON p.user_id = u.uid
         WHERE COALESCE(p.verification_status, 'pending_review') = 'approved'
           AND COALESCE(u.account_status, 'active') = 'active'
         ORDER BY p.is_available DESC, u.name ASC
         LIMIT 50;`
      ),
    ]);

    await writeAdminAuditLog(conn, {
      admin,
      action: 'PATIENT_PHI_VIEWED',
      targetType: 'booking',
      targetId: bookingId,
      afterState: { rx_count: rxRows.length, vitals_count: vitalsRows.length },
      reason: 'Admin opened Visit Inspector Drawer',
    });

    const prescriptions = rxRows.map((r) => {
      const [doc, cleanNotes] = extractDoctorAndNotes(r.instructions);
      const [fileUrl, fileName, strippedNotes] = extractFileUrlAndName(cleanNotes);
      return {
        id: r.id,
        medicationName: r.medication_name,
        doctor: doc,
        dosage: r.dosage,
        frequency: r.frequency,
        instructions: strippedNotes || cleanNotes,
        fileUrl,
        fileName,
        issuedAt: safeIsoUtc(r.issued_at),
      };
    });

    return {
      booking: {
        id: b.id,
        patientId: b.patient_id,
        patientName: b.patient_name || 'Patient',
        patientPhone: b.patient_phone || '',
        deliveryAddress: b.delivery_address || '',
        providerId: b.provider_id,
        providerName: b.live_provider_name || b.provider_name,
        providerTitle: b.provider_title,
        serviceName: b.service_name,
        status: b.status,
        assignmentMode: b.assignment_mode || 'AUTO',
        totalAmount: num(b.total_amount),
        subtotal: num(b.subtotal),
        platformFee: num(b.platform_fee),
        discount: num(b.discount),
        paymentMethod: b.payment_method,
        paymentStatus: b.payment_status,
        medicalNotes: b.medical_notes || '',
        startServiceOtp: b.start_service_otp,
        isCompletedByPatient: Boolean(b.is_completed_by_patient),
        isCompletedByProvider: Boolean(b.is_completed_by_provider),
        cancelReason: b.cancel_reason,
        cancelledBy: b.cancelled_by,
        bookingItems: safeJsonParse(b.booking_items) || [],
        createdAt: safeIsoUtc(b.created_at),
      },
      statusHistory: history.map((h) => ({
        id: h.id,
        fromStatus: h.from_status,
        toStatus: h.to_status,
        changedByUserId: h.changed_by_user_id,
        changedByRole: h.changed_by_role,
        reasonNotes: h.reason_notes,
        createdAt: safeIsoUtc(h.created_at),
      })),
      dispatchAttempts: attempts.map((a) => ({
        id: a.id,
        providerId: a.provider_id,
        providerName: a.provider_name || a.provider_id,
        attemptNumber: Number.parseInt(String(a.attempt_number || 1), 10) || 1,
        passNumber: Number.parseInt(String(a.pass_number || 1), 10) || 1,
        outcome: a.outcome,
        requestedAt: safeIsoUtc(a.requested_at),
        respondedAt: safeIsoUtc(a.responded_at),
      })),
      prescriptions,
      vitalsHistory: vitalsRows.map((v) => ({
        id: v.id,
        bpSystolic: v.blood_pressure_sys,
        bpDiastolic: v.blood_pressure_dia,
        heartRateBpm: v.heart_rate,
        temperatureCelsius:
          v.temperature_c !== null && v.temperature_c !== undefined ? num(v.temperature_c) : null,
        spo2Pct: v.spo2,
        bloodGlucoseMgdl: v.glucose_mg_dl,
        recordedAt: safeIsoUtc(v.recorded_at),
      })),
      eligibleProviders: eligibleProviders.map((ep) => ({
        id: ep.id,
        name: ep.name,
        title: ep.title || '',
        isAvailable: Boolean(ep.is_available),
        location: ep.current_location_name || '',
      })),
    };
  });
}

export async function reassignBookingProviderAdmin(opts: {
  admin: AdminPrincipal;
  bookingId: string;
  providerId?: string | null;
  mode?: string;
  reason?: string;
}): Promise<Record<string, any>> {
  await ensureAdminSchema();
  const {
    admin,
    bookingId,
    providerId = null,
    mode = 'MANUAL',
    reason = 'Admin operational reassignment',
  } = opts;
  const normMode = (mode || 'MANUAL').trim().toUpperCase();
  if (normMode !== 'AUTO' && normMode !== 'MANUAL') {
    throw new HttpError(400, 'mode must be AUTO or MANUAL.');
  }
  if (normMode === 'MANUAL' && !(providerId || '').trim()) {
    throw new HttpError(400, 'providerId is required for manual reassignment.');
  }

  const emitRes = await withTransaction(async (conn) => {
    const b = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? LIMIT 1 FOR UPDATE;', [
      bookingId,
    ]);
    if (!b) throw new HttpError(404, 'Booking not found.');
    const curStatus = String(b.status || '').toLowerCase();
    if (curStatus === 'completed' || curStatus === 'cancelled') {
      throw new HttpError(409, `Cannot reassign a ${curStatus} booking.`);
    }

    const prevProvId = b.provider_id;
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

    if (normMode === 'MANUAL' && providerId) {
      const prov = await queryOne(
        conn,
        `SELECT p.id, u.name, p.verification_status, u.account_status
         FROM providers p
         JOIN users u ON p.user_id = u.uid
         WHERE p.id = ?
         LIMIT 1;`,
        [providerId]
      );
      if (!prov) throw new HttpError(404, 'Target provider not found.');
      if (
        (prov.verification_status || 'pending_review') !== 'approved' ||
        (prov.account_status || 'active') !== 'active'
      ) {
        throw new HttpError(
          409,
          'Target provider must be approved and active before assignment.'
        );
      }

      const otpVal = b.start_service_otp || String(1000 + crypto.randomInt(0, 9000));
      await executeStmt(
        conn,
        `UPDATE bookings
         SET provider_id = ?,
             provider_name = ?,
             assignment_mode = 'MANUAL',
             status = 'accepted',
             start_service_otp = ?
         WHERE id = ?;`,
        [providerId, prov.name, otpVal, bookingId]
      );
      await executeStmt(
        conn,
        `INSERT INTO booking_status_history
           (booking_id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at)
         VALUES (?, ?, 'accepted', ?, 'admin', ?, NOW());`,
        [bookingId, curStatus, admin.uid, reason]
      );
      await writeAdminAuditLog(conn, {
        admin,
        action: 'BOOKING_REASSIGNED_DIRECT',
        targetType: 'booking',
        targetId: bookingId,
        beforeState: { status: curStatus, provider_id: prevProvId },
        afterState: { status: 'accepted', provider_id: providerId, provider_name: prov.name },
        reason,
      });
      return {
        success: true,
        bookingId,
        status: 'accepted',
        providerId,
        providerName: prov.name,
      };
    }

    await executeStmt(
      conn,
      `UPDATE bookings
       SET assignment_mode = 'AUTO',
           status = 'requested',
           provider_id = NULL,
           provider_name = NULL
       WHERE id = ?;`,
      [bookingId]
    );
    await executeStmt(
      conn,
      `INSERT INTO booking_status_history
         (booking_id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at)
       VALUES (?, ?, 'requested', ?, 'admin', ?, NOW());`,
      [bookingId, curStatus, admin.uid, reason]
    );
    await writeAdminAuditLog(conn, {
      admin,
      action: 'BOOKING_REASSIGNED_AUTO',
      targetType: 'booking',
      targetId: bookingId,
      beforeState: { status: curStatus, provider_id: prevProvId },
      afterState: { status: 'requested', assignment_mode: 'AUTO' },
      reason,
    });
    return null;
  });

  if (normMode === 'AUTO') {
    const dispatchRes = await dispatchNextProviderForVisitInDb(bookingId, {
      ignorePriorTimeouts: true,
    });
    emitRealtimeEvent('booking_updated', {
      bookingId,
      status: dispatchRes.bookingStatus || 'requested',
    });
    return { success: true, bookingId, dispatch: dispatchRes };
  }

  emitRealtimeEvent('booking_updated', { bookingId, status: 'accepted', providerId });
  return emitRes || { success: true, bookingId };
}

export async function overrideBookingStatusAdmin(opts: {
  admin: AdminPrincipal;
  bookingId: string;
  newStatus: string;
  reason: string;
}): Promise<Record<string, any>> {
  await ensureAdminSchema();
  const { admin, bookingId, newStatus, reason } = opts;
  const cleanStatus = (newStatus || '').trim().toLowerCase();
  const cleanReason = (reason || '').trim();
  const allowedOverrideStatuses = new Set([
    'requested',
    'accepted',
    'enroute',
    'arrived',
    'in_progress',
    'completed',
    'cancelled',
  ]);
  if (!allowedOverrideStatuses.has(cleanStatus)) {
    throw new HttpError(400, `Unsupported status '${cleanStatus}'.`);
  }
  if (!cleanReason) {
    throw new HttpError(400, 'An administrative reason is mandatory for status overrides.');
  }

  const prevStatus = await withTransaction(async (conn) => {
    const b = await queryOne(
      conn,
      'SELECT id, status, provider_id, patient_id FROM bookings WHERE id = ? LIMIT 1 FOR UPDATE;',
      [bookingId]
    );
    if (!b) throw new HttpError(404, 'Booking not found.');
    const oldStatus = String(b.status || '');

    if (cleanStatus === 'cancelled') {
      await executeStmt(
        conn,
        `UPDATE bookings
         SET status = 'cancelled',
             cancelled_by = 'admin',
             cancelled_at = NOW(),
             cancel_reason = ?
         WHERE id = ?;`,
        [cleanReason, bookingId]
      );
      await executeStmt(
        conn,
        `UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = NOW() WHERE visit_id = ? AND outcome = 'pending';`,
        [bookingId]
      );
    } else if (cleanStatus === 'completed') {
      await executeStmt(
        conn,
        `UPDATE bookings
         SET status = 'completed',
             is_completed_by_patient = 1,
             is_completed_by_provider = 1,
             completed_by_patient_at = COALESCE(completed_by_patient_at, NOW()),
             completed_by_provider_at = COALESCE(completed_by_provider_at, NOW())
         WHERE id = ?;`,
        [bookingId]
      );
    } else {
      await executeStmt(conn, 'UPDATE bookings SET status = ? WHERE id = ?;', [
        cleanStatus,
        bookingId,
      ]);
    }

    await executeStmt(
      conn,
      `INSERT INTO booking_status_history
         (booking_id, from_status, to_status, changed_by_user_id, changed_by_role, reason_notes, created_at)
       VALUES (?, ?, ?, ?, 'admin', ?, NOW());`,
      [bookingId, oldStatus, cleanStatus, admin.uid, cleanReason]
    );

    await writeAdminAuditLog(conn, {
      admin,
      action: 'BOOKING_STATUS_OVERRIDDEN',
      targetType: 'booking',
      targetId: bookingId,
      beforeState: { status: oldStatus },
      afterState: { status: cleanStatus },
      reason: cleanReason,
    });
    return oldStatus;
  });

  emitRealtimeEvent('booking_updated', { bookingId, status: cleanStatus });
  return { success: true, bookingId, previousStatus: prevStatus, status: cleanStatus };
}

export async function listAdminUsers(opts: {
  roleFilter?: string;
  statusFilter?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<Record<string, any>> {
  await ensureAdminSchema();
  const {
    roleFilter = 'all',
    statusFilter = 'all',
    search = '',
    page = 1,
    limit = 20,
  } = opts;
  const clauses: string[] = [];
  const params: unknown[] = [];

  const normRole = (roleFilter || 'all').trim().toLowerCase();
  if (['patient', 'provider', 'admin'].includes(normRole)) {
    clauses.push('u.role = ?');
    params.push(normRole);
  }
  const normStatus = (statusFilter || 'all').trim().toLowerCase();
  if (VALID_USER_ACCOUNT_STATUSES.has(normStatus)) {
    clauses.push("COALESCE(u.account_status, 'active') = ?");
    params.push(normStatus);
  }
  const cleanSearch = (search || '').trim();
  if (cleanSearch) {
    const like = `%${cleanSearch}%`;
    clauses.push(
      "(u.name LIKE ? OR u.email LIKE ? OR COALESCE(u.phone, '') LIKE ? OR u.uid LIKE ?)"
    );
    params.push(like, like, like, like);
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const offset = (page - 1) * limit;

  return withConnection(async (conn) => {
    const countRow = await queryOne(
      conn,
      `SELECT COUNT(*) AS cnt FROM users u ${whereSql};`,
      params
    );
    const total = Number(countRow?.cnt || 0);
    const rows = await queryAll(
      conn,
      `SELECT u.uid, u.email, u.name, u.phone, u.role, u.admin_role, u.account_status,
              u.is_2fa_enabled, u.suspended_reason, u.suspended_at, u.last_login_at, u.created_at,
              p.id AS provider_id, p.verification_status, p.title AS provider_title,
              (SELECT COUNT(*) FROM bookings b WHERE b.patient_id = u.uid OR b.patient_id IN (SELECT id FROM patients pt WHERE pt.user_id = u.uid)) AS patient_bookings_cnt,
              (SELECT COUNT(*) FROM bookings b2 WHERE b2.provider_id = p.id) AS provider_bookings_cnt
       FROM users u
       LEFT JOIN providers p ON p.user_id = u.uid
       ${whereSql}
       ORDER BY u.created_at DESC
       LIMIT ? OFFSET ?;`,
      [...params, limit, offset]
    );

    const items = rows.map((r) => ({
      uid: r.uid,
      name: r.name || '',
      email: r.email || '',
      phone: r.phone || '',
      role: r.role || 'patient',
      adminRole: r.admin_role ?? null,
      accountStatus: r.account_status || 'active',
      is2faEnabled: Boolean(r.is_2fa_enabled),
      suspendedReason: r.suspended_reason ?? null,
      suspendedAt: safeIsoUtc(r.suspended_at),
      lastLoginAt: safeIsoUtc(r.last_login_at),
      providerId: r.provider_id ?? null,
      providerVerificationStatus: r.verification_status ?? null,
      providerTitle: r.provider_title ?? null,
      bookingsCount:
        r.role === 'provider'
          ? Number(r.provider_bookings_cnt || 0)
          : Number(r.patient_bookings_cnt || 0),
      createdAt: safeIsoUtc(r.created_at),
    }));

    return { items, ...pagination(page, limit, total) };
  });
}

export async function updateUserAccountStatus(opts: {
  admin: AdminPrincipal;
  targetUid: string;
  accountStatus: string;
  reason?: string | null;
}): Promise<Record<string, any>> {
  await ensureAdminSchema();
  const { admin, targetUid, accountStatus, reason = null } = opts;
  const nextStatus = (accountStatus || '').trim().toLowerCase();
  if (!VALID_USER_ACCOUNT_STATUSES.has(nextStatus)) {
    throw new HttpError(400, 'Invalid accountStatus.');
  }
  if (targetUid === admin.uid && nextStatus !== 'active') {
    throw new HttpError(400, 'You cannot suspend or deactivate your own active admin session.');
  }
  if (['suspended', 'deactivated'].includes(nextStatus) && !(reason || '').trim()) {
    throw new HttpError(400, 'A suspension or deactivation reason is required.');
  }
  const cleanReason = (reason || '').trim() || null;

  await withTransaction(async (conn) => {
    const user = await queryOne(
      conn,
      'SELECT uid, role, account_status FROM users WHERE uid = ? LIMIT 1 FOR UPDATE;',
      [targetUid]
    );
    if (!user) throw new HttpError(404, 'User not found.');
    const prevStatus = String(user.account_status || 'active');

    await executeStmt(
      conn,
      `UPDATE users
       SET account_status = ?,
           suspended_reason = ?,
           suspended_at = CASE WHEN ? IN ('suspended','deactivated') THEN NOW() ELSE NULL END
       WHERE uid = ?;`,
      [nextStatus, nextStatus !== 'active' ? cleanReason : null, nextStatus, targetUid]
    );

    if (user.role === 'provider' && nextStatus !== 'active') {
      await executeStmt(conn, 'UPDATE providers SET is_available = 0 WHERE user_id = ?;', [
        targetUid,
      ]);
    }

    await writeAdminAuditLog(conn, {
      admin,
      action: `USER_ACCOUNT_${nextStatus.toUpperCase()}`,
      targetType: 'user',
      targetId: targetUid,
      beforeState: { account_status: prevStatus },
      afterState: { account_status: nextStatus },
      reason: cleanReason,
    });
  });

  return { success: true, uid: targetUid, accountStatus: nextStatus };
}

export async function createOrUpdateAdminStaff(opts: {
  admin: AdminPrincipal;
  name: string;
  email: string;
  adminRole: string;
  password?: string | null;
}): Promise<Record<string, any>> {
  await ensureAdminSchema();
  const { admin, name, email, adminRole, password = null } = opts;
  const cleanName = (name || '').trim();
  const cleanEmail = (email || '').trim().toLowerCase();
  const cleanRole = (adminRole || '').trim().toLowerCase();
  if (!cleanName || !cleanEmail || !cleanEmail.includes('@')) {
    throw new HttpError(400, 'Valid staff name and email are required.');
  }
  if (!ADMIN_ROLE_SET.has(cleanRole)) {
    throw new HttpError(400, `Invalid adminRole. Allowed: ${ADMIN_ROLES.join(', ')}`);
  }

  const uid = await withTransaction(async (conn) => {
    const existing = await queryOne(
      conn,
      'SELECT uid, role, admin_role FROM users WHERE LOWER(email) = ? LIMIT 1;',
      [cleanEmail]
    );
    let resolvedUid: string;
    let action: string;
    if (existing) {
      resolvedUid = String(existing.uid);
      if (password && password.trim()) {
        await executeStmt(
          conn,
          `UPDATE users SET name = ?, role = 'admin', admin_role = ?, account_status = 'active', password_hash = ? WHERE uid = ?;`,
          [cleanName, cleanRole, hashPassword(password.trim()), resolvedUid]
        );
      } else {
        await executeStmt(
          conn,
          `UPDATE users SET name = ?, role = 'admin', admin_role = ?, account_status = 'active' WHERE uid = ?;`,
          [cleanName, cleanRole, resolvedUid]
        );
      }
      action = 'ADMIN_STAFF_UPDATED';
    } else {
      if (!password || password.trim().length < 8) {
        throw new HttpError(400, 'Initial password (min 8 characters) is required for new staff.');
      }
      resolvedUid = `adm-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      const pwHash = hashPassword(password.trim());
      await executeStmt(
        conn,
        `INSERT INTO users (uid, email, name, role, admin_role, account_status, password_hash, created_at)
         VALUES (?, ?, ?, 'admin', ?, 'active', ?, NOW());`,
        [resolvedUid, cleanEmail, cleanName, cleanRole, pwHash]
      );
      action = 'ADMIN_STAFF_CREATED';
    }

    await writeAdminAuditLog(conn, {
      admin,
      action,
      targetType: 'user',
      targetId: resolvedUid,
      afterState: { email: cleanEmail, admin_role: cleanRole },
    });
    return resolvedUid;
  });

  return {
    success: true,
    staff: { uid, name: cleanName, email: cleanEmail, adminRole: cleanRole },
  };
}

export async function listAdminCatalog(opts: {
  category?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<Record<string, any>> {
  await ensureAdminSchema();
  const { category = 'all', search = '', page = 1, limit = 50 } = opts;
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (category && category.toLowerCase() !== 'all') {
    clauses.push('sc.category_code = ?');
    params.push(category.trim());
  }
  if (search && search.trim()) {
    const like = `%${search.trim()}%`;
    clauses.push("(s.name LIKE ? OR COALESCE(s.layman_title,'') LIKE ? OR s.id LIKE ?)");
    params.push(like, like, like);
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const offset = (page - 1) * limit;

  return withConnection(async (conn) => {
    const countRow = await queryOne(
      conn,
      `SELECT COUNT(*) AS cnt FROM service_pricing s JOIN service_categories sc ON s.category_id = sc.id ${whereSql};`,
      params
    );
    const total = Number(countRow?.cnt || 0);
    const [rows, categories] = await Promise.all([
      queryAll(
        conn,
        `SELECT s.*, sc.category_code, sc.sub_category_name
         FROM service_pricing s
         JOIN service_categories sc ON s.category_id = sc.id
         ${whereSql}
         ORDER BY sc.id ASC, s.name ASC
         LIMIT ? OFFSET ?;`,
        [...params, limit, offset]
      ),
      queryAll(
        conn,
        'SELECT id, category_code, sub_category_name, consumer_group_title FROM service_categories ORDER BY id ASC;'
      ),
    ]);

    return {
      items: rows.map((r) => ({
        id: r.id,
        categoryId: r.category_id,
        categoryCode: r.category_code,
        subCategoryName: r.sub_category_name,
        name: r.name,
        laymanTitle: r.layman_title || r.name,
        price: Number.parseInt(String(r.price || 0), 10) || 0,
        baseAmountLabel: r.base_amount_label || 'per visit',
        duration: r.duration || '45 mins',
        serviceType: r.service_type || 'Home Visit',
        description: r.description || '',
        requiresPrescription: Boolean(r.requires_prescription),
        popular: Boolean(r.popular),
      })),
      categories: categories.map((c) => ({
        id: c.id,
        categoryCode: c.category_code,
        subCategoryName: c.sub_category_name,
        consumerGroupTitle: c.consumer_group_title || c.sub_category_name,
      })),
      ...pagination(page, limit, total),
    };
  });
}

export async function createAdminService(
  admin: AdminPrincipal,
  payload: Record<string, any>
): Promise<Record<string, any>> {
  await ensureAdminSchema();
  const name = String(payload.name || payload.title || '').trim();
  if (!name) throw new HttpError(400, 'Service name is required.');
  const price = Number.parseInt(String(Math.round(num(payload.price))), 10);
  if (price < 0) throw new HttpError(400, 'Price cannot be negative.');

  const sid = String(
    payload.id || `srv-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`
  ).trim();
  let categoryId = payload.categoryId;

  await withTransaction(async (conn) => {
    if (!categoryId) {
      const catCode = String(payload.category || payload.categoryCode || '').trim();
      let catRow: DbRow | null = catCode
        ? await queryOne(conn, 'SELECT id FROM service_categories WHERE category_code = ? LIMIT 1;', [
            catCode,
          ])
        : null;
      if (!catRow) {
        catRow = await queryOne(conn, 'SELECT id FROM service_categories ORDER BY id ASC LIMIT 1;');
      }
      categoryId = catRow ? catRow.id : 1;
    }

    await executeStmt(
      conn,
      `INSERT INTO service_pricing
         (id, category_id, name, layman_title, layman_subtitle, price, base_amount_label,
          duration, service_type, description, popular, requires_prescription)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        sid,
        Number.parseInt(String(categoryId), 10) || 1,
        name,
        String(payload.laymanTitle || name).trim(),
        String(payload.laymanSubtitle || 'Home Visit').trim(),
        price,
        String(payload.baseAmountLabel || 'per visit').trim(),
        String(payload.duration || '45 mins').trim(),
        String(payload.serviceType || 'Home Visit').trim(),
        String(payload.description || 'Clinical home care procedure.').trim(),
        payload.popular ? 1 : 0,
        payload.requiresPrescription ? 1 : 0,
      ]
    );

    await writeAdminAuditLog(conn, {
      admin,
      action: 'CATALOG_SERVICE_CREATED',
      targetType: 'service_pricing',
      targetId: sid,
      afterState: { name, price, category_id: categoryId },
    });
  });

  return { success: true, id: sid, name, price };
}

export async function updateAdminService(
  admin: AdminPrincipal,
  serviceId: string,
  payload: Record<string, any>
): Promise<Record<string, any>> {
  await ensureAdminSchema();
  return withTransaction(async (conn) => {
    const existing = await queryOne(
      conn,
      'SELECT * FROM service_pricing WHERE id = ? LIMIT 1 FOR UPDATE;',
      [serviceId]
    );
    if (!existing) throw new HttpError(404, 'Service not found.');

    const nextPrice =
      payload.price !== null && payload.price !== undefined
        ? Number.parseInt(String(Math.round(num(payload.price))), 10)
        : Number.parseInt(String(existing.price), 10);
    if (nextPrice < 0) throw new HttpError(400, 'Price cannot be negative.');

    const nextLabel = String(
      payload.baseAmountLabel || existing.base_amount_label || 'per visit'
    ).trim();
    const nextDuration = String(payload.duration || existing.duration || '45 mins').trim();
    const nextRx =
      'requiresPrescription' in payload
        ? payload.requiresPrescription
          ? 1
          : 0
        : Number(existing.requires_prescription || 0);

    await executeStmt(
      conn,
      `UPDATE service_pricing
       SET price = ?,
           base_amount_label = ?,
           duration = ?,
           requires_prescription = ?
       WHERE id = ?;`,
      [nextPrice, nextLabel, nextDuration, nextRx, serviceId]
    );

    await writeAdminAuditLog(conn, {
      admin,
      action: 'CATALOG_SERVICE_UPDATED',
      targetType: 'service_pricing',
      targetId: serviceId,
      beforeState: {
        price: Number.parseInt(String(existing.price), 10),
        base_amount_label: existing.base_amount_label,
        duration: existing.duration,
        requires_prescription: Boolean(existing.requires_prescription),
      },
      afterState: {
        price: nextPrice,
        base_amount_label: nextLabel,
        duration: nextDuration,
        requires_prescription: Boolean(nextRx),
      },
    });

    return {
      success: true,
      id: serviceId,
      price: nextPrice,
      baseAmountLabel: nextLabel,
      duration: nextDuration,
      requiresPrescription: Boolean(nextRx),
    };
  });
}

export async function deleteAdminService(
  admin: AdminPrincipal,
  serviceId: string
): Promise<Record<string, any>> {
  await ensureAdminSchema();
  return withTransaction(async (conn) => {
    const existing = await queryOne(
      conn,
      'SELECT id, name, price FROM service_pricing WHERE id = ? LIMIT 1 FOR UPDATE;',
      [serviceId]
    );
    if (!existing) throw new HttpError(404, 'Service not found.');
    await executeStmt(conn, 'DELETE FROM service_pricing WHERE id = ?;', [serviceId]);
    await writeAdminAuditLog(conn, {
      admin,
      action: 'CATALOG_SERVICE_DELETED',
      targetType: 'service_pricing',
      targetId: serviceId,
      beforeState: {
        name: existing.name,
        price: Number.parseInt(String(existing.price || 0), 10),
      },
    });
    return { success: true, id: serviceId, deleted: true };
  });
}

export async function listAdminAuditLogs(opts: {
  targetType?: string;
  actionFilter?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<Record<string, any>> {
  await ensureAdminSchema();
  const {
    targetType = 'all',
    actionFilter = '',
    search = '',
    page = 1,
    limit = 30,
  } = opts;
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (targetType && targetType.toLowerCase() !== 'all') {
    clauses.push('l.target_type = ?');
    params.push(targetType.trim());
  }
  if (actionFilter && actionFilter.trim()) {
    clauses.push('l.action LIKE ?');
    params.push(`%${actionFilter.trim()}%`);
  }
  if (search && search.trim()) {
    const like = `%${search.trim()}%`;
    clauses.push(
      "(l.target_id LIKE ? OR l.action LIKE ? OR COALESCE(l.reason,'') LIKE ? OR COALESCE(u.email,'') LIKE ? OR COALESCE(u.name,'') LIKE ?)"
    );
    params.push(like, like, like, like, like);
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const offset = (page - 1) * limit;

  return withConnection(async (conn) => {
    const countRow = await queryOne(
      conn,
      `SELECT COUNT(*) AS cnt FROM admin_audit_logs l LEFT JOIN users u ON l.actor_user_id = u.uid ${whereSql};`,
      params
    );
    const total = Number(countRow?.cnt || 0);
    const rows = await queryAll(
      conn,
      `SELECT l.*, u.name AS actor_name, u.email AS actor_email
       FROM admin_audit_logs l
       LEFT JOIN users u ON l.actor_user_id = u.uid
       ${whereSql}
       ORDER BY l.created_at DESC
       LIMIT ? OFFSET ?;`,
      [...params, limit, offset]
    );

    return {
      items: rows.map((r) => ({
        id: r.id,
        actorUserId: r.actor_user_id ?? null,
        actorName: r.actor_name || 'System',
        actorEmail: r.actor_email || '',
        actorRole: r.actor_role || 'system',
        action: r.action,
        targetType: r.target_type,
        targetId: r.target_id,
        beforeState: safeJsonParse(r.before_state),
        afterState: safeJsonParse(r.after_state),
        reason: r.reason ?? null,
        ipAddress: r.ip_address ?? null,
        createdAt: safeIsoUtc(r.created_at),
      })),
      ...pagination(page, limit, total),
    };
  });
}
