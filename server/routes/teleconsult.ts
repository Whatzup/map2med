import express from 'express';
import type { Request, Response } from 'express';

import { NO_STORE_HEADERS } from '../config.ts';
import { strParam } from '../algorithms.ts';
import { requireAuth, requireRole } from '../middleware/rbac.ts';
import * as teleconsultService from '../services/teleconsultService.ts';

const router = express.Router();

function setNoStore(res: Response): void {
  for (const [k, v] of Object.entries(NO_STORE_HEADERS)) {
    res.setHeader(k, v);
  }
}

function bodyObj(req: Request): Record<string, any> {
  return req.body && typeof req.body === 'object' ? req.body : {};
}

router.post('/api/teleconsult/sessions', requireAuth(), async (req, res) => {
  setNoStore(res);
  const payload = bodyObj(req);
  const bookingId = payload.bookingId || payload.booking_id;
  const providerId = payload.providerId || payload.provider_id || null;
  if (!bookingId) {
    return res.status(400).json({ success: false, error: 'bookingId is required' });
  }
  try {
    const session = await teleconsultService.getOrCreateTeleconsultSession(
      String(bookingId),
      providerId ? String(providerId) : null
    );
    return res.json({ success: true, session });
  } catch (err) {
    return res.status(503).json({
      success: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

router.get('/api/teleconsult/sessions/booking/:bookingId', requireAuth(), async (req, res) => {
  setNoStore(res);
  const bookingId = strParam(req.params.bookingId);
  try {
    let session = await teleconsultService.getTeleconsultSessionByBooking(bookingId);
    if (!session) {
      session = await teleconsultService.getOrCreateTeleconsultSession(bookingId);
    }
    return res.json({ success: true, session });
  } catch (err) {
    return res.status(503).json({
      success: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

router.patch('/api/teleconsult/sessions/:sessionId/start', requireRole(['provider', 'admin']), async (req, res) => {
  setNoStore(res);
  const sessionId = strParam(req.params.sessionId);
  try {
    const session = await teleconsultService.startTeleconsultSession(sessionId);
    return res.json({ success: true, session });
  } catch (err) {
    return res.status(503).json({
      success: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

router.patch('/api/teleconsult/sessions/:sessionId/complete', requireRole(['provider', 'admin']), async (req, res) => {
  setNoStore(res);
  const sessionId = strParam(req.params.sessionId);
  const payload = bodyObj(req);
  try {
    const directives = payload.clinicalDirectives || payload.clinical_directives || payload.notes || null;
    const prescription = payload.prescriptionNotes || payload.prescription_notes || null;
    const result = await teleconsultService.completeTeleconsultSession(
      sessionId,
      directives ? String(directives) : null,
      prescription ? String(prescription) : null
    );
    return res.json(result);
  } catch (err) {
    return res.status(503).json({
      success: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

export default router;
