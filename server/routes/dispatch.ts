import express from 'express';
import type { Request, Response } from 'express';

import {
  ACCEPTANCE_WINDOW_SECONDS,
  NO_STORE_HEADERS,
  PRE_ACCEPTANCE_REDACTION_STATUSES,
} from '../config.ts';
import {
  executeStmt,
  queryAll,
  queryOne,
  safeIsoUtc,
  safeJsonParse,
  withConnection,
} from '../db.ts';
import { strParam, strQuery } from '../algorithms.ts';
import { requireAuth, requireProviderSelfOrAdmin, requireRole } from '../middleware/rbac.ts';
import * as bookingService from '../services/bookingService.ts';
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

router.get('/api/v1/tracking/:bookingId', requireAuth(), async (req, res) => {
  setNoStore(res);
  const bookingId = strParam(req.params.bookingId);
  try {
    const booking = await bookingService.getSingleBooking(bookingId);
    if (!booking) {
      return res.status(404).json({ error: 'Booking not found' });
    }
    const statusLower = String(booking.status || '').toLowerCase();
    if (PRE_ACCEPTANCE_REDACTION_STATUSES.has(statusLower)) {
      return res.json({
        status: booking.status,
        providerRedacted: true,
        masked_call_enabled: false,
        message: booking.statusMessage || 'Finding and confirming your care provider...',
      });
    }
    const coords = booking.exactCoordinates || {};
    return res.json({
      status: booking.status,
      providerRedacted: false,
      masked_call_enabled: true,
      eta_minutes: booking.currentEtaMinutes || 15,
      latitude: coords.latitude ?? null,
      longitude: coords.longitude ?? null,
      speed_kmh: 28.0,
      providerName: booking.providerName,
      providerTitle: booking.providerTitle,
      providerAvatar: booking.providerAvatar,
      providerRating: booking.providerRating,
      providerSkills: booking.providerSkills || [],
      notes: 'Active tracking updates',
    });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

async function handleGetEligibleProviders(req: Request, res: Response) {
  setNoStore(res);
  void dispatchService.processExpiredDispatches(3000);

  const rawServiceIds = strQuery(req.query.serviceIds);
  let serviceIds = rawServiceIds
    ? rawServiceIds
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const rawLat = strQuery(req.query.patientLat);
  const rawLng = strQuery(req.query.patientLng);
  const patientLat = rawLat !== '' && Number.isFinite(Number(rawLat)) ? Number(rawLat) : null;
  const patientLng = rawLng !== '' && Number.isFinite(Number(rawLng)) ? Number(rawLng) : null;
  const bookingId = strQuery(req.query.bookingId) || null;
  const patientId = strQuery(req.query.patientId) || null;
  const mode = strQuery(req.query.mode) || null;

  try {
    const eligible = await withConnection(async (conn) => {
      let resolvedLat = patientLat;
      let resolvedLng = patientLng;
      let excludeIds: string[] = [];
      let bkRow: Record<string, any> | null = null;

      if (bookingId) {
        bkRow = await queryOne(
          conn,
          'SELECT booking_items, address_id, patient_id FROM bookings WHERE id = ? LIMIT 1;',
          [bookingId]
        );
        if (bkRow?.booking_items && !serviceIds.length) {
          const items = safeJsonParse(bkRow.booking_items) || [];
          if (Array.isArray(items)) {
            serviceIds = items
              .filter((i: any) => i && typeof i === 'object' && (i.serviceId || i.id))
              .map((i: any) => String(i.serviceId || i.id));
          }
        }
        if (!serviceIds.length) {
          const itemRows = await queryAll(
            conn,
            'SELECT service_id FROM booking_items WHERE booking_id = ?;',
            [bookingId]
          );
          serviceIds = itemRows
            .filter((r) => r.service_id)
            .map((r) => String(r.service_id));
        }
        const decRows = await queryAll(
          conn,
          "SELECT DISTINCT provider_id FROM visit_dispatch_attempts WHERE visit_id = ? AND outcome = 'declined';",
          [bookingId]
        );
        excludeIds = decRows.filter((r) => r.provider_id).map((r) => String(r.provider_id));
      }

      if (resolvedLat === null || resolvedLng === null) {
        [resolvedLat, resolvedLng] = await dispatchService.resolvePatientCoordinates(conn, {
          bookingRow: bkRow,
          patientId,
        });
      }

      return dispatchService.queryEligibleProvidersInDb(
        conn,
        serviceIds,
        resolvedLat,
        resolvedLng,
        excludeIds,
        mode
      );
    });
    return res.json(eligible);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.get('/api/v1/providers/eligible', handleGetEligibleProviders);
router.get('/api/providers/eligible', handleGetEligibleProviders);

router.post('/api/v1/bookings/:bookingId/request-provider', requireRole(['patient', 'admin']), async (req, res) => {
  const bookingId = strParam(req.params.bookingId);
  const payload = bodyObj(req);
  const providerId = payload.providerId;
  if (!providerId) {
    setNoStore(res);
    return res.status(400).json({ error: 'providerId is required' });
  }

  try {
    const result = await dispatchService.dispatchNextProviderForVisitInDb(bookingId, {
      preferredProviderId: String(providerId),
    });
    setNoStore(res);
    if (!result.success) {
      return res.status(Number(result.httpStatus || 409)).json(result);
    }
    return res.status(200).json({
      success: true,
      requestId: result.requestId,
      bookingId,
      status: result.status,
      bookingStatus: result.bookingStatus,
      expiresInSeconds: ACCEPTANCE_WINDOW_SECONDS,
      expiresAt: result.expiresAt,
      maskedCallEnabled: false,
      message: 'Finding and confirming your care provider...',
    });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.get('/api/v1/bookings/:bookingId/request-status', requireAuth(), async (req, res) => {
  setNoStore(res);
  const bookingId = strParam(req.params.bookingId);
  await dispatchService.processExpiredDispatches(2000);

  try {
    const responsePayload = await withConnection(async (conn) => {
      const booking = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? LIMIT 1;', [
        bookingId,
      ]);
      if (!booking) {
        return { status: 'NONE', remainingSeconds: 0, bookingId };
      }

      const bkStatusLower = String(booking.status || '').toLowerCase();
      if (bkStatusLower === 'no_provider_available') {
        return {
          status: 'NO_PROVIDER_AVAILABLE',
          bookingStatus: 'no_provider_available',
          remainingSeconds: 0,
          bookingId,
          maskedCallEnabled: false,
          message: 'No providers are currently available. Please retry.',
        };
      }
      if (bkStatusLower === 'cancelled') {
        return {
          status: 'CANCELLED',
          bookingStatus: 'cancelled',
          remainingSeconds: 0,
          bookingId,
          maskedCallEnabled: false,
        };
      }

      if (!PRE_ACCEPTANCE_REDACTION_STATUSES.has(bkStatusLower)) {
        const enriched =
          (await dispatchService.redactAndEnrichBooking(
            conn,
            dispatchService.mapBookingRow(booking)
          )) || {};
        return {
          status: 'ACCEPTED',
          bookingStatus: booking.status,
          remainingSeconds: 0,
          bookingId,
          providerId: enriched.providerId ?? booking.provider_id ?? null,
          maskedCallEnabled: true,
          provider: {
            id: enriched.providerId ?? booking.provider_id ?? null,
            name: enriched.providerName ?? booking.provider_name ?? null,
            title: enriched.providerTitle ?? null,
            avatar: enriched.providerAvatar ?? null,
            rating: enriched.providerRating ?? null,
            reviewCount: enriched.providerReviewCount ?? null,
            experienceYears: enriched.providerExperienceYears ?? null,
            skills: enriched.providerSkills || [],
            qualifications: enriched.providerQualifications ?? null,
            maskedCallEnabled: true,
          },
        };
      }

      const queryLatestAttempt = () =>
        queryOne(
          conn,
          `SELECT *, (TIMESTAMPDIFF(SECOND, NOW(), expires_at)) AS remaining_seconds
           FROM visit_dispatch_attempts
           WHERE visit_id = ?
           ORDER BY (outcome = 'pending') DESC, pass_number DESC, attempt_number DESC, requested_at DESC
           LIMIT 1;`,
          [bookingId]
        );

      let attempt = await queryLatestAttempt();

      if (
        attempt &&
        attempt.outcome === 'pending' &&
        Number(attempt.remaining_seconds || 0) <= 0 &&
        String(booking.assignment_mode || 'AUTO').toUpperCase() === 'AUTO'
      ) {
        await dispatchService.dispatchNextProviderForVisitInDb(bookingId);
        const recheckBk = await queryOne(conn, 'SELECT * FROM bookings WHERE id = ? LIMIT 1;', [
          bookingId,
        ]);
        if (recheckBk && String(recheckBk.status || '').toLowerCase() === 'no_provider_available') {
          return {
            status: 'NO_PROVIDER_AVAILABLE',
            bookingStatus: 'no_provider_available',
            remainingSeconds: 0,
            bookingId,
            maskedCallEnabled: false,
            message: 'No providers are currently available. Please retry.',
          };
        }
        attempt = await queryLatestAttempt();
      }

      if (!attempt) {
        return {
          status: 'NONE',
          bookingStatus: booking.status,
          remainingSeconds: 0,
          bookingId,
          maskedCallEnabled: false,
          message: 'Finding and confirming your care provider...',
        };
      }

      const remainingSeconds = Math.max(0, Number.parseInt(String(attempt.remaining_seconds || 0), 10) || 0);
      const mode = String(booking.assignment_mode || 'AUTO').toUpperCase();
      const attemptProviderId = attempt.provider_id ? String(attempt.provider_id) : null;
      const manualProviderId = mode === 'MANUAL' ? attemptProviderId : null;
      let providerSummary: Record<string, any> | null = null;

      if (attemptProviderId) {
        const pRow = await queryOne(
          conn,
          `SELECT p.id, p.title, p.avatar, u.name
           FROM providers p
           LEFT JOIN users u ON p.user_id = u.uid
           WHERE p.id = ?
           LIMIT 1;`,
          [attemptProviderId]
        );
        if (pRow) {
          providerSummary = {
            id: pRow.id,
            name: pRow.name || 'Selected Care Specialist',
            title: pRow.title || 'Registered Nurse (RN)',
            avatar: pRow.avatar || '',
          };
        }
      }

      if (attempt.outcome === 'pending' && remainingSeconds > 0) {
        return {
          status: 'PENDING',
          bookingStatus: booking.status,
          remainingSeconds,
          bookingId,
          requestId: attempt.id,
          attemptNumber: attempt.attempt_number,
          passNumber: attempt.pass_number,
          assignmentMode: mode,
          selectedProviderId: manualProviderId,
          requestedProviderId: attemptProviderId,
          selectedProviderSummary: providerSummary,
          maskedCallEnabled: false,
          message:
            mode === 'MANUAL' && providerSummary
              ? `Direct request sent to ${providerSummary.name}. Waiting for confirmation...`
              : providerSummary
                ? `Awaiting confirmation from ${providerSummary.name}...`
                : 'Finding and confirming your care provider...',
        };
      }

      if (attempt.outcome === 'declined') {
        return {
          status: 'REJECTED',
          bookingStatus: booking.status,
          remainingSeconds: 0,
          bookingId,
          requestId: attempt.id,
          assignmentMode: mode,
          selectedProviderId: manualProviderId,
          requestedProviderId: attemptProviderId,
          selectedProviderSummary: providerSummary,
          maskedCallEnabled: false,
          message:
            mode === 'MANUAL'
              ? 'Selected specialist declined this request.'
              : 'Provider was unable to accept. Choosing next specialist...',
        };
      }

      if (attempt.outcome === 'timed_out' || remainingSeconds <= 0) {
        return {
          status: 'EXPIRED',
          bookingStatus: booking.status,
          remainingSeconds: 0,
          bookingId,
          requestId: attempt.id,
          assignmentMode: mode,
          selectedProviderId: manualProviderId,
          requestedProviderId: attemptProviderId,
          selectedProviderSummary: providerSummary,
          maskedCallEnabled: false,
          message: '20-second response window elapsed.',
        };
      }

      return {
        status: 'NONE',
        bookingStatus: booking.status,
        remainingSeconds: 0,
        bookingId,
        assignmentMode: mode,
        maskedCallEnabled: false,
      };
    });

    return res.json(responsePayload);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/v1/booking-requests/:requestId/respond', requireRole(['provider', 'admin']), async (req, res) => {
  const requestId = strParam(req.params.requestId);
  const payload = bodyObj(req);
  const action = String(payload.action || '').toUpperCase();
  if (!['ACCEPT', 'DECLINE'].includes(action)) {
    setNoStore(res);
    return res.status(400).json({ error: 'Invalid action. Expected ACCEPT or DECLINE.' });
  }
  try {
    const result = await dispatchService.respondToVisitOfferInDb(
      requestId,
      null,
      action,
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

router.get(
  '/api/v1/providers/:providerId/incoming-requests',
  requireRole(['provider', 'admin']),
  requireProviderSelfOrAdmin((req) => strParam(req.params.providerId)),
  async (req, res) => {
  setNoStore(res);
  const providerId = strParam(req.params.providerId);
  await dispatchService.processExpiredDispatches(2000);

  try {
    const requests = await withConnection(async (conn) => {
      const rows = await queryAll(
        conn,
        `SELECT vda.id AS request_id, vda.visit_id AS booking_id, vda.provider_id,
                vda.attempt_number, vda.pass_number, vda.expires_at,
                (TIMESTAMPDIFF(SECOND, NOW(), vda.expires_at)) AS remaining_seconds,
                b.service_name, b.patient_name, b.delivery_address,
                b.total_amount, b.booking_items, b.assignment_mode
         FROM visit_dispatch_attempts vda
         JOIN bookings b ON vda.visit_id = b.id
         WHERE vda.provider_id = ?
           AND vda.outcome = 'pending'
           AND vda.expires_at > NOW()
           AND b.status IN ('requested', 'awaiting_provider_approval', 'assigning')
         ORDER BY vda.requested_at DESC;`,
        [providerId]
      );
      return rows
        .filter((r) => Number(r.remaining_seconds || 0) > 0)
        .map((r) => ({
          requestId: r.request_id,
          bookingId: r.booking_id,
          providerId: r.provider_id,
          attemptNumber: r.attempt_number || 1,
          passNumber: r.pass_number || 1,
          remainingSeconds: Math.max(0, Number.parseInt(String(r.remaining_seconds || 0), 10) || 0),
          expiresAt: safeIsoUtc(r.expires_at),
          serviceName: r.service_name,
          patientName: r.patient_name,
          deliveryAddress: r.delivery_address,
          totalAmount: Number(r.total_amount || 0),
          assignmentMode: r.assignment_mode || 'AUTO',
          bookingItems: safeJsonParse(r.booking_items),
        }));
    });
    return res.json(requests);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/v1/bookings/:bookingId/switch-to-auto', requireRole(['patient', 'admin']), async (req, res) => {
  const bookingId = strParam(req.params.bookingId);
  try {
    await withConnection(async (conn) => {
      await executeStmt(
        conn,
        "UPDATE visit_dispatch_attempts SET outcome = 'timed_out', responded_at = COALESCE(responded_at, NOW()) WHERE visit_id = ? AND outcome = 'pending';",
        [bookingId]
      );
      await executeStmt(
        conn,
        "UPDATE booking_requests SET status = 'EXPIRED', responded_at = COALESCE(responded_at, NOW()) WHERE booking_id = ? AND status = 'PENDING';",
        [bookingId]
      );
      await executeStmt(
        conn,
        "UPDATE bookings SET assignment_mode = 'AUTO', status = 'requested', provider_id = NULL, provider_name = NULL, request_expires_at = NULL WHERE id = ? AND LOWER(status) NOT IN ('accepted', 'enroute', 'on_the_way', 'in_progress', 'completed', 'cancelled');",
        [bookingId]
      );
    });

    const result = await dispatchService.dispatchNextProviderForVisitInDb(bookingId);
    setNoStore(res);
    if (!result.success) {
      return res.status(Number(result.httpStatus || 400)).json(result);
    }
    return res.status(200).json({
      success: true,
      bookingId,
      assignmentMode: 'AUTO',
      status: result.bookingStatus || 'requested',
      requestId: result.requestId,
      expiresInSeconds: ACCEPTANCE_WINDOW_SECONDS,
      booking: result.booking,
      maskedCallEnabled: false,
      message:
        result.bookingStatus === 'no_provider_available'
          ? 'No providers are currently available. Please retry.'
          : 'Auto-dispatch started. Finding and confirming your care provider...',
    });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/v1/bookings/:bookingId/retry-dispatch', requireRole(['patient', 'admin']), async (req, res) => {
  const bookingId = strParam(req.params.bookingId);
  try {
    await withConnection((conn) =>
      executeStmt(
        conn,
        "UPDATE bookings SET status = 'requested', assignment_mode = 'AUTO', provider_id = NULL, provider_name = NULL, request_expires_at = NULL WHERE id = ? AND LOWER(status) IN ('no_provider_available', 'requested', 'assigning');",
        [bookingId]
      )
    );
    const result = await dispatchService.dispatchNextProviderForVisitInDb(bookingId, {
      ignorePriorTimeouts: true,
    });
    setNoStore(res);
    if (!result.success) {
      return res.status(Number(result.httpStatus || 400)).json(result);
    }
    return res.status(200).json({
      success: true,
      bookingId,
      status: result.bookingStatus || 'requested',
      requestId: result.requestId,
      expiresInSeconds: ACCEPTANCE_WINDOW_SECONDS,
      booking: result.booking,
      maskedCallEnabled: false,
      message:
        result.bookingStatus === 'no_provider_available'
          ? 'No providers are currently available. Please retry shortly.'
          : 'Retrying dispatch. Finding and confirming your care provider...',
    });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

export default router;
