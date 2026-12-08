import express from 'express';
import rateLimit from 'express-rate-limit';
import type { NextFunction, Request, Response } from 'express';

import { NO_STORE_HEADERS } from '../config.ts';
import { intQuery, strParam, strQuery } from '../algorithms.ts';
import {
  HttpError,
  bootstrapFirstAdmin,
  disable2faForAdmin,
  enable2faForAdmin,
  getBootstrapStatus,
  loginAdminCredentials,
  requestAdminEmailOtp,
  requireAdminAuth,
  requireAdminRole,
  requirePermission,
  setup2faForAdmin,
  verifyAdmin2faChallenge,
  verifyAdminEmailOtp,
} from '../services/adminAuth.ts';
import type { AdminRequest } from '../services/adminAuth.ts';
import * as adminService from '../services/adminService.ts';
import { attachAuthCookie, clearAuthCookie } from '../utils/authHelpers.ts';

const router = express.Router();

const adminAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  message: {
    success: false,
    error: 'Too many administrator authentication attempts. Please wait 15 minutes.',
  },
});

const adminOtpLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  message: {
    success: false,
    error: 'Too many administrator OTP requests. Please wait 10 minutes.',
  },
});

function setNoStore(res: Response): void {
  for (const [k, v] of Object.entries(NO_STORE_HEADERS)) {
    res.setHeader(k, v);
  }
}

function bodyObj(req: Request): Record<string, any> {
  return req.body && typeof req.body === 'object' ? req.body : {};
}

function asyncHandler(
  fn: (req: AdminRequest, res: Response, next: NextFunction) => Promise<unknown>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req as AdminRequest, res, next)).catch((err) => {
      if (err instanceof HttpError) {
        setNoStore(res);
        return res.status(err.statusCode).json({
          success: false,
          detail: err.message,
          error: err.message,
        });
      }
      return next(err);
    });
  };
}

// ---------------------------------------------------------------------------
// Admin Auth, First-Run Bootstrap, Email OTP & TOTP 2FA
// ---------------------------------------------------------------------------

router.get(
  '/auth/bootstrap-status',
  asyncHandler(async (_req, res) => {
    const status = await getBootstrapStatus();
    setNoStore(res);
    return res.status(200).json(status);
  })
);

router.post(
  '/auth/bootstrap',
  adminAuthLimiter,
  asyncHandler(async (req, res) => {
    const payload = bodyObj(req);
    const result = await bootstrapFirstAdmin({
      name: String(payload.name || ''),
      email: String(payload.email || ''),
      password: String(payload.password || ''),
      passcode: payload.passcode ? String(payload.passcode) : null,
      enable2fa: Boolean(payload.enable2fa),
      ipAddress: req.ip || 'unknown',
      userAgent: String(req.headers['user-agent'] || ''),
    });
    if (result.accessToken) {
      attachAuthCookie(req, res, String(result.accessToken));
    }
    setNoStore(res);
    return res.status(201).json(result);
  })
);

router.post(
  '/auth/login',
  adminAuthLimiter,
  asyncHandler(async (req, res) => {
    const payload = bodyObj(req);
    const result = await loginAdminCredentials({
      email: String(payload.identifier || payload.username || payload.email || ''),
      password: String(payload.password || ''),
      ipAddress: req.ip || 'unknown',
      userAgent: String(req.headers['user-agent'] || ''),
    });
    if (result.accessToken) {
      attachAuthCookie(req, res, String(result.accessToken));
    }
    setNoStore(res);
    return res.status(200).json(result);
  })
);

router.post(
  '/auth/otp/request',
  adminOtpLimiter,
  asyncHandler(async (req, res) => {
    const payload = bodyObj(req);
    const result = await requestAdminEmailOtp(String(payload.email || payload.identifier || ''));
    setNoStore(res);
    return res.status(200).json(result);
  })
);

router.post(
  '/auth/otp/verify',
  adminAuthLimiter,
  asyncHandler(async (req, res) => {
    const payload = bodyObj(req);
    const result = await verifyAdminEmailOtp({
      email: String(payload.email || payload.identifier || ''),
      code: String(payload.code || ''),
      ipAddress: req.ip || 'unknown',
      userAgent: String(req.headers['user-agent'] || ''),
    });
    if (result.accessToken) {
      attachAuthCookie(req, res, String(result.accessToken));
    }
    setNoStore(res);
    return res.status(200).json(result);
  })
);

router.post(
  '/auth/2fa/verify',
  adminAuthLimiter,
  asyncHandler(async (req, res) => {
    const payload = bodyObj(req);
    const result = await verifyAdmin2faChallenge({
      challengeToken: String(payload.challengeToken || ''),
      code: String(payload.code || ''),
      ipAddress: req.ip || 'unknown',
      userAgent: String(req.headers['user-agent'] || ''),
    });
    if (result.accessToken) {
      attachAuthCookie(req, res, String(result.accessToken));
    }
    setNoStore(res);
    return res.status(200).json(result);
  })
);

router.post('/auth/logout', (req, res) => {
  clearAuthCookie(req, res);
  setNoStore(res);
  return res.status(200).json({ success: true, message: 'Admin session closed.' });
});

router.get(
  '/auth/me',
  requireAdminAuth(),
  asyncHandler(async (req, res) => {
    const admin = req.admin!;
    setNoStore(res);
    return res.status(200).json({
      uid: admin.uid,
      email: admin.email,
      name: admin.name,
      adminRole: admin.adminRole,
      is2faEnabled: admin.is2faEnabled,
      permissions: Array.from(admin.permissions).sort(),
    });
  })
);

router.post(
  '/auth/2fa/setup',
  requireAdminAuth(),
  asyncHandler(async (req, res) => {
    const result = await setup2faForAdmin(req.admin!);
    setNoStore(res);
    return res.status(200).json(result);
  })
);

router.post(
  '/auth/2fa/enable',
  requireAdminAuth(),
  asyncHandler(async (req, res) => {
    const payload = bodyObj(req);
    const result = await enable2faForAdmin(req.admin!, String(payload.code || ''));
    setNoStore(res);
    return res.status(200).json(result);
  })
);

router.post(
  '/auth/2fa/disable',
  requireAdminAuth(),
  asyncHandler(async (req, res) => {
    const payload = bodyObj(req);
    const result = await disable2faForAdmin(req.admin!, String(payload.code || ''));
    setNoStore(res);
    return res.status(200).json(result);
  })
);

// ---------------------------------------------------------------------------
// Overview Metrics & Operational Queue
// ---------------------------------------------------------------------------

router.get(
  '/overview/metrics',
  requirePermission('overview', 'read'),
  asyncHandler(async (_req, res) => {
    const data = await adminService.getOverviewMetrics();
    setNoStore(res);
    return res.status(200).json(data);
  })
);

// ---------------------------------------------------------------------------
// Provider Verification & Bank/PAN KYC
// ---------------------------------------------------------------------------

router.get(
  '/providers/verification-queue',
  requirePermission('providers', 'read'),
  asyncHandler(async (req, res) => {
    const data = await adminService.listProvidersForVerification({
      statusFilter: strQuery(req.query.status, 'all'),
      search: strQuery(req.query.search, ''),
      page: intQuery(req.query.page, 1, 1, 10000),
      limit: intQuery(req.query.limit, 20, 1, 100),
    });
    setNoStore(res);
    return res.status(200).json(data);
  })
);

router.post(
  '/providers/:providerId/verify',
  requirePermission('providers', 'verify'),
  asyncHandler(async (req, res) => {
    const payload = bodyObj(req);
    const result = await adminService.verifyProviderAccount({
      admin: req.admin!,
      providerId: strParam(req.params.providerId),
      verificationStatus: String(payload.verificationStatus || payload.status || ''),
      rejectionReason: payload.rejectionReason ? String(payload.rejectionReason) : null,
      licenseExpiresAt: payload.licenseExpiresAt ? String(payload.licenseExpiresAt) : null,
      commissionRatePct:
        payload.commissionRatePct !== undefined && payload.commissionRatePct !== null
          ? Number(payload.commissionRatePct)
          : null,
      notes: payload.notes ? String(payload.notes) : null,
    });
    setNoStore(res);
    return res.status(200).json(result);
  })
);

router.patch(
  '/providers/:providerId/documents/:docId',
  requirePermission('providers', 'verify'),
  asyncHandler(async (req, res) => {
    const payload = bodyObj(req);
    const result = await adminService.verifyProviderDocumentAdmin({
      admin: req.admin!,
      providerId: strParam(req.params.providerId),
      docId: strParam(req.params.docId),
      status: String(payload.status || ''),
      rejectionReason: payload.rejectionReason ? String(payload.rejectionReason) : null,
      documentExpiryDate: payload.documentExpiryDate ? String(payload.documentExpiryDate) : null,
      reviewNotes: payload.reviewNotes ? String(payload.reviewNotes) : null,
    });
    setNoStore(res);
    return res.status(200).json(result);
  })
);

router.post(
  '/providers/:providerId/verify-bank',
  requirePermission('providers', 'verify'),
  asyncHandler(async (req, res) => {
    const payload = bodyObj(req);
    const result = await adminService.upsertAndVerifyProviderBank({
      admin: req.admin!,
      providerId: strParam(req.params.providerId),
      accountHolderName: String(payload.accountHolderName || ''),
      accountNumber: payload.accountNumber ? String(payload.accountNumber) : null,
      ifscCode: String(payload.ifscCode || ''),
      upiId: payload.upiId ? String(payload.upiId) : null,
      panNumber: String(payload.panNumber || ''),
      pennyDropStatus: String(payload.pennyDropStatus || 'verified'),
    });
    setNoStore(res);
    return res.status(200).json(result);
  })
);

// ---------------------------------------------------------------------------
// Live Bookings & Visit Inspector
// ---------------------------------------------------------------------------

router.get(
  '/bookings',
  requirePermission('bookings', 'read'),
  asyncHandler(async (req, res) => {
    const data = await adminService.listAdminBookings({
      bucket: strQuery(req.query.bucket, 'all'),
      search: strQuery(req.query.search, ''),
      page: intQuery(req.query.page, 1, 1, 10000),
      limit: intQuery(req.query.limit, 20, 1, 100),
    });
    setNoStore(res);
    return res.status(200).json(data);
  })
);

router.get(
  '/bookings/:bookingId/timeline',
  requirePermission('bookings', 'read'),
  asyncHandler(async (req, res) => {
    const data = await adminService.getAdminBookingTimeline(
      req.admin!,
      strParam(req.params.bookingId)
    );
    setNoStore(res);
    return res.status(200).json(data);
  })
);

router.post(
  '/bookings/:bookingId/reassign',
  requirePermission('bookings', 'write'),
  asyncHandler(async (req, res) => {
    const payload = bodyObj(req);
    const result = await adminService.reassignBookingProviderAdmin({
      admin: req.admin!,
      bookingId: strParam(req.params.bookingId),
      providerId: payload.providerId ? String(payload.providerId) : null,
      mode: String(payload.mode || 'MANUAL'),
      reason: String(payload.reason || 'Admin operational reassignment'),
    });
    setNoStore(res);
    return res.status(200).json(result);
  })
);

router.patch(
  '/bookings/:bookingId/override-status',
  requirePermission('bookings', 'override'),
  asyncHandler(async (req, res) => {
    const payload = bodyObj(req);
    const result = await adminService.overrideBookingStatusAdmin({
      admin: req.admin!,
      bookingId: strParam(req.params.bookingId),
      newStatus: String(payload.status || ''),
      reason: String(payload.reason || ''),
    });
    setNoStore(res);
    return res.status(200).json(result);
  })
);

// ---------------------------------------------------------------------------
// Users & Admin Staff RBAC
// ---------------------------------------------------------------------------

router.get(
  '/users',
  requirePermission('users', 'read'),
  asyncHandler(async (req, res) => {
    const data = await adminService.listAdminUsers({
      roleFilter: strQuery(req.query.role, 'all'),
      statusFilter: strQuery(req.query.status, 'all'),
      search: strQuery(req.query.search, ''),
      page: intQuery(req.query.page, 1, 1, 10000),
      limit: intQuery(req.query.limit, 20, 1, 100),
    });
    setNoStore(res);
    return res.status(200).json(data);
  })
);

router.patch(
  '/users/:uid/status',
  requirePermission('users', 'write'),
  asyncHandler(async (req, res) => {
    const payload = bodyObj(req);
    const result = await adminService.updateUserAccountStatus({
      admin: req.admin!,
      targetUid: strParam(req.params.uid),
      accountStatus: String(payload.accountStatus || ''),
      reason: payload.reason ? String(payload.reason) : null,
    });
    setNoStore(res);
    return res.status(200).json(result);
  })
);

router.post(
  '/staff',
  requireAdminRole(['super_admin']),
  asyncHandler(async (req, res) => {
    const payload = bodyObj(req);
    const result = await adminService.createOrUpdateAdminStaff({
      admin: req.admin!,
      name: String(payload.name || ''),
      email: String(payload.email || ''),
      adminRole: String(payload.adminRole || ''),
      password: payload.password ? String(payload.password) : null,
    });
    setNoStore(res);
    return res.status(200).json(result);
  })
);

// ---------------------------------------------------------------------------
// Catalog & Pricing
// ---------------------------------------------------------------------------

router.get(
  '/catalog/services',
  requirePermission('catalog', 'read'),
  asyncHandler(async (req, res) => {
    const data = await adminService.listAdminCatalog({
      category: strQuery(req.query.category, 'all'),
      search: strQuery(req.query.search, ''),
      page: intQuery(req.query.page, 1, 1, 10000),
      limit: intQuery(req.query.limit, 50, 1, 100),
    });
    setNoStore(res);
    return res.status(200).json(data);
  })
);

router.post(
  '/catalog/services',
  requirePermission('catalog', 'write'),
  asyncHandler(async (req, res) => {
    const result = await adminService.createAdminService(req.admin!, bodyObj(req));
    setNoStore(res);
    return res.status(201).json(result);
  })
);

router.patch(
  '/catalog/services/:serviceId',
  requirePermission('catalog', 'write'),
  asyncHandler(async (req, res) => {
    const result = await adminService.updateAdminService(
      req.admin!,
      strParam(req.params.serviceId),
      bodyObj(req)
    );
    setNoStore(res);
    return res.status(200).json(result);
  })
);

router.delete(
  '/catalog/services/:serviceId',
  requirePermission('catalog', 'write'),
  asyncHandler(async (req, res) => {
    const result = await adminService.deleteAdminService(req.admin!, strParam(req.params.serviceId));
    setNoStore(res);
    return res.status(200).json(result);
  })
);

// ---------------------------------------------------------------------------
// Audit Logs
// ---------------------------------------------------------------------------

router.get(
  '/audit-logs',
  requirePermission('audit_logs', 'read'),
  asyncHandler(async (req, res) => {
    const data = await adminService.listAdminAuditLogs({
      targetType: strQuery(req.query.targetType, 'all'),
      actionFilter: strQuery(req.query.action, ''),
      search: strQuery(req.query.search, ''),
      page: intQuery(req.query.page, 1, 1, 10000),
      limit: intQuery(req.query.limit, 30, 1, 100),
    });
    setNoStore(res);
    return res.status(200).json(data);
  })
);

export default router;
