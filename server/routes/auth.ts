import express from 'express';
import type { Request, Response } from 'express';

import { NO_STORE_HEADERS } from '../config.ts';
import { strParam, strQuery } from '../algorithms.ts';
import * as authService from '../services/authService.ts';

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

router.post('/api/users/sync', async (req, res) => {
  const payload = bodyObj(req);
  if (!payload.uid || !payload.email) {
    return res.status(400).json({ detail: 'UID and email required' });
  }
  try {
    const user = await authService.syncOrRegisterUser(payload);
    return res.json(user);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/auth/register', async (req, res) => {
  const payload = bodyObj(req);
  if (!payload.name || !payload.email) {
    return res.status(400).json({ detail: 'Full name and email are required' });
  }
  try {
    const result = await authService.syncOrRegisterUser(payload);
    setNoStore(res);
    return res.status(201).json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/auth/signup', async (req, res) => {
  const payload = bodyObj(req);
  try {
    const result = await authService.signupUser(payload);
    setNoStore(res);
    return res.status(Number(result.httpStatus || 201)).json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/auth/login/password', async (req, res) => {
  const payload = bodyObj(req);
  try {
    const result = await authService.loginWithPassword(
      String(payload.identifier || ''),
      String(payload.password || '')
    );
    setNoStore(res);
    return res.status(Number(result.httpStatus || 200)).json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

async function handleOtpRequest(req: Request, res: Response) {
  const payload = bodyObj(req);
  try {
    const result = await authService.requestOtp(String(payload.identifier || ''));
    setNoStore(res);
    return res.status(Number(result.httpStatus || 200)).json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.post('/api/auth/otp/request', handleOtpRequest);
router.post('/api/auth/otp/send', handleOtpRequest);

router.post('/api/auth/otp/verify', async (req, res) => {
  const payload = bodyObj(req);
  try {
    const result = await authService.verifyOtp(
      String(payload.identifier || ''),
      String(payload.code || ''),
      payload.role ? String(payload.role) : null
    );
    setNoStore(res);
    return res.status(Number(result.httpStatus || 200)).json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/auth/password/forgot', async (req, res) => {
  const payload = bodyObj(req);
  try {
    const result = await authService.forgotPassword(String(payload.identifier || ''));
    setNoStore(res);
    return res.status(Number(result.httpStatus || 200)).json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/auth/logout', async (req, res) => {
  const payload = bodyObj(req);
  const enrichedPayload = {
    ...payload,
    ipAddress: req.ip || 'web-client',
    userAgent: String(req.headers['user-agent'] || 'Map2Medic-Web'),
  };
  try {
    const result = await authService.logoutUser(enrichedPayload);
    setNoStore(res);
    return res.status(200).json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

async function handleGetPatientProfile(req: Request, res: Response) {
  const uid = strQuery(req.query.uid);
  const email = strQuery(req.query.email);
  const phone = strQuery(req.query.phone);
  try {
    const profile = await authService.getPatientProfile({ email, phone, uid });
    if (!profile) {
      return res.status(404).json({ detail: 'Patient profile not found' });
    }
    return res.json(profile);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.get('/api/patient/profile', handleGetPatientProfile);
router.get('/api/users/profile', handleGetPatientProfile);

async function handleUpdatePatientProfile(req: Request, res: Response) {
  const payload = bodyObj(req);
  try {
    const result = await authService.updatePatientProfile(payload);
    return res.json(result);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
}

router.put('/api/patient/profile', handleUpdatePatientProfile);
router.put('/api/users/profile', handleUpdatePatientProfile);

router.get('/api/users/:uid/addresses', async (req, res) => {
  const uid = strParam(req.params.uid);
  try {
    const addrs = await authService.getUserAddresses(uid);
    return res.json(addrs);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.post('/api/users/:uid/addresses', async (req, res) => {
  const uid = strParam(req.params.uid);
  const payload = bodyObj(req);
  try {
    const addr = await authService.addUserAddress(uid, payload);
    setNoStore(res);
    return res.status(201).json(addr);
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.put('/api/users/:uid/addresses/:addressId/default', async (req, res) => {
  const uid = strParam(req.params.uid);
  const addressId = strParam(req.params.addressId);
  try {
    const ok = await authService.setDefaultUserAddress(uid, addressId);
    return res.json({ success: ok });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

router.delete('/api/users/:uid/addresses/:addressId', async (req, res) => {
  const uid = strParam(req.params.uid);
  const addressId = strParam(req.params.addressId);
  try {
    const ok = await authService.deleteUserAddress(uid, addressId);
    return res.json({ success: ok });
  } catch (err) {
    return sendDbUnavailable(res, err);
  }
});

export default router;
