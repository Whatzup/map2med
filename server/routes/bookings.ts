import express from 'express';
import type { Request, Response } from 'express';

import { NO_STORE_HEADERS } from '../config.ts';
import { intQuery, strParam, strQuery } from '../algorithms.ts';
import { requireAuth, requireRole } from '../middleware/rbac.ts';
import type { AuthRequest } from '../middleware/rbac.ts';
import * as bookingService from '../services/bookingService.ts';
import { BookingDispatchError } from '../services/bookingService.ts';
import * as catalogService from '../services/catalogService.ts';
import * as dispatchService from '../services/dispatchService.ts';

const router = express.Router();

function setNoStore(res: Response): void {
  for (const [k, v] of Object.entries(NO_STORE_HEADERS)) {
    res.setHeader(k, v);
  }
}

function sendDbUnavailable(res: Response, err: unknown) {
  setNoStore(res);
  return res.status(503).json({
    success: false,
    error: 'Database Connection Error / Service Unavailable',
    detail: err instanceof Error ? err.message : String(err),
  });
}

function bodyObj(req: Request): Record<string, any> {
  return req.body && typeof req.body === 'object' ? req.body : {};
}

async function handleListVisits(req: Request, res: Response) {
  setNoStore(res);
  const providerId = strQuery(req.query.providerId) || null;
  const status = strQuery(req.query.status, 'all').trim().toLowerCase() || 'all';
  if (!['all', 'active', 'completed', 'cancelled'].includes(status)) {
    return res.status(400).json({
      success: false,
      error: 'Invalid status filter. Allowed: active, completed, cancelled, all.',
    });
  }
  const search = strQuery(req.query.search) || null;
  const limit = intQuery(req.query.limit, 50, 1, 100);
  const offset = intQuery(req.query.offset, 0, 0, 100000);

  try {
    const result = await bookingService.getVisits({
      providerId,
      statusFilter: status,
      search,
      limit,
      offset,
    });
    return res.json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.get('/api/visits', requireRole(['provider', 'admin']), handleListVisits);
router.get('/api/v1/visits', requireRole(['provider', 'admin']), handleListVisits);

async function handleGetVisit(req: Request, res: Response) {
  setNoStore(res);
  const visitId = strParam(req.params.visitId);
  const providerId = strQuery(req.query.providerId) || null;
  try {
    const visit = await bookingService.getVisitDetails(visitId, providerId);
    if (!visit) {
      return res.status(404).json({ error: 'Visit not found' });
    }
    return res.json({ success: true, visit });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.get('/api/visits/:visitId', requireRole(['provider', 'admin']), handleGetVisit);
router.get('/api/v1/visits/:visitId', requireRole(['provider', 'admin']), handleGetVisit);

async function handleListBookings(req: Request, res: Response) {
  setNoStore(res);
  const isActive =
    strQuery(req.query.activeOnly, 'false').toLowerCase() === 'true' ||
    strQuery(req.query.active, 'false').toLowerCase() === 'true';
  const limit = intQuery(req.query.limit, 60, 1, 200);
  try {
    const rows = await bookingService.getAllBookings(isActive, limit);
    return res.json(rows);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.get('/api/bookings', requireAuth(), handleListBookings);
router.get('/api/v1/bookings', requireAuth(), handleListBookings);

router.get('/api/bookings/active', requireAuth(), async (req, res) => {
  setNoStore(res);
  const limit = intQuery(req.query.limit, 60, 1, 200);
  try {
    const rows = await bookingService.getAllBookings(true, limit);
    return res.json(rows);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

async function handleGetBooking(req: Request, res: Response) {
  setNoStore(res);
  const bookingId = strParam(req.params.bookingId);
  try {
    const booking = await bookingService.getSingleBooking(bookingId);
    if (!booking) {
      return res.status(404).json({ error: 'Booking not found' });
    }
    return res.json(booking);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.get('/api/bookings/:bookingId', requireAuth(), handleGetBooking);
router.get('/api/v1/bookings/:bookingId', requireAuth(), handleGetBooking);

async function handleCreateBooking(req: AuthRequest, res: Response) {
  const rawPayload = bodyObj(req);
  const enforcedPatientId =
    req.user?.role === 'patient'
      ? req.user.uid
      : rawPayload.patientId || rawPayload.patient_id || req.user?.uid || null;
  const payload: Record<string, any> = {
    ...rawPayload,
    ...(enforcedPatientId ? { patientId: enforcedPatientId, patient_id: enforcedPatientId } : {}),
  };
  const patientPhone = payload.patientPhone || payload.patient_phone || null;
  try {
    const existingActive = await bookingService.checkExistingActiveBooking(
      enforcedPatientId ? String(enforcedPatientId) : null,
      patientPhone ? String(patientPhone) : null
    );
    if (existingActive) {
      setNoStore(res);
      return res.status(409).json({
        error:
          'You have an ongoing appointment. To book a new service, please complete or cancel your ongoing appointment.',
        activeBookingId: existingActive.id,
        activeBooking: existingActive,
      });
    }
    const newBooking = await bookingService.createBooking(payload);
    setNoStore(res);
    return res.status(201).json(newBooking);
  } catch (err) {
    if (err instanceof BookingDispatchError) {
      setNoStore(res);
      return res.status(err.statusCode).json({
        success: false,
        error: err.message,
        ...(err.detail || {}),
      });
    }
    return sendDbUnavailable(res, err);
  }
}

router.post('/api/bookings', requireRole(['patient', 'admin']), handleCreateBooking);
router.post('/api/v1/bookings', requireRole(['patient', 'admin']), handleCreateBooking);

async function handleCreatePaymentOrder(req: Request, res: Response) {
  try {
    const result = bookingService.createGatewayPaymentOrder(bodyObj(req));
    setNoStore(res);
    return res.status(201).json(result);
  } catch (err) {
    setNoStore(res);
    if (err instanceof Error && /invalid|amount|missing/i.test(err.message)) {
      return res.status(400).json({ success: false, error: err.message });
    }
    return res.status(500).json({
      success: false,
      error: `Failed to initialize payment order: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
}

router.post('/api/payments/create-order', requireRole(['patient', 'admin']), handleCreatePaymentOrder);
router.post('/api/v1/payments/create-order', requireRole(['patient', 'admin']), handleCreatePaymentOrder);

async function handleVerifyPayment(req: Request, res: Response) {
  try {
    const result = bookingService.verifyGatewayPaymentSignature(bodyObj(req));
    setNoStore(res);
    if (!result.success) {
      return res.status(400).json(result);
    }
    return res.status(200).json(result);
  } catch (err) {
    setNoStore(res);
    if (err instanceof Error && /required|invalid|missing/i.test(err.message)) {
      return res.status(400).json({ success: false, error: err.message });
    }
    return res.status(500).json({
      success: false,
      error: `Payment cryptographic signature verification error: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
}

router.post('/api/payments/verify', requireRole(['patient', 'admin']), handleVerifyPayment);
router.post('/api/v1/payments/verify', requireRole(['patient', 'admin']), handleVerifyPayment);

async function handlePaymentWebhook(req: Request, res: Response) {
  try {
    const result = await bookingService.processPaymentWebhook(bodyObj(req));
    setNoStore(res);
    return res.status(200).json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.post('/api/payments/webhook', handlePaymentWebhook);
router.post('/api/v1/payments/webhook', handlePaymentWebhook);

async function handleUpdateBookingStatus(req: AuthRequest, res: Response) {
  const bookingId = strParam(req.params.bookingId);
  const payload = bodyObj(req);
  const statusVal = String(payload.status || '');
  const notesOrVitals =
    payload.vitalsRecorded !== undefined && payload.vitalsRecorded !== null
      ? payload.vitalsRecorded
      : payload.notes ?? null;
  const allowOverride = req.user?.role === 'admin' && Boolean(payload.adminOverride);
  try {
    const updated = await bookingService.updateBookingStatus(
      bookingId,
      statusVal,
      notesOrVitals,
      payload.progressChecklist ?? null,
      allowOverride
    );
    setNoStore(res);
    return res.status(200).json(updated);
  } catch (err) {
    if (err instanceof BookingDispatchError) {
      setNoStore(res);
      return res.status(err.statusCode).json({
        success: false,
        error: err.message,
        ...(err.detail || {}),
      });
    }
    return sendDbUnavailable(res, err);
  }
}

router.patch('/api/bookings/:bookingId/status', requireRole(['provider', 'admin']), handleUpdateBookingStatus);
router.put('/api/v1/bookings/:bookingId/status', requireRole(['provider', 'admin']), handleUpdateBookingStatus);

async function handleAcceptBooking(req: Request, res: Response) {
  const bookingId = strParam(req.params.bookingId);
  const payload = bodyObj(req);
  try {
    const result = await dispatchService.respondToVisitOfferInDb(
      null,
      bookingId,
      'ACCEPT',
      payload.providerId ? String(payload.providerId) : null
    );
    setNoStore(res);
    if (!result.success) {
      return res.status(Number(result.httpStatus || 409)).json(result);
    }
    return res.status(200).json(result.booking);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.post('/api/bookings/:bookingId/accept', requireRole(['provider', 'admin']), handleAcceptBooking);
router.post('/api/bookings/:bookingId/approve', requireRole(['provider', 'admin']), handleAcceptBooking);

router.post('/api/bookings/:bookingId/decline', requireRole(['provider', 'admin']), async (req, res) => {
  const bookingId = strParam(req.params.bookingId);
  const payload = bodyObj(req);
  try {
    const result = await dispatchService.respondToVisitOfferInDb(
      null,
      bookingId,
      'DECLINE',
      payload.providerId ? String(payload.providerId) : null
    );
    setNoStore(res);
    if (!result.success) {
      return res.status(Number(result.httpStatus || 409)).json(result);
    }
    return res.status(200).json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/bookings/:bookingId/provider-cancel', requireRole(['provider', 'admin']), async (req, res) => {
  const bookingId = strParam(req.params.bookingId);
  const payload = bodyObj(req);
  try {
    const updated = await bookingService.providerCancelBooking(
      bookingId,
      payload.reason ? String(payload.reason) : null
    );
    return res.json({ success: true, booking: updated });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/bookings/:bookingId/enroute', requireRole(['provider', 'admin']), async (req, res) => {
  const bookingId = strParam(req.params.bookingId);
  const payload = bodyObj(req);
  const eta = payload.etaMinutes;
  const etaInt = typeof eta === 'number' && Number.isFinite(eta) ? Math.trunc(eta) : 18;
  try {
    const updated = await bookingService.setBookingEnroute(bookingId, etaInt);
    return res.json(updated);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/bookings/:bookingId/arrived', requireRole(['provider', 'admin']), async (req, res) => {
  const bookingId = strParam(req.params.bookingId);
  try {
    const updated = await bookingService.setBookingArrived(bookingId);
    return res.json(updated);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/bookings/:bookingId/start-service', requireRole(['provider', 'admin']), async (req, res) => {
  const bookingId = strParam(req.params.bookingId);
  const payload = bodyObj(req);
  const otp = payload.otp;
  if (!otp) {
    return res.status(400).json({ error: '4-digit OTP is required to start service' });
  }
  try {
    const result = await bookingService.verifyOtpAndStartService(bookingId, String(otp));
    if (!result.success) {
      return res.status(403).json(result);
    }
    return res.json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.patch('/api/bookings/:bookingId/items/:itemId', requireRole(['provider', 'admin']), async (req, res) => {
  const bookingId = strParam(req.params.bookingId);
  const itemId = strParam(req.params.itemId);
  const payload = bodyObj(req);
  const statusVal = payload.status;
  if (!statusVal) {
    return res.status(400).json({ error: 'Status is required' });
  }
  try {
    const updated = await bookingService.updateBookingItemStatus(
      bookingId,
      itemId,
      String(statusVal)
    );
    return res.json(updated);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/bookings/:bookingId/complete-provider', requireRole(['provider', 'admin']), async (req, res) => {
  const bookingId = strParam(req.params.bookingId);
  const payload = bodyObj(req);
  try {
    const updated = await bookingService.completeBookingByProvider(
      bookingId,
      payload.notes ? String(payload.notes) : null
    );
    setNoStore(res);
    return res.status(200).json(updated);
  } catch (err) {
    if (err instanceof BookingDispatchError) {
      setNoStore(res);
      return res.status(err.statusCode).json({
        success: false,
        error: err.message,
        ...(err.detail || {}),
      });
    }
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/bookings/:bookingId/complete-patient', requireRole(['patient', 'admin']), async (req, res) => {
  const bookingId = strParam(req.params.bookingId);
  const payload = bodyObj(req);
  try {
    const updated = await bookingService.completeBookingByPatient(
      bookingId,
      payload.notes ? String(payload.notes) : null
    );
    setNoStore(res);
    return res.status(200).json(updated);
  } catch (err) {
    if (err instanceof BookingDispatchError) {
      setNoStore(res);
      return res.status(err.statusCode).json({
        success: false,
        error: err.message,
        ...(err.detail || {}),
      });
    }
    return sendDbUnavailable(res, err);
  }
});

async function handleCancelBooking(req: AuthRequest, res: Response) {
  const payload = bodyObj(req);
  const resolvedId = strParam(req.params.bookingId) || String(payload.visit_id || payload.bookingId || '');
  const patientId =
    req.user?.role === 'patient' ? req.user.uid : payload.patient_id || payload.patientId || null;
  const patientPhone = payload.patient_phone || payload.patientPhone || null;
  const reason = payload.reason || null;
  if (!resolvedId) {
    setNoStore(res);
    return res.status(400).json({ success: false, error: 'visit_id / bookingId is required.' });
  }
  try {
    const result = await bookingService.cancelBookingInDb(
      resolvedId,
      patientId ? String(patientId) : null,
      reason ? String(reason) : null,
      patientPhone ? String(patientPhone) : null
    );
    setNoStore(res);
    if (!result.success) {
      return res.status(Number(result.httpStatus || 400)).json({
        success: false,
        error: result.error || 'Could not cancel booking.',
        status: result.currentStatus,
        currentStatus: result.currentStatus,
        booking: result.booking,
      });
    }
    return res.status(200).json({
      success: true,
      status: 'cancelled',
      booking: result.booking,
    });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.post('/api/bookings/:bookingId/cancel', requireRole(['patient', 'provider', 'admin']), handleCancelBooking);
router.patch('/api/bookings/:bookingId/cancel', requireRole(['patient', 'provider', 'admin']), handleCancelBooking);
router.post('/api/v1/bookings/:bookingId/cancel', requireRole(['patient', 'provider', 'admin']), handleCancelBooking);
router.patch('/api/v1/bookings/:bookingId/cancel', requireRole(['patient', 'provider', 'admin']), handleCancelBooking);
router.post('/api/visits/:bookingId/cancel', requireRole(['patient', 'provider', 'admin']), handleCancelBooking);
router.patch('/api/visits/:bookingId/cancel', requireRole(['patient', 'provider', 'admin']), handleCancelBooking);

async function handleSubmitVisitReview(req: AuthRequest, res: Response) {
  const bookingId = strParam(req.params.bookingId);
  const payload = bodyObj(req);
  const requesterId = req.user?.uid || (req.headers['x-user-id'] ? String(req.headers['x-user-id']) : null);
  try {
    const result = await catalogService.submitVisitReview(bookingId, payload, requesterId);
    setNoStore(res);
    if (!result.success) {
      return res.status(Number(result.httpStatus || 400)).json({
        success: false,
        error: result.error || 'Failed to submit visit review.',
      });
    }
    return res.status(201).json({
      success: true,
      review: result.review,
      providerStats: result.providerStats,
      booking: result.booking,
    });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.post('/api/bookings/:bookingId/review', requireRole(['patient', 'admin']), handleSubmitVisitReview);
router.post('/api/v1/bookings/:bookingId/review', requireRole(['patient', 'admin']), handleSubmitVisitReview);

export default router;
