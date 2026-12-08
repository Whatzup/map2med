import express from 'express';
import type { Request, Response } from 'express';

import { NO_STORE_HEADERS } from '../config.ts';
import { withConnection } from '../db.ts';
import { strParam, strQuery } from '../algorithms.ts';
import { requireProviderSelfOrAdmin, requireRole } from '../middleware/rbac.ts';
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

async function handleListServices(_req: Request, res: Response) {
  setNoStore(res);
  try {
    const services = await catalogService.getAllServices();
    return res.json(services);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.get('/api/services', handleListServices);
router.get('/api/v1/services', handleListServices);

async function handleGetService(req: Request, res: Response) {
  setNoStore(res);
  const serviceId = strParam(req.params.serviceId);
  try {
    const service = await catalogService.getServiceById(serviceId);
    if (!service) {
      return res.status(404).json({ success: false, error: 'Service not found' });
    }
    return res.json(service);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.get('/api/services/:serviceId', handleGetService);
router.get('/api/v1/services/:serviceId', handleGetService);

router.post('/api/services', requireRole(['admin']), async (req, res) => {
  try {
    const created = await catalogService.insertService(bodyObj(req));
    setNoStore(res);
    return res.status(201).json(created);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.put('/api/services/:serviceId/pricing', requireRole(['admin']), async (req, res) => {
  const serviceId = strParam(req.params.serviceId);
  const payload = bodyObj(req);
  try {
    const updated = await catalogService.updateServiceRate(
      serviceId,
      Number(payload.price || 0),
      payload.baseAmountLabel ? String(payload.baseAmountLabel) : null
    );
    setNoStore(res);
    return res.status(200).json(updated);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.delete('/api/services/:serviceId', requireRole(['admin']), async (req, res) => {
  const serviceId = strParam(req.params.serviceId);
  try {
    const result = await catalogService.deleteService(serviceId);
    setNoStore(res);
    return res.status(200).json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

async function handleListCategories(_req: Request, res: Response) {
  setNoStore(res);
  try {
    const categories = await catalogService.getAllCategories();
    return res.json(categories);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.get('/api/categories', handleListCategories);
router.get('/api/v1/categories', handleListCategories);

router.get('/api/v1/care-durations', async (_req, res) => {
  setNoStore(res);
  try {
    const durations = await catalogService.getAllCareDurations();
    return res.json(durations);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.get('/api/stats', async (_req, res) => {
  setNoStore(res);
  try {
    const stats = await catalogService.getDatabaseStats();
    return res.json(stats);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.get('/api/providers/best-available', async (_req, res) => {
  try {
    const best = await catalogService.getBestAvailableProvider();
    return res.json(best);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.get('/api/providers', async (req, res) => {
  setNoStore(res);
  const availableOnly = strQuery(req.query.availableOnly, 'false').toLowerCase() === 'true';
  try {
    const providers = await catalogService.getAllProviders(availableOnly);
    return res.json(providers);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.get('/api/v1/specialists', async (req, res) => {
  setNoStore(res);
  void dispatchService.processExpiredDispatches(3000);
  const rawServiceIds = strQuery(req.query.serviceIds);
  const serviceIds = rawServiceIds
    ? rawServiceIds
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const rawLat = strQuery(req.query.patientLat);
  const rawLng = strQuery(req.query.patientLng);
  const patientLat = rawLat !== '' && Number.isFinite(Number(rawLat)) ? Number(rawLat) : null;
  const patientLng = rawLng !== '' && Number.isFinite(Number(rawLng)) ? Number(rawLng) : null;
  const patientId = strQuery(req.query.patientId) || null;

  try {
    const specialists = await withConnection(async (conn) => {
      let resolvedLat = patientLat;
      let resolvedLng = patientLng;
      if ((resolvedLat === null || resolvedLng === null) && patientId) {
        [resolvedLat, resolvedLng] = await dispatchService.resolvePatientCoordinates(conn, {
          patientId,
        });
      }
      return dispatchService.queryEligibleProvidersInDb(
        conn,
        serviceIds,
        resolvedLat,
        resolvedLng,
        [],
        'choose'
      );
    });
    return res.json(specialists);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.patch(
  '/api/providers/:providerId/availability',
  requireRole(['provider', 'admin']),
  requireProviderSelfOrAdmin((req) => strParam(req.params.providerId)),
  async (req, res) => {
    const providerId = strParam(req.params.providerId);
    const payload = bodyObj(req);
    try {
      const updated = await catalogService.toggleProviderAvailability(
        providerId,
        Boolean(payload.isAvailable)
      );
      return res.json(updated);
    } catch (err) {
      return sendDbUnavailable(res, err);
    }
  }
);

router.patch('/api/provider-documents/:docId/verify', requireRole(['admin']), async (req, res) => {
  const docId = strParam(req.params.docId);
  const payload = bodyObj(req);
  try {
    const updated = await catalogService.updateDocumentStatus(
      docId,
      String(payload.status || 'verified'),
      payload.rejectionReason ? String(payload.rejectionReason) : null
    );
    return res.json(updated);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.patch(
  '/api/providers/:providerId/profile',
  requireRole(['provider', 'admin']),
  requireProviderSelfOrAdmin((req) => strParam(req.params.providerId)),
  async (req, res) => {
    const providerId = strParam(req.params.providerId);
    try {
      const updated = await catalogService.updateProviderProfile(providerId, bodyObj(req));
      return res.json({ success: true, provider: updated });
    } catch (err) {
      return sendDbUnavailable(res, err);
    }
  }
);

router.patch(
  '/api/provider/skills',
  requireRole(['provider', 'admin']),
  requireProviderSelfOrAdmin((req) => String((req.body && req.body.providerId) || '')),
  async (req, res) => {
    const payload = bodyObj(req);
    try {
      const targetBadges = payload.badges || payload.skills || [];
      const updated = await catalogService.updateProviderProfile(
        String(payload.providerId || ''),
        { badges: targetBadges }
      );
      return res.json({ success: true, provider: updated });
    } catch (err) {
      return sendDbUnavailable(res, err);
    }
  }
);

router.patch(
  '/api/providers/:providerId/skills',
  requireRole(['provider', 'admin']),
  requireProviderSelfOrAdmin((req) => strParam(req.params.providerId)),
  async (req, res) => {
    const providerId = strParam(req.params.providerId);
    const payload = bodyObj(req);
    try {
      const targetBadges = payload.badges || payload.skills || [];
      const updated = await catalogService.updateProviderProfile(providerId, {
        badges: targetBadges,
      });
      return res.json({ success: true, provider: updated });
    } catch (err) {
      return sendDbUnavailable(res, err);
    }
  }
);

router.post(
  '/api/providers/:providerId/documents',
  requireRole(['provider', 'admin']),
  requireProviderSelfOrAdmin((req) => strParam(req.params.providerId)),
  async (req, res) => {
    const providerId = strParam(req.params.providerId);
    const payload = bodyObj(req);
    try {
      const doc = await catalogService.addProviderDocument(
        providerId,
        String(payload.docType || 'Medical License'),
        String(payload.fileName || 'Credential_Document.pdf')
      );
      return res.status(201).json({ success: true, document: doc });
    } catch (err) {
      return sendDbUnavailable(res, err);
    }
  }
);

export default router;
