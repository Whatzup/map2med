import crypto from 'crypto';
import type { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { SignOptions } from 'jsonwebtoken';
import { parsePhoneNumberFromString } from 'libphonenumber-js';

export interface NormalizedIdentifier {
  type: 'email' | 'phone';
  value: string;
}

export interface UserJwtPayload {
  sub: string;
  role: 'patient' | 'provider' | 'admin';
  email?: string | null;
  name?: string | null;
  providerId?: string | null;
  adminRole?: string | null;
  type?: 'user_access' | 'admin_access';
}

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');
let warnedMissingSecret = false;

export function getUserJwtSecret(): string {
  const configured = (process.env.JWT_SECRET || process.env.SECRET_KEY || '').trim();
  if (configured) return configured;
  if (!warnedMissingSecret) {
    warnedMissingSecret = true;
    console.warn(
      '[Security] JWT_SECRET / SECRET_KEY is not set; using ephemeral in-memory secret for this process.'
    );
  }
  return EPHEMERAL_FALLBACK_SECRET;
}

export function normalizeIdentifier(raw: string): NormalizedIdentifier {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    throw new Error('Email or mobile number is required.');
  }

  if (trimmed.includes('@')) {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(trimmed)) {
      throw new Error('Invalid email address format.');
    }
    return { type: 'email', value: trimmed.toLowerCase() };
  }

  // Default to India (+91) when country code omitted; accepts valid international numbers too
  const phone = parsePhoneNumberFromString(trimmed, 'IN');
  if (!phone || !phone.isValid()) {
    throw new Error('Invalid mobile number. Include country code (e.g., +91 9876543210).');
  }
  return { type: 'phone', value: phone.number };
}

export function normalizePhoneOptional(raw?: string | null): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const phone = parsePhoneNumberFromString(trimmed, 'IN');
  if (!phone || !phone.isValid()) {
    throw new Error('Invalid mobile number. Include country code (e.g., +91 9876543210).');
  }
  return phone.number;
}

export function normalizeEmailOptional(raw?: string | null): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(trimmed)) {
    throw new Error('Invalid email address format.');
  }
  return trimmed.toLowerCase();
}

export function signUserToken(user: {
  uid: string;
  role: 'patient' | 'provider' | 'admin' | string;
  email?: string | null;
  name?: string | null;
  providerId?: string | null;
  adminRole?: string | null;
}): string {
  const secret = getUserJwtSecret();
  const expiresIn = (process.env.JWT_EXPIRES_IN || '7d') as SignOptions['expiresIn'];
  const normalizedRole =
    user.role === 'service_provider'
      ? 'provider'
      : user.role === 'admin'
      ? 'admin'
      : user.role === 'provider'
      ? 'provider'
      : 'patient';

  return jwt.sign(
    {
      sub: user.uid,
      role: normalizedRole,
      email: user.email || null,
      name: user.name || null,
      providerId: user.providerId || null,
      adminRole: user.adminRole || null,
      type: 'user_access',
    },
    secret,
    { algorithm: 'HS256', expiresIn }
  );
}

export function verifyUserToken(token: string): UserJwtPayload | null {
  const raw = String(token || '').trim();
  if (!raw) return null;
  try {
    const decoded = jwt.verify(raw, getUserJwtSecret(), { algorithms: ['HS256'] }) as UserJwtPayload;
    if (!decoded?.sub || !decoded?.role) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function isSecureRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return Boolean(req.secure || proto === 'https' || process.env.NODE_ENV === 'production');
}

export function attachAuthCookie(req: Request, res: Response, token: string): void {
  const secure = isSecureRequest(req);
  res.cookie('m2m_token', token, {
    httpOnly: true,
    secure,
    sameSite: secure ? 'none' : 'lax',
    ...(secure ? { partitioned: true } : {}),
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

export function clearAuthCookie(req: Request, res: Response): void {
  const secure = isSecureRequest(req);
  res.clearCookie('m2m_token', {
    httpOnly: true,
    secure,
    sameSite: secure ? 'none' : 'lax',
    ...(secure ? { partitioned: true } : {}),
    path: '/',
  });
}
