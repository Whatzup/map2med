import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express from 'express';
import type { Request, Response } from 'express';
import multer from 'multer';

import { BACKEND_DIR, NO_STORE_HEADERS } from '../config.ts';
import { queryAll, queryOne, withConnection } from '../db.ts';
import { strParam, strQuery } from '../algorithms.ts';
import { requireAuth, requireRole } from '../middleware/rbac.ts';
import type { AuthRequest } from '../middleware/rbac.ts';
import * as catalogService from '../services/catalogService.ts';
import { NotFoundError } from '../services/catalogService.ts';
import { classifyDbError, sendDbUnavailable } from '../utils/httpErrors.ts';

const router = express.Router();

const UPLOAD_DIR = path.resolve(BACKEND_DIR, 'uploads', 'prescriptions');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.pdf']);
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
});

function setNoStore(res: Response): void {
  for (const [k, v] of Object.entries(NO_STORE_HEADERS)) {
    res.setHeader(k, v);
  }
}

function bodyObj(req: Request): Record<string, any> {
  return req.body && typeof req.body === 'object' ? req.body : {};
}

router.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'Map2Medic Node.js Backend',
    timestamp: new Date().toISOString(),
  });
});

router.get('/api/v1/health', (_req, res) => {
  res.json({
    status: 'online',
    service: 'Map2Medic API',
    version: '2.0.0',
  });
});

const REQUIRED_CORE_TABLES = [
  'users',
  'patients',
  'providers',
  'service_categories',
  'service_pricing',
  'service_includes',
  'care_duration_plans',
  'bookings',
  'visit_dispatch_attempts',
  'booking_requests',
  'provider_live_locations',
  'provider_documents',
  'provider_badges',
  'provider_skills',
  'clinical_skills',
  'reviews',
  'visit_reviews',
];

router.get('/api/db-status', async (_req, res) => {
  try {
    const status = await withConnection(async (conn) => {
      const row = await queryOne(conn, 'SELECT 1 AS ok;');
      const isConnected = Boolean(row && Number(row.ok) === 1);
      if (!isConnected) {
        return { isConnected: false, missingTables: [] as string[] };
      }
      const placeholders = REQUIRED_CORE_TABLES.map(() => '?').join(', ');
      const tableRows = await queryAll(
        conn,
        `SELECT TABLE_NAME AS table_name
         FROM INFORMATION_SCHEMA.TABLES
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME IN (${placeholders});`,
        REQUIRED_CORE_TABLES
      );
      const present = new Set(tableRows.map((r) => String(r.table_name || '').toLowerCase()));
      const missingTables = REQUIRED_CORE_TABLES.filter((t) => !present.has(t.toLowerCase()));
      return { isConnected: true, missingTables };
    });

    setNoStore(res);
    if (!status.isConnected) {
      return res.status(503).json({
        isDbAvailable: false,
        error: 'Database Connection Error / Service Unavailable',
        detail: 'MySQL health ping did not return expected result.',
        timestamp: new Date().toISOString(),
      });
    }

    if (status.missingTables.length > 0) {
      const detail = `Database connected, but required schema tables are missing: ${status.missingTables.join(', ')}. Import backend/schema.sql into Hostinger MySQL.`;
      console.error(`[Map2Medic DB Status] SCHEMA_MISSING: ${detail}`);
      return res.status(503).json({
        isDbAvailable: false,
        reason: 'SCHEMA_MISSING',
        missingTables: status.missingTables,
        error: 'Database Schema Error: Required tables missing (import backend/schema.sql)',
        detail,
        timestamp: new Date().toISOString(),
      });
    }

    return res.status(200).json({
      isDbAvailable: true,
      engine: 'Node.js Express + Hostinger MySQL (/server)',
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    setNoStore(res);
    const classified = classifyDbError(err);
    console.error(
      `[Map2Medic DB Status] ${classified.code || classified.errno || 'ERR'}: ${classified.detail}`
    );
    return res.status(503).json({
      isDbAvailable: false,
      error: classified.error,
      detail: classified.detail,
      ...(classified.code ? { code: classified.code } : {}),
      timestamp: new Date().toISOString(),
    });
  }
});

router.post('/api/admin/clean-db', requireRole(['admin']), async (_req, res) => {
  const envMode = (process.env.ENVIRONMENT || process.env.NODE_ENV || '').trim().toLowerCase();
  const allowProdClean = (process.env.ALLOW_ADMIN_DB_CLEAN || '').trim().toLowerCase() === 'true';
  if (envMode === 'production' && !allowProdClean) {
    setNoStore(res);
    return res.status(403).json({
      success: false,
      error: 'Database reset is disabled in production.',
    });
  }
  try {
    const result = await catalogService.cleanOperationalDatabase();
    setNoStore(res);
    return res.status(200).json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.get('/api/config', async (_req, res) => {
  try {
    const cfg = await catalogService.getAppConfig();
    setNoStore(res);
    return res.status(200).json(cfg);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.put('/api/config', requireRole(['admin']), async (req, res) => {
  const payload = bodyObj(req);
  const key = payload.key;
  if (!key) {
    setNoStore(res);
    return res.status(400).json({ success: false, error: 'Config key required' });
  }
  try {
    const result = await catalogService.updateAppConfig(String(key), payload.value);
    setNoStore(res);
    return res.status(200).json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.get('/api/cart', requireAuth(), async (req: AuthRequest, res) => {
  const userId =
    req.user?.role === 'admin' && strQuery(req.query.userId)
      ? strQuery(req.query.userId)
      : req.user!.uid;
  try {
    const items = await catalogService.getCart(userId);
    setNoStore(res);
    return res.status(200).json(items);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

async function handleAddCartItem(req: AuthRequest, res: Response) {
  const rawPayload = bodyObj(req);
  const enforcedUid = req.user?.role === 'admin' ? rawPayload.userId || req.user.uid : req.user!.uid;
  const payload = { ...rawPayload, userId: enforcedUid };
  try {
    const item = await catalogService.addCartItem(payload);
    setNoStore(res);
    return res.status(201).json(item);
  } catch (err) {
    if (err instanceof Error && err.name === 'ValidationError') {
      setNoStore(res);
      return res.status(400).json({ success: false, error: err.message });
    }
    if (err instanceof Error && /required|invalid/i.test(err.message)) {
      setNoStore(res);
      return res.status(400).json({ success: false, error: err.message });
    }
    return sendDbUnavailable(res, err);
  }
}

router.post('/api/cart', requireAuth(), handleAddCartItem);
router.post('/api/cart/items', requireAuth(), handleAddCartItem);

router.patch('/api/cart/items/:itemId', requireAuth(), async (req: AuthRequest, res) => {
  const itemId = strParam(req.params.itemId);
  const payload = bodyObj(req);
  const queryUserId = strQuery(req.query.userId);
  const delta = payload.delta;
  const quantity = payload.quantity;
  const resolvedUserId =
    req.user?.role === 'admin'
      ? String(payload.userId || payload.user_id || queryUserId || req.user.uid).trim()
      : req.user!.uid;

  try {
    const updated = await catalogService.updateCartItemQuantity(itemId, {
      delta: delta !== undefined && delta !== null ? Number.parseInt(String(delta), 10) : null,
      quantity:
        quantity !== undefined && quantity !== null ? Number.parseInt(String(quantity), 10) : null,
      userId: resolvedUserId,
    });
    setNoStore(res);
    return res.status(200).json(updated);
  } catch (err) {
    if (err instanceof NotFoundError) {
      setNoStore(res);
      return res.status(404).json({ success: false, error: err.message });
    }
    return sendDbUnavailable(res, err);
  }
});

router.delete('/api/cart/items/:itemId', requireAuth(), async (req: AuthRequest, res) => {
  const itemId = strParam(req.params.itemId);
  const userId =
    req.user?.role === 'admin' ? strQuery(req.query.userId) || req.user.uid : req.user!.uid;
  try {
    const result = await catalogService.removeCartItem(itemId, userId);
    setNoStore(res);
    return res.status(200).json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.delete('/api/cart', requireAuth(), async (req: AuthRequest, res) => {
  const userId =
    req.user?.role === 'admin' && strQuery(req.query.userId)
      ? strQuery(req.query.userId)
      : req.user!.uid;
  try {
    const result = await catalogService.clearCart(userId);
    setNoStore(res);
    return res.status(200).json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.get('/api/geocode/ip', async (_req, res) => {
  const result = await catalogService.ipGeocode();
  setNoStore(res);
  return res.status(result.success ? 200 : 502).json(result);
});

router.get('/api/providers/:providerId/reviews', async (req, res) => {
  const providerId = strParam(req.params.providerId);
  try {
    const reviews = await catalogService.getReviewsForProvider(providerId);
    return res.json({ success: true, reviews });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/reviews', requireRole(['patient', 'admin']), async (req, res) => {
  const payload = bodyObj(req);
  try {
    const review = await catalogService.createReview(payload);
    setNoStore(res);
    return res.status(201).json({ success: true, review });
  } catch (err) {
    if (err instanceof Error && /required|invalid|rating/i.test(err.message)) {
      setNoStore(res);
      return res.status(400).json({ success: false, error: err.message });
    }
    return sendDbUnavailable(res, err);
  }
});

async function resolveAuthorizedPrescriptionPatientId(
  req: AuthRequest,
  requestedPatientId: string | null | undefined,
  requestedFamilyMemberId: string | null | undefined
): Promise<string> {
  const actorUid = req.user!.uid;
  const isAdmin = req.user?.role === 'admin';
  const candidate = (requestedFamilyMemberId || requestedPatientId || '').trim();
  if (!candidate || candidate === actorUid || candidate === `pat-${actorUid}`) {
    return candidate || actorUid;
  }
  const patRow = await withConnection((conn) =>
    queryOne(conn, 'SELECT id, user_id FROM patients WHERE id = ? OR user_id = ? LIMIT 1;', [
      candidate,
      candidate,
    ])
  );
  if (!patRow) {
    if (isAdmin) return candidate;
    throw new Error('Invalid patient or family member target.');
  }
  if (!isAdmin && String(patRow.user_id || '') !== actorUid) {
    throw new Error('Forbidden: target patient profile does not belong to you.');
  }
  return String(patRow.id);
}

router.get('/api/patients/:patientId/prescriptions', requireAuth(), async (req: AuthRequest, res) => {
  const rawPatientId = strParam(req.params.patientId);
  const patientId =
    req.user?.role === 'admin' ? rawPatientId : req.user!.uid;
  const familyMemberId = strQuery(req.query.familyMemberId) || strQuery(req.query.family_member_id) || null;
  try {
    const prescriptions = await catalogService.getPrescriptions(patientId, familyMemberId);
    setNoStore(res);
    return res.status(200).json({ success: true, prescriptions });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/patients/:patientId/prescriptions', requireAuth(), async (req: AuthRequest, res) => {
  const rawPatientId = strParam(req.params.patientId);
  const payload = bodyObj(req);
  try {
    const targetPatientId = await resolveAuthorizedPrescriptionPatientId(
      req,
      rawPatientId,
      payload.familyMemberId || payload.family_member_id
    );
    const prescription = await catalogService.createPrescription({
      ...payload,
      patientId: targetPatientId,
    });
    setNoStore(res);
    return res.status(201).json({ success: true, prescription });
  } catch (err) {
    if (err instanceof Error && /forbidden/i.test(err.message)) {
      setNoStore(res);
      return res.status(403).json({ success: false, error: err.message });
    }
    if (err instanceof Error && /required|invalid/i.test(err.message)) {
      setNoStore(res);
      return res.status(400).json({ success: false, error: err.message });
    }
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/prescriptions', requireAuth(), async (req: AuthRequest, res) => {
  const payload = bodyObj(req);
  try {
    const targetPatientId = await resolveAuthorizedPrescriptionPatientId(
      req,
      payload.patientId || payload.patient_id,
      payload.familyMemberId || payload.family_member_id
    );
    const prescription = await catalogService.createPrescription({
      ...payload,
      patientId: targetPatientId,
    });
    setNoStore(res);
    return res.status(201).json({ success: true, prescription });
  } catch (err) {
    if (err instanceof Error && /forbidden/i.test(err.message)) {
      setNoStore(res);
      return res.status(403).json({ success: false, error: err.message });
    }
    if (err instanceof Error && /required|invalid/i.test(err.message)) {
      setNoStore(res);
      return res.status(400).json({ success: false, error: err.message });
    }
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/prescriptions/upload', requireAuth(), upload.single('file'), async (req: AuthRequest, res) => {
  try {
    const file = req.file;
    if (!file) {
      setNoStore(res);
      return res.status(400).json({ success: false, error: 'Prescription file is required.' });
    }
    const origName = file.originalname || 'prescription.pdf';
    const ext = path.extname(origName).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      setNoStore(res);
      return res.status(400).json({
        success: false,
        error: `Invalid file type. Allowed: ${Array.from(ALLOWED_EXTENSIONS).sort().join(', ')}`,
      });
    }
    if (file.buffer.length > MAX_FILE_SIZE_BYTES) {
      setNoStore(res);
      return res.status(400).json({ success: false, error: 'File size exceeds 10 MB limit.' });
    }

    const formBody = bodyObj(req);
    const targetPatientId = await resolveAuthorizedPrescriptionPatientId(
      req,
      formBody.patientId || formBody.patient_id,
      formBody.familyMemberId || formBody.family_member_id
    );

    const baseStem = path.basename(origName, ext).replace(/[^\w\-.]/g, '_').slice(0, 40) || 'rx';
    const savedFilename = `${crypto.randomBytes(6).toString('hex')}_${baseStem}${ext}`;
    const targetPath = path.resolve(UPLOAD_DIR, savedFilename);
    if (!targetPath.startsWith(UPLOAD_DIR + path.sep)) {
      setNoStore(res);
      return res.status(400).json({ success: false, error: 'Invalid upload file path.' });
    }
    await fs.promises.writeFile(targetPath, file.buffer);

    const fileUrl = `/uploads/prescriptions/${savedFilename}`;
    const payload = {
      patientId: targetPatientId,
      bookingId: formBody.bookingId || null,
      medicationName: formBody.medicationName || 'Verified Prescription Document',
      doctor: formBody.doctor || 'Attending Physician',
      instructions: formBody.instructions || '',
      fileUrl,
      fileName: origName,
    };
    const prescription = await catalogService.createPrescription(payload);
    setNoStore(res);
    return res.status(201).json({
      success: true,
      prescription,
      fileUrl,
      fileName: origName,
    });
  } catch (err) {
    if (err instanceof Error && /forbidden/i.test(err.message)) {
      setNoStore(res);
      return res.status(403).json({ success: false, error: err.message });
    }
    if (err instanceof Error && /required|invalid/i.test(err.message)) {
      setNoStore(res);
      return res.status(400).json({ success: false, error: err.message });
    }
    return sendDbUnavailable(res, err);
  }
});

async function handleDeletePrescription(req: AuthRequest, res: Response) {
  const rxId = strParam(req.params.rxId);
  try {
    const resDel = await catalogService.deletePrescription(
      rxId,
      req.user!.uid,
      req.user?.role === 'admin'
    );
    if (!resDel.deleted) {
      setNoStore(res);
      return res.status(404).json({ success: false, error: 'Prescription not found.' });
    }
    if (resDel.fileUrl && resDel.fileUrl.startsWith('/uploads/prescriptions/')) {
      const basename = path.basename(resDel.fileUrl);
      const diskPath = path.resolve(UPLOAD_DIR, basename);
      if (diskPath.startsWith(UPLOAD_DIR + path.sep)) {
        await fs.promises.unlink(diskPath).catch(() => {});
      }
    }
    setNoStore(res);
    return res.json({ success: true, id: rxId });
  } catch (err) {
    if (err instanceof Error && /forbidden/i.test(err.message)) {
      setNoStore(res);
      return res.status(403).json({ success: false, error: err.message });
    }
    return sendDbUnavailable(res, err);
  }
}

router.delete('/api/patients/:patientId/prescriptions/:rxId', requireAuth(), handleDeletePrescription);
router.delete('/api/prescriptions/:rxId', requireAuth(), handleDeletePrescription);

router.get('/api/patients/:patientId/vitals', requireAuth(), async (req, res) => {
  const patientId = strParam(req.params.patientId);
  try {
    const vitals = await catalogService.getVitalsHistory(patientId);
    setNoStore(res);
    return res.status(200).json({ success: true, vitals });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.get('/api/vitals', requireAuth(), async (req, res) => {
  const patientId = strQuery(req.query.patient_id) || strQuery(req.query.patientId);
  if (!patientId) {
    setNoStore(res);
    return res.status(400).json({ success: false, error: 'patient_id query parameter is required.' });
  }
  try {
    const vitals = await catalogService.getVitalsHistory(patientId);
    setNoStore(res);
    return res.status(200).json({ success: true, vitals });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/vitals', requireRole(['provider', 'admin']), async (req, res) => {
  const payload = bodyObj(req);
  try {
    const vitals = await catalogService.recordVitals(payload);
    setNoStore(res);
    return res.status(201).json({ success: true, vitals });
  } catch (err) {
    if (err instanceof Error && /required|invalid/i.test(err.message)) {
      setNoStore(res);
      return res.status(400).json({ success: false, error: err.message });
    }
    return sendDbUnavailable(res, err);
  }
});

router.get('/api/providers/:providerId/schedules', requireRole(['provider', 'admin']), async (req, res) => {
  const providerId = strParam(req.params.providerId);
  try {
    const schedules = await catalogService.getSchedules(providerId);
    return res.json({ success: true, schedules });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/schedules', requireRole(['provider', 'admin']), async (req, res) => {
  const payload = bodyObj(req);
  try {
    const schedule = await catalogService.updateSchedule(payload);
    return res.json({ success: true, schedule });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.get('/api/providers/:providerId/payouts', requireRole(['provider', 'admin']), async (req, res) => {
  const providerId = strParam(req.params.providerId);
  try {
    const payouts = await catalogService.getPayouts(providerId);
    return res.json({ success: true, payouts });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/payouts', requireRole(['provider', 'admin']), async (req, res) => {
  const payload = bodyObj(req);
  try {
    const payout = await catalogService.createPayout(payload);
    setNoStore(res);
    return res.status(201).json({ success: true, payout });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.get('/api/bookings/:bookingId/messages', requireAuth(), async (req, res) => {
  const bookingId = strParam(req.params.bookingId);
  try {
    const messages = await catalogService.getMessages(bookingId);
    return res.json({ success: true, messages });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/messages', requireAuth(), async (req, res) => {
  const payload = bodyObj(req);
  try {
    const message = await catalogService.sendMessage(payload);
    setNoStore(res);
    return res.status(201).json({ success: true, message });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.get('/api/users/:userId/notifications', requireAuth(), async (req, res) => {
  const userId = strParam(req.params.userId);
  try {
    const notifications = await catalogService.getNotifications(userId);
    setNoStore(res);
    return res.status(200).json({ success: true, notifications });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/notifications', requireAuth(), async (req, res) => {
  const payload = bodyObj(req);
  try {
    const notification = await catalogService.createNotification(payload);
    setNoStore(res);
    return res.status(201).json({ success: true, notification });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.patch('/api/notifications/:notifId/read', requireAuth(), async (req, res) => {
  const notifId = strParam(req.params.notifId);
  try {
    const notification = await catalogService.markNotificationRead(notifId);
    return res.json({ success: true, notification });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.patch('/api/users/:userId/notifications/read-all', requireAuth(), async (req, res) => {
  const userId = strParam(req.params.userId);
  try {
    const result = await catalogService.markAllNotificationsRead(userId);
    return res.json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.delete('/api/users/:userId/notifications', requireAuth(), async (req, res) => {
  const userId = strParam(req.params.userId);
  try {
    const result = await catalogService.clearNotifications(userId);
    return res.json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

async function handleGetMyAppFeedback(req: AuthRequest, res: Response) {
  const userId = req.user!.uid;
  const reqRole = strQuery(req.query.role) || req.user!.role;
  const userRole = reqRole === 'provider' ? 'provider' : reqRole === 'patient' ? 'patient' : null;
  try {
    const feedback = await catalogService.getMyAppFeedback(userId, userRole);
    setNoStore(res);
    return res.status(200).json({ success: true, feedback });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.get('/api/feedback/app/me', requireAuth(), handleGetMyAppFeedback);
router.get('/api/v1/feedback/app/me', requireAuth(), handleGetMyAppFeedback);

async function handleUpsertAppFeedback(req: AuthRequest, res: Response) {
  const rawPayload = bodyObj(req);
  const canonicalUserId =
    req.user?.role === 'admin' && (rawPayload.userId || rawPayload.user_id)
      ? String(rawPayload.userId || rawPayload.user_id)
      : req.user!.uid;
  const resolvedRole =
    rawPayload.userRole || rawPayload.user_role || (req.user?.role === 'provider' ? 'provider' : 'patient');
  const payload = {
    ...rawPayload,
    userId: canonicalUserId,
    userRole: resolvedRole,
  };
  try {
    const feedback = await catalogService.submitAppFeedback(payload);
    setNoStore(res);
    return res
      .status(feedback.isUpdated ? 200 : 201)
      .json({ success: true, isUpdated: Boolean(feedback.isUpdated), feedback });
  } catch (err) {
    if (err instanceof NotFoundError) {
      setNoStore(res);
      return res.status(404).json({ success: false, error: err.message });
    }
    if (err instanceof Error && /required|invalid|rating|role/i.test(err.message)) {
      setNoStore(res);
      return res.status(400).json({ success: false, error: err.message });
    }
    return sendDbUnavailable(res, err);
  }
}

router.post('/api/feedback/app', requireAuth(), handleUpsertAppFeedback);
router.post('/api/v1/feedback/app', requireAuth(), handleUpsertAppFeedback);
router.put('/api/feedback/app', requireAuth(), handleUpsertAppFeedback);
router.put('/api/v1/feedback/app', requireAuth(), handleUpsertAppFeedback);

async function handleGetAdminAppFeedback(req: Request, res: Response) {
  const role = strQuery(req.query.role) || null;
  const rawRating = strQuery(req.query.rating);
  const rating = rawRating ? Number.parseInt(rawRating, 10) : null;
  try {
    const data = await catalogService.listAdminAppFeedback(role, Number.isNaN(rating as number) ? null : rating);
    setNoStore(res);
    return res.status(200).json({ success: true, ...data });
  } catch (err) {
    if (err instanceof Error && /invalid|rating|role/i.test(err.message)) {
      setNoStore(res);
      return res.status(400).json({ success: false, error: err.message });
    }
    return sendDbUnavailable(res, err);
  }
}

router.get('/api/admin/feedback/app', requireRole(['admin']), handleGetAdminAppFeedback);
router.get('/api/v1/admin/feedback/app', requireRole(['admin']), handleGetAdminAppFeedback);

export default router;
