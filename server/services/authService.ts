import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { cert, getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { base36Now, normalizeLast10Digits, randomInt } from '../algorithms.ts';
import {
  executeStmt,
  num,
  queryAll,
  queryOne,
  withConnection,
  withTransaction,
  type DbConnection,
  type DbRow,
} from '../db.ts';
import { ensureAdminSchema } from './adminSchema.ts';
import { ensureAuthSchema } from './authSchema.ts';
import { isWhatsAppConfigured, sendWhatsAppOtp } from './whatsappService.ts';
import {
  normalizeEmailOptional,
  normalizeIdentifier,
  normalizePhoneOptional,
  signUserToken,
} from '../utils/authHelpers.ts';

const BCRYPT_ROUNDS = 12;
const OTP_TTL_MINUTES = 5;
const OTP_MAX_ATTEMPTS = 5;
const LOCKOUT_MAX_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;

export type OtpChannel = 'email' | 'whatsapp' | 'sms';

let mailTransporterCache: Transporter | null = null;

function isSmtpConfigured(): boolean {
  return Boolean(
    (process.env.SMTP_USER || '').trim() &&
      (process.env.SMTP_PASS || '').trim()
  );
}

function getMailTransporter(): Transporter {
  if (!isSmtpConfigured()) {
    throw new Error(
      'Email OTP delivery is not configured on the server (missing SMTP_USER / SMTP_PASS).'
    );
  }
  if (!mailTransporterCache) {
    const port = Number.parseInt(String(process.env.SMTP_PORT || '465'), 10) || 465;
    const secureRaw = (process.env.SMTP_SECURE || '').trim().toLowerCase();
    const secure = secureRaw
      ? secureRaw === 'true' || secureRaw === '1' || secureRaw === 'yes'
      : port === 465;
    mailTransporterCache = nodemailer.createTransport({
      host: (process.env.SMTP_HOST || 'smtp.hostinger.com').trim(),
      port,
      secure,
      auth: {
        user: (process.env.SMTP_USER || '').trim(),
        pass: (process.env.SMTP_PASS || '').trim(),
      },
    });
  }
  return mailTransporterCache;
}

function resolveSmtpFrom(): { name: string; address: string } {
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const rawFrom = (process.env.SMTP_FROM || '')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .trim();
  if (!rawFrom) {
    return { name: 'Map2Medic Security', address: smtpUser };
  }

  const angleMatch = rawFrom.match(/^(.*?)<\s*([^<>\s@]+@[^<>\s@]+)\s*>\s*$/);
  if (angleMatch) {
    const name =
      angleMatch[1].trim().replace(/^["']+|["']+$/g, '').trim() || 'Map2Medic Security';
    const addr = angleMatch[2].trim();
    return { name, address: addr || smtpUser };
  }

  const emailMatch = rawFrom.match(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/);
  if (emailMatch && emailMatch[1]) {
    const addr = emailMatch[1].trim();
    const name =
      rawFrom
        .replace(emailMatch[0], '')
        .trim()
        .replace(/^["'<]+|["'>]+$/g, '')
        .trim() || 'Map2Medic Security';
    return { name, address: addr || smtpUser };
  }

  return { name: rawFrom, address: smtpUser };
}

function isFirebaseAdminConfigured(): boolean {
  return Boolean(
    (process.env.FIREBASE_PROJECT_ID || '').trim() &&
      (process.env.FIREBASE_CLIENT_EMAIL || '').trim() &&
      (process.env.FIREBASE_PRIVATE_KEY || '').trim()
  );
}

function getFirebaseAdminApp(): App {
  if (!isFirebaseAdminConfigured()) {
    throw new Error(
      'Firebase Admin verification is not configured on the server (missing FIREBASE_* credentials).'
    );
  }
  if (!getApps().length) {
    initializeApp({
      credential: cert({
        projectId: process.env.FIREBASE_PROJECT_ID!.trim(),
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL!.trim(),
        privateKey: process.env.FIREBASE_PRIVATE_KEY!.replace(/\\n/g, '\n'),
      }),
    });
  }
  return getApp();
}

export function getAuthCapabilities() {
  const smsProvider = (process.env.SMS_PROVIDER || 'firebase').trim().toLowerCase();
  return {
    emailPassword: true,
    mobilePassword: true,
    emailOtp: isSmtpConfigured(),
    whatsappOtp: isWhatsAppConfigured(),
    smsProvider: smsProvider === 'msg91' ? 'msg91' : 'firebase',
    msg91Configured: Boolean(
      smsProvider === 'msg91' &&
        (process.env.MSG91_AUTH_KEY || '').trim() &&
        (process.env.MSG91_TEMPLATE_ID || '').trim()
    ),
    firebaseAdminConfigured: isFirebaseAdminConfigured(),
  };
}

function hashPassword(password: string): string {
  return bcrypt.hashSync(password, BCRYPT_ROUNDS);
}

function verifyPassword(password: string, hashed: string): boolean {
  if (!password || !hashed) return false;
  try {
    return bcrypt.compareSync(password, hashed);
  } catch {
    return false;
  }
}

function parseCoord(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const parsed = Number(val);
  return Number.isFinite(parsed) ? parsed : null;
}

async function fetchProviderMeta(
  conn: Parameters<Parameters<typeof withConnection>[0]>[0],
  uid: string,
  userRow?: Record<string, any> | null
): Promise<Record<string, any> | null> {
  let prow = await queryOne(
    conn,
    `SELECT id, title, avatar, experience_years, hourly_rate, is_available,
            current_location_name, verification_status, average_rating, total_reviews
     FROM providers WHERE user_id = ? LIMIT 1;`,
    [uid]
  );
  if (!prow) {
    const provId = `prov-${uid.slice(-12)}`;
    await executeStmt(
      conn,
      `INSERT IGNORE INTO providers
        (id, user_id, title, experience_years, hourly_rate, is_available, current_location_name, verification_status, created_at)
       VALUES (?, ?, 'Registered Nurse (RN)', 2, 55, 1, 'Delhi NCR', 'pending_review', NOW());`,
      [provId, uid]
    );
    prow = await queryOne(
      conn,
      `SELECT id, title, avatar, experience_years, hourly_rate, is_available,
              current_location_name, verification_status, average_rating, total_reviews
       FROM providers WHERE user_id = ? OR id = ? LIMIT 1;`,
      [uid, provId]
    );
  }
  if (!prow) return null;
  return {
    id: prow.id,
    name: userRow?.name || '',
    email: userRow?.email || '',
    phone: userRow?.phone || '',
    title: prow.title,
    avatar: prow.avatar || '',
    experienceYears: Number(prow.experience_years || 1),
    hourlyRate: Number(prow.hourly_rate || 50),
    isAvailable: Boolean(prow.is_available),
    currentLocationName: prow.current_location_name || '',
    verificationStatus: prow.verification_status || 'pending_review',
    rating: Number(prow.average_rating || 0),
    reviewCount: Number(prow.total_reviews || 0),
  };
}

async function recordLoginAudit(
  conn: Parameters<Parameters<typeof withConnection>[0]>[0],
  uid: string,
  status: string,
  ipAddress?: string,
  userAgent?: string
): Promise<void> {
  await executeStmt(
    conn,
    `INSERT INTO user_logins (id, user_id, login_at, ip_address, user_agent, status)
     VALUES (?, ?, NOW(), ?, ?, ?);`,
    [
      `lgn-${base36Now()}-${randomInt(100, 999)}`,
      uid,
      String(ipAddress || 'web-client').slice(0, 95),
      String(userAgent || 'Map2Medic-Web').slice(0, 250),
      status.slice(0, 48),
    ]
  );
}

function formatUserResponse(
  user: Record<string, any>,
  providerMeta?: Record<string, any> | null,
  extra?: Record<string, any>
): Record<string, any> {
  const uid = String(user.uid || user.id);
  const rawRole = String(user.role || 'patient').toLowerCase();
  const role: 'patient' | 'provider' | 'admin' =
    rawRole === 'admin'
      ? 'admin'
      : rawRole === 'provider' || rawRole === 'service_provider'
      ? 'provider'
      : 'patient';

  const userObj: Record<string, any> = {
    id: uid,
    uid,
    name: user.name || '',
    fullName: user.name || '',
    email: user.email || null,
    phone: user.phone || null,
    role,
    is_email_verified: Boolean(user.is_email_verified),
    is_phone_verified: Boolean(user.is_phone_verified),
    is_verified: Boolean(user.is_email_verified || user.is_phone_verified),
    whatsapp_opt_in: user.whatsapp_opt_in === undefined ? true : Boolean(user.whatsapp_opt_in),
    account_status: user.account_status || 'active',
    ...(extra || {}),
  };

  if (providerMeta) {
    userObj.provider = providerMeta;
    userObj.verification_status = providerMeta.verificationStatus || 'pending_review';
  }
  return userObj;
}

// ---------------------------------------------------------------------------
// 1. FULL SIGNUP (Patient or Provider ONLY — Admin self-assignment blocked)
// ---------------------------------------------------------------------------
export async function signupUser(
  payload: Record<string, any>,
  reqMeta?: { ipAddress?: string; userAgent?: string }
): Promise<Record<string, any>> {
  await Promise.all([ensureAuthSchema(), ensureAdminSchema()]);

  const name = String(payload.fullName || payload.name || '').trim();
  if (!name || name.length < 2) {
    return { success: false, httpStatus: 400, error: 'Full name is required.' };
  }

  let normalizedEmail: string | null = null;
  let normalizedPhone: string | null = null;
  try {
    normalizedEmail = normalizeEmailOptional(payload.email);
    normalizedPhone = normalizePhoneOptional(payload.phone);
  } catch (err: any) {
    return { success: false, httpStatus: 400, error: err?.message || 'Invalid email or mobile number.' };
  }

  if (!normalizedEmail && !normalizedPhone) {
    return {
      success: false,
      httpStatus: 400,
      error: 'At least a valid email address or mobile number is required.',
    };
  }

  const password = String(payload.password || '');
  if (!password || password.length < 8) {
    return {
      success: false,
      httpStatus: 400,
      error: 'Password must be at least 8 characters long.',
    };
  }

  // Strictly block client-supplied role='admin' escalation
  const requestedRole = String(payload.role || 'patient').trim().toLowerCase();
  const role: 'patient' | 'provider' =
    requestedRole === 'provider' || requestedRole === 'service_provider' ? 'provider' : 'patient';

  const licenceNumber = String(payload.licenseNumber || payload.licenceNumber || '').trim();
  if (role === 'provider' && !licenceNumber) {
    return {
      success: false,
      httpStatus: 400,
      error: 'Medical / Nursing license registration number is required for provider accounts.',
    };
  }

  const profession = String(payload.profession || payload.title || 'Registered Nurse (RN)').trim();
  const title = String(payload.title || profession || 'Registered Nurse (RN)').trim();
  const issuingBody = String(payload.issuingBody || '').trim();
  const qualifications = String(payload.qualifications || '').trim();
  const expYears = Math.max(0, Number.parseInt(String(payload.experienceYears || 2), 10) || 2);
  const hourlyRate = Math.max(0, num(payload.hourlyRate, 55));
  const credentialDocUrl = String(payload.credentialDocUrl || '').trim();
  const address = String(payload.address || payload.currentLocationName || '').trim();
  const avatar = String(payload.avatar || '').trim();
  const dob = payload.dateOfBirth ? String(payload.dateOfBirth).trim() : null;
  const gender = payload.gender ? String(payload.gender).trim() : null;
  const lat = parseCoord(payload.latitude ?? payload.lat);
  const lng = parseCoord(payload.longitude ?? payload.lng);

  const userId = `usr-${crypto.randomUUID()}`;
  const passwordHash = hashPassword(password);
  let providerMeta: Record<string, any> | null = null;

  try {
    providerMeta = await withTransaction<Record<string, any> | null>(async (conn) => {
      if (normalizedEmail) {
        const dupEmail = await queryOne(
          conn,
          'SELECT uid FROM users WHERE LOWER(email) = ? LIMIT 1;',
          [normalizedEmail]
        );
        if (dupEmail) {
          throw new Error('DUPLICATE_ACCOUNT');
        }
      }
      if (normalizedPhone) {
        const dupPhone = await queryOne(
          conn,
          'SELECT uid FROM users WHERE phone = ? LIMIT 1;',
          [normalizedPhone]
        );
        if (dupPhone) {
          throw new Error('DUPLICATE_ACCOUNT');
        }
      }

      await executeStmt(
        conn,
        `INSERT INTO users
          (uid, email, name, phone, whatsapp_opt_in, role, account_status, password_hash,
           is_email_verified, is_phone_verified, last_login_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?, 0, 0, NOW(), NOW());`,
        [
          userId,
          normalizedEmail,
          name,
          normalizedPhone,
          payload.whatsappOptIn === false ? 0 : 1,
          role,
          passwordHash,
        ]
      );

      if (role === 'patient') {
        const patId = `pat-${userId}`;
        await executeStmt(
          conn,
          `INSERT INTO patients
            (id, user_id, relationship_to_user, patient_full_name, avatar, gender, date_of_birth,
             emergency_contact_phone, is_primary_profile, created_at)
           VALUES (?, ?, 'self', ?, ?, ?, ?, ?, 1, NOW());`,
          [
            patId,
            userId,
            name,
            avatar || null,
            gender,
            dob || null,
            normalizePhoneOptional(payload.emergencyContactPhone) || null,
          ]
        );
        if (address) {
          await executeStmt(
            conn,
            `INSERT INTO user_addresses
              (id, user_id, label, full_address, landmark, latitude, longitude, is_default, is_primary, created_at)
             VALUES (?, ?, 'HOME', ?, '', ?, ?, 1, 1, NOW());`,
            [`addr-${base36Now()}`, userId, address, lat, lng]
          );
        }
      } else {
        const provId = `prov-${userId.slice(-12)}`;
        const profId = `prof-${base36Now()}`;
        await executeStmt(
          conn,
          `INSERT INTO providers
            (id, user_id, title, avatar, experience_years, is_available, current_location_name,
             hourly_rate, date_of_birth, verification_status, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 'pending_review', NOW());`,
          [
            provId,
            userId,
            title,
            avatar || null,
            expYears,
            address || 'Delhi NCR',
            hourlyRate,
            dob || null,
          ]
        );
        await executeStmt(
          conn,
          `INSERT INTO provider_profiles
            (id, user_id, profession, licence_number, issuing_body, qualifications,
             years_of_experience, credential_doc_url, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW());`,
          [
            profId,
            userId,
            profession,
            licenceNumber,
            issuingBody,
            qualifications,
            expYears,
            credentialDocUrl,
          ]
        );
        const txProviderMeta: Record<string, any> = {
          id: provId,
          name,
          email: normalizedEmail || '',
          phone: normalizedPhone || '',
          title,
          avatar,
          experienceYears: expYears,
          hourlyRate,
          isAvailable: true,
          currentLocationName: address || 'Delhi NCR',
          verificationStatus: 'pending_review',
          rating: 0,
          reviewCount: 0,
        };
        await recordLoginAudit(conn, userId, 'signup_success', reqMeta?.ipAddress, reqMeta?.userAgent);
        return txProviderMeta;
      }

      await recordLoginAudit(conn, userId, 'signup_success', reqMeta?.ipAddress, reqMeta?.userAgent);
      return null;
    });
  } catch (err: any) {
    if (err?.message === 'DUPLICATE_ACCOUNT') {
      return {
        success: false,
        httpStatus: 409,
        error: 'An account with this email or mobile number already exists.',
      };
    }
    throw err;
  }

  const user = formatUserResponse(
    {
      uid: userId,
      name,
      email: normalizedEmail,
      phone: normalizedPhone,
      role,
      account_status: 'active',
      is_email_verified: 0,
      is_phone_verified: 0,
    },
    providerMeta,
    { address }
  );

  const token = signUserToken({
    uid: userId,
    role,
    email: normalizedEmail,
    name,
    providerId: providerMeta?.id || null,
  });

  return {
    success: true,
    httpStatus: 201,
    token,
    user,
    role,
    account_status: 'active',
    verification_status: role === 'provider' ? 'pending_review' : 'verified',
    message:
      role === 'provider'
        ? 'Account registered successfully. Your clinical credentials are queued for administrative verification.'
        : 'Account created successfully! Welcome to Map2Medic.',
  };
}

// ---------------------------------------------------------------------------
// 2. PASSWORD LOGIN (Email or E.164 Mobile, 5-attempt / 15-min lockout)
// ---------------------------------------------------------------------------
export async function loginWithPassword(
  rawIdentifier: string,
  password: string,
  reqMeta?: { ipAddress?: string; userAgent?: string }
): Promise<Record<string, any>> {
  await Promise.all([ensureAuthSchema(), ensureAdminSchema()]);

  if (!rawIdentifier || !password) {
    return {
      success: false,
      httpStatus: 400,
      error: 'Email/Mobile and password are required.',
    };
  }

  let normalized;
  try {
    normalized = normalizeIdentifier(rawIdentifier);
  } catch (err: any) {
    return {
      success: false,
      httpStatus: 400,
      error: err?.message || 'Enter a valid email address or mobile number.',
    };
  }

  return withConnection(async (conn) => {
    let user: Record<string, any> | null = null;
    if (normalized.type === 'email') {
      user = await queryOne(
        conn,
        'SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1;',
        [normalized.value]
      );
    } else {
      const last10 = normalizeLast10Digits(normalized.value);
      user = await queryOne(
        conn,
        `SELECT * FROM users
         WHERE phone = ?
            OR (LENGTH(?) >= 10 AND RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(phone, ''), '+', ''), ' ', ''), '-', ''), 10) = ?)
         LIMIT 1;`,
        [normalized.value, last10, last10]
      );
    }

    if (!user || !user.password_hash) {
      return {
        success: false,
        httpStatus: 401,
        error: 'Invalid credentials. Please check your details or use OTP sign-in.',
      };
    }

    const accountStatus = String(user.account_status || 'active').toLowerCase();
    if (accountStatus === 'suspended' || accountStatus === 'deactivated') {
      return {
        success: false,
        httpStatus: 403,
        error: 'This account is suspended or deactivated. Contact Map2Medic support.',
      };
    }

    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      return {
        success: false,
        httpStatus: 429,
        error: 'Account temporarily locked due to multiple failed attempts. Try again in 15 minutes.',
      };
    }

    const valid = verifyPassword(password, String(user.password_hash));
    if (!valid) {
      const attempts = Number(user.failed_login_attempts || 0) + 1;
      const lockUntil =
        attempts >= LOCKOUT_MAX_ATTEMPTS
          ? new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000)
          : null;
      await executeStmt(
        conn,
        'UPDATE users SET failed_login_attempts = ?, locked_until = ? WHERE uid = ?;',
        [attempts, lockUntil, user.uid]
      );
      await recordLoginAudit(
        conn,
        String(user.uid),
        'failed_password',
        reqMeta?.ipAddress,
        reqMeta?.userAgent
      );
      if (lockUntil) {
        return {
          success: false,
          httpStatus: 429,
          error:
            'Account temporarily locked for 15 minutes due to 5 incorrect password attempts.',
        };
      }
      return {
        success: false,
        httpStatus: 401,
        error: 'Invalid credentials. Please check your password and try again.',
      };
    }

    await executeStmt(
      conn,
      'UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_login_at = NOW() WHERE uid = ?;',
      [user.uid]
    );
    await recordLoginAudit(conn, String(user.uid), 'password_login', reqMeta?.ipAddress, reqMeta?.userAgent);

    const providerMeta = ['provider', 'service_provider'].includes(String(user.role).toLowerCase())
      ? await fetchProviderMeta(conn, String(user.uid), user)
      : null;

    const userPayload = formatUserResponse(user, providerMeta);
    const token = signUserToken({
      uid: String(user.uid),
      role: String(user.role),
      email: user.email,
      name: user.name,
      providerId: providerMeta?.id || null,
      adminRole: user.admin_role || null,
    });

    return {
      success: true,
      httpStatus: 200,
      token,
      user: userPayload,
      role: userPayload.role,
      account_status: userPayload.account_status,
      message: 'Login successful.',
    };
  });
}

// ---------------------------------------------------------------------------
// 3. REQUEST OTP (Email SMTP, Meta WhatsApp Cloud API, Firebase/MSG91 SMS)
// ---------------------------------------------------------------------------
export async function requestOtp(
  rawIdentifier: string,
  preferredChannel?: OtpChannel | string,
  options?: { adminOnly?: boolean; purpose?: 'login' | 'password_reset' }
): Promise<Record<string, any>> {
  await Promise.all([ensureAuthSchema(), ensureAdminSchema()]);

  if (!rawIdentifier) {
    return { success: false, httpStatus: 400, error: 'Email or mobile number is required.' };
  }

  let normalized;
  try {
    normalized = normalizeIdentifier(rawIdentifier);
  } catch (err: any) {
    return {
      success: false,
      httpStatus: 400,
      error: err?.message || 'Invalid email or mobile number format.',
    };
  }

  let channel: OtpChannel;
  if (normalized.type === 'email') {
    channel = 'email';
  } else if (options?.adminOnly) {
    return {
      success: false,
      httpStatus: 400,
      error: 'Administrator OTP verification requires a registered admin email address.',
    };
  } else if (preferredChannel === 'sms') {
    channel = 'sms';
  } else if (preferredChannel === 'whatsapp') {
    if (!isWhatsAppConfigured()) {
      return {
        success: false,
        httpStatus: 503,
        error:
          'WhatsApp Cloud API is not configured on this server yet. Please use SMS OTP, Email OTP, or Password login.',
      };
    }
    channel = 'whatsapp';
  } else {
    channel = isWhatsAppConfigured() ? 'whatsapp' : 'sms';
  }

  if (options?.adminOnly) {
    const adminUser = await withConnection((conn) =>
      queryOne(
        conn,
        "SELECT uid, account_status FROM users WHERE LOWER(email) = ? AND role = 'admin' LIMIT 1;",
        [normalized.value]
      )
    );
    if (!adminUser) {
      return {
        success: false,
        httpStatus: 403,
        error: 'No active administrator account exists for this email address.',
      };
    }
    if (String(adminUser.account_status || 'active') !== 'active') {
      return {
        success: false,
        httpStatus: 403,
        error: 'This administrator account is suspended.',
      };
    }
  }

  // Firebase Client Phone Auth mode (no server OTP stored; client confirms ID token)
  const smsProvider = (process.env.SMS_PROVIDER || 'firebase').trim().toLowerCase();
  if (channel === 'sms' && smsProvider === 'firebase') {
    return {
      success: true,
      httpStatus: 200,
      channel: 'sms',
      mode: 'firebase_client',
      identifier: normalized.value,
      message: 'Proceed with Firebase SMS verification on your device.',
    };
  }

  if (channel === 'email' && !isSmtpConfigured()) {
    return {
      success: false,
      httpStatus: 503,
      error:
        'Hostinger SMTP email delivery is not configured yet (SMTP_USER / SMTP_PASS missing). Use Password or Google sign-in, or configure SMTP.',
    };
  }

  if (
    channel === 'sms' &&
    smsProvider === 'msg91' &&
    (!(process.env.MSG91_AUTH_KEY || '').trim() || !(process.env.MSG91_TEMPLATE_ID || '').trim())
  ) {
    return {
      success: false,
      httpStatus: 503,
      error: 'MSG91 SMS gateway is not configured on the server.',
    };
  }

  const plainOtp = crypto.randomInt(100000, 1000000).toString();
  const otpHash = bcrypt.hashSync(plainOtp, 10);
  const otpId = `otp-${crypto.randomUUID()}`;

  await withConnection(async (conn) => {
    // Invalidate previous active OTPs for same identifier & channel
    await executeStmt(
      conn,
      'UPDATE auth_otps SET is_used = 1 WHERE identifier = ? AND channel = ? AND is_used = 0;',
      [normalized.value, channel]
    );
    await executeStmt(
      conn,
      `INSERT INTO auth_otps
        (id, identifier, channel, otp_code, otp_hash, expires_at, attempts, is_used, created_at)
       VALUES (?, ?, ?, '******', ?, DATE_ADD(NOW(), INTERVAL ${OTP_TTL_MINUTES} MINUTE), 0, 0, NOW());`,
      [otpId, normalized.value, channel, otpHash]
    );
  });

  try {
    if (channel === 'email') {
      const transporter = getMailTransporter();
      const smtpUser = (process.env.SMTP_USER || '').trim();
      const fromObj = resolveSmtpFrom();
      const subjectPrefix =
        options?.purpose === 'password_reset' ? 'Password Reset Code' : 'Verification Code';
      await transporter.sendMail({
        from: fromObj,
        envelope: smtpUser.includes('@')
          ? { from: smtpUser, to: normalized.value }
          : undefined,
        to: normalized.value,
        subject: `${plainOtp} is your Map2Medic ${subjectPrefix}`,
        html: `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
            <h2 style="color: #084d3e; margin-top: 0;">Map2Medic ${subjectPrefix}</h2>
            <p style="color: #334155; font-size: 14px; line-height: 1.5;">
              Use the 6-digit code below to verify your identity. It expires in <strong>${OTP_TTL_MINUTES} minutes</strong>.
            </p>
            <div style="font-size: 30px; font-weight: 800; letter-spacing: 8px; padding: 16px; background: #f0fdf4; color: #064e3b; text-align: center; border-radius: 10px; border: 1px solid #bbf7d0; margin: 20px 0;">
              ${plainOtp}
            </div>
            <p style="color: #64748b; font-size: 12px; margin-bottom: 0;">
              Never share this code with anyone. If you did not request this, you can safely ignore this email.
            </p>
          </div>
        `,
      });
    } else if (channel === 'whatsapp') {
      const wamid = await sendWhatsAppOtp(normalized.value, plainOtp);
      if (wamid) {
        await withConnection((conn) =>
          executeStmt(conn, 'UPDATE auth_otps SET provider_message_id = ? WHERE id = ?;', [
            wamid,
            otpId,
          ])
        );
      }
    } else if (channel === 'sms' && smsProvider === 'msg91') {
      const res = await fetch('https://control.msg91.com/api/v5/otp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          authkey: process.env.MSG91_AUTH_KEY!.trim(),
        },
        body: JSON.stringify({
          template_id: process.env.MSG91_TEMPLATE_ID!.trim(),
          mobile: normalized.value.replace(/^\+/, ''),
          otp: plainOtp,
        }),
      });
      if (!res.ok) {
        throw new Error('Failed to dispatch SMS verification code via MSG91 gateway.');
      }
    }
  } catch (err: any) {
    // Invalidate unsent OTP immediately so dead codes do not remain active
    await withConnection((conn) =>
      executeStmt(conn, 'UPDATE auth_otps SET is_used = 1 WHERE id = ?;', [otpId])
    ).catch(() => {});
    return {
      success: false,
      httpStatus: 502,
      error: err?.message || 'Unable to deliver verification code.',
    };
  }

  return {
    success: true,
    httpStatus: 200,
    channel,
    mode: 'server_otp',
    identifier: normalized.value,
    expiresInSeconds: OTP_TTL_MINUTES * 60,
    message: `6-digit verification code sent via ${channel.toUpperCase()} to ${normalized.value}.`,
  };
}

// ---------------------------------------------------------------------------
// 4. STRICT OTP VERIFICATION (Zero Demo Bypass - TASK-05.2)
// ---------------------------------------------------------------------------
export async function verifyOtpRecord(
  rawIdentifier: string,
  code: string,
  channel?: OtpChannel | string | null
): Promise<{ ok: true; type: 'email' | 'phone'; value: string; channel: OtpChannel } | { ok: false; httpStatus: number; error: string }> {
  await Promise.all([ensureAuthSchema(), ensureAdminSchema()]);

  let normalized;
  try {
    normalized = normalizeIdentifier(rawIdentifier);
  } catch (err: any) {
    return {
      ok: false,
      httpStatus: 400,
      error: err?.message || 'Invalid email or mobile number.',
    };
  }

  const trimmedCode = String(code || '').trim();
  if (!/^\d{6}$/.test(trimmedCode)) {
    return {
      ok: false,
      httpStatus: 400,
      error: 'Verification code must be 6 digits.',
    };
  }

  const resolvedChannel: OtpChannel =
    normalized.type === 'email'
      ? 'email'
      : channel === 'sms'
      ? 'sms'
      : channel === 'whatsapp'
      ? 'whatsapp'
      : isWhatsAppConfigured()
      ? 'whatsapp'
      : 'sms';

  return withConnection(async (conn) => {
    const record = await queryOne(
      conn,
      `SELECT id, otp_hash, attempts, expires_at
       FROM auth_otps
       WHERE identifier = ? AND channel = ? AND is_used = 0
       ORDER BY created_at DESC
       LIMIT 1;`,
      [normalized.value, resolvedChannel]
    );

    if (!record || !record.otp_hash) {
      return {
        ok: false as const,
        httpStatus: 400,
        error: 'No active verification code found. Please request a new code.',
      };
    }

    if (new Date() > new Date(record.expires_at)) {
      await executeStmt(conn, 'UPDATE auth_otps SET is_used = 1 WHERE id = ?;', [record.id]);
      return {
        ok: false as const,
        httpStatus: 400,
        error: 'Verification code has expired. Please request a new one.',
      };
    }

    if (Number(record.attempts || 0) >= OTP_MAX_ATTEMPTS) {
      await executeStmt(conn, 'UPDATE auth_otps SET is_used = 1 WHERE id = ?;', [record.id]);
      return {
        ok: false as const,
        httpStatus: 429,
        error: 'Maximum verification attempts exceeded. Please request a new code.',
      };
    }

    const isMatch = bcrypt.compareSync(trimmedCode, String(record.otp_hash));
    if (!isMatch) {
      const nextAttempts = Number(record.attempts || 0) + 1;
      await executeStmt(
        conn,
        'UPDATE auth_otps SET attempts = ?, is_used = CASE WHEN ? >= ? THEN 1 ELSE is_used END WHERE id = ?;',
        [nextAttempts, nextAttempts, OTP_MAX_ATTEMPTS, record.id]
      );
      return {
        ok: false as const,
        httpStatus: 400,
        error: 'Incorrect 6-digit verification code.',
      };
    }

    // Single-use invalidation immediately upon match
    await executeStmt(conn, 'UPDATE auth_otps SET is_used = 1 WHERE id = ?;', [record.id]);
    return {
      ok: true as const,
      type: normalized.type,
      value: normalized.value,
      channel: resolvedChannel,
    };
  });
}

export async function verifyOtp(
  rawIdentifier: string,
  code: string,
  preferredRole?: string | null,
  preferredChannel?: OtpChannel | string | null,
  reqMeta?: { ipAddress?: string; userAgent?: string }
): Promise<Record<string, any>> {
  const verification = await verifyOtpRecord(rawIdentifier, code, preferredChannel);
  if (!verification.ok) {
    return { success: false, httpStatus: verification.httpStatus, error: verification.error };
  }

  return withConnection(async (conn) => {
    let user: Record<string, any> | null = null;
    if (verification.type === 'email') {
      user = await queryOne(
        conn,
        'SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1;',
        [verification.value]
      );
    } else {
      const last10 = normalizeLast10Digits(verification.value);
      user = await queryOne(
        conn,
        `SELECT * FROM users
         WHERE phone = ?
            OR (LENGTH(?) >= 10 AND RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(phone, ''), '+', ''), ' ', ''), '-', ''), 10) = ?)
         LIMIT 1;`,
        [verification.value, last10, last10]
      );
    }

    let providerMeta: Record<string, any> | null = null;
    if (!user) {
      // Never allow creating an admin via public OTP verification
      const resolvedRole: 'patient' | 'provider' =
        preferredRole === 'provider' || preferredRole === 'service_provider' ? 'provider' : 'patient';
      const newUid = `usr-${crypto.randomUUID()}`;
      const defaultName =
        verification.type === 'email'
          ? verification.value.split('@')[0]
          : `User ${verification.value.slice(-4)}`;
      const emailVal = verification.type === 'email' ? verification.value : null;
      const phoneVal = verification.type === 'phone' ? verification.value : null;

      await executeStmt(
        conn,
        `INSERT INTO users
          (uid, email, name, phone, role, account_status, is_email_verified, is_phone_verified, last_login_at, created_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, NOW(), NOW());`,
        [
          newUid,
          emailVal,
          defaultName,
          phoneVal,
          resolvedRole,
          verification.type === 'email' ? 1 : 0,
          verification.type === 'phone' ? 1 : 0,
        ]
      );

      if (resolvedRole === 'patient') {
        await executeStmt(
          conn,
          `INSERT INTO patients
            (id, user_id, relationship_to_user, patient_full_name, emergency_contact_phone, is_primary_profile, created_at)
           VALUES (?, ?, 'self', ?, NULL, 1, NOW());`,
          [`pat-${newUid}`, newUid, defaultName]
        );
      } else {
        const provId = `prov-${newUid.slice(-12)}`;
        await executeStmt(
          conn,
          `INSERT INTO providers
            (id, user_id, title, experience_years, hourly_rate, is_available, current_location_name, verification_status, created_at)
           VALUES (?, ?, 'Registered Nurse (RN)', 2, 55, 1, 'Delhi NCR', 'pending_review', NOW());`,
          [provId, newUid]
        );
        providerMeta = {
          id: provId,
          title: 'Registered Nurse (RN)',
          isAvailable: true,
          currentLocationName: 'Delhi NCR',
          verificationStatus: 'pending_review',
        };
      }

      user = await queryOne(conn, 'SELECT * FROM users WHERE uid = ? LIMIT 1;', [newUid]);
    } else {
      const accountStatus = String(user.account_status || 'active').toLowerCase();
      if (accountStatus === 'suspended' || accountStatus === 'deactivated') {
        return {
          success: false,
          httpStatus: 403,
          error: 'This account has been suspended or deactivated.',
        };
      }
      // Do not authenticate admins on the public patient/provider OTP route
      if (String(user.role).toLowerCase() === 'admin') {
        return {
          success: false,
          httpStatus: 403,
          error: 'Administrator accounts must sign in through the Governance Console (/admin).',
        };
      }
      const verifiedCol =
        verification.type === 'email' ? 'is_email_verified' : 'is_phone_verified';
      await executeStmt(
        conn,
        `UPDATE users SET ${verifiedCol} = 1, last_login_at = NOW() WHERE uid = ?;`,
        [user.uid]
      );
      if (['provider', 'service_provider'].includes(String(user.role).toLowerCase())) {
        providerMeta = await fetchProviderMeta(conn, String(user.uid), user);
      }
    }

    await recordLoginAudit(
      conn,
      String(user!.uid),
      `otp_${verification.channel}`,
      reqMeta?.ipAddress,
      reqMeta?.userAgent
    );

    const userPayload = formatUserResponse(user!, providerMeta);
    const token = signUserToken({
      uid: String(user!.uid),
      role: userPayload.role,
      email: user!.email,
      name: user!.name,
      providerId: providerMeta?.id || null,
    });

    return {
      success: true,
      httpStatus: 200,
      token,
      user: userPayload,
      role: userPayload.role,
      account_status: userPayload.account_status,
      message: 'Verification successful.',
    };
  });
}

// ---------------------------------------------------------------------------
// 5. FIREBASE ID TOKEN EXCHANGE (Google, Apple, Firebase Phone SMS)
// ---------------------------------------------------------------------------
export async function verifyFirebaseTokenAndSyncUser(
  idToken: string,
  preferredRole?: string | null,
  reqMeta?: { ipAddress?: string; userAgent?: string }
): Promise<Record<string, any>> {
  await Promise.all([ensureAuthSchema(), ensureAdminSchema()]);

  if (!idToken || !idToken.trim()) {
    return { success: false, httpStatus: 400, error: 'Firebase idToken is required.' };
  }

  let decoded: DecodedIdToken;
  try {
    const app = getFirebaseAdminApp();
    decoded = await getAuth(app).verifyIdToken(idToken.trim());
  } catch (err: any) {
    return {
      success: false,
      httpStatus: 401,
      error: err?.message || 'Unable to verify Firebase identity token.',
    };
  }

  const uid = decoded.uid;
  const normalizedEmail = decoded.email ? decoded.email.trim().toLowerCase() : null;
  let normalizedPhone: string | null = null;
  if (decoded.phone_number) {
    try {
      normalizedPhone = normalizePhoneOptional(decoded.phone_number);
    } catch {
      normalizedPhone = decoded.phone_number;
    }
  }
  const signInProvider = decoded.firebase?.sign_in_provider;

  let uidColumn: 'google_uid' | 'apple_uid' | null = null;
  if (signInProvider === 'google.com') uidColumn = 'google_uid';
  if (signInProvider === 'apple.com') uidColumn = 'apple_uid';

  return withConnection(async (conn) => {
    const conditions: string[] = [];
    const params: any[] = [];

    if (uidColumn) {
      conditions.push(`${uidColumn} = ?`);
      params.push(uid);
    }
    if (normalizedEmail) {
      conditions.push('(LOWER(email) = ? AND email IS NOT NULL)');
      params.push(normalizedEmail);
    }
    if (normalizedPhone) {
      const last10 = normalizeLast10Digits(normalizedPhone);
      conditions.push(
        `(phone = ? OR (LENGTH(?) >= 10 AND RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(phone, ''), '+', ''), ' ', ''), '-', ''), 10) = ?))`
      );
      params.push(normalizedPhone, last10, last10);
    }

    let user: Record<string, any> | null = null;
    if (conditions.length > 0) {
      user = await queryOne(
        conn,
        `SELECT * FROM users WHERE ${conditions.join(' OR ')} LIMIT 1;`,
        params
      );
    }

    let providerMeta: Record<string, any> | null = null;
    if (!user) {
      const resolvedRole: 'patient' | 'provider' =
        preferredRole === 'provider' || preferredRole === 'service_provider' ? 'provider' : 'patient';
      const newUid = `usr-${crypto.randomUUID()}`;
      const displayName =
        (decoded.name && String(decoded.name).trim()) ||
        (normalizedEmail ? normalizedEmail.split('@')[0] : null) ||
        (normalizedPhone ? `User ${normalizedPhone.slice(-4)}` : 'Map2Medic User');

      await executeStmt(
        conn,
        `INSERT INTO users
          (uid, email, name, phone, role, account_status,
           ${uidColumn ? `${uidColumn},` : ''}
           is_email_verified, is_phone_verified, last_login_at, created_at)
         VALUES (?, ?, ?, ?, ?, 'active', ${uidColumn ? '?,' : ''} ?, ?, NOW(), NOW());`,
        [
          newUid,
          normalizedEmail,
          displayName,
          normalizedPhone,
          resolvedRole,
          ...(uidColumn ? [uid] : []),
          Boolean(normalizedEmail && decoded.email_verified !== false) ? 1 : 0,
          Boolean(normalizedPhone) ? 1 : 0,
        ]
      );

      if (resolvedRole === 'patient') {
        await executeStmt(
          conn,
          `INSERT INTO patients
            (id, user_id, relationship_to_user, patient_full_name, avatar, emergency_contact_phone, is_primary_profile, created_at)
           VALUES (?, ?, 'self', ?, ?, NULL, 1, NOW());`,
          [`pat-${newUid}`, newUid, displayName, decoded.picture || null]
        );
      } else {
        const provId = `prov-${newUid.slice(-12)}`;
        await executeStmt(
          conn,
          `INSERT INTO providers
            (id, user_id, title, avatar, experience_years, hourly_rate, is_available, current_location_name, verification_status, created_at)
           VALUES (?, ?, 'Registered Nurse (RN)', ?, 2, 55, 1, 'Delhi NCR', 'pending_review', NOW());`,
          [provId, newUid, decoded.picture || null]
        );
        providerMeta = {
          id: provId,
          title: 'Registered Nurse (RN)',
          avatar: decoded.picture || '',
          isAvailable: true,
          currentLocationName: 'Delhi NCR',
          verificationStatus: 'pending_review',
        };
      }

      user = await queryOne(conn, 'SELECT * FROM users WHERE uid = ? LIMIT 1;', [newUid]);
    } else {
      const accountStatus = String(user.account_status || 'active').toLowerCase();
      if (accountStatus === 'suspended' || accountStatus === 'deactivated') {
        return {
          success: false,
          httpStatus: 403,
          error: 'This account has been suspended or deactivated.',
        };
      }
      if (String(user.role).toLowerCase() === 'admin') {
        return {
          success: false,
          httpStatus: 403,
          error: 'Administrator accounts must sign in through the Governance Console (/admin).',
        };
      }

      const updates: string[] = ['last_login_at = NOW()'];
      const updateParams: any[] = [];
      if (uidColumn && !user[uidColumn]) {
        updates.push(`${uidColumn} = ?`);
        updateParams.push(uid);
      }
      if (normalizedEmail && decoded.email_verified !== false) {
        updates.push('is_email_verified = 1');
      }
      if (normalizedPhone) {
        updates.push('is_phone_verified = 1');
      }
      updateParams.push(user.uid);
      await executeStmt(conn, `UPDATE users SET ${updates.join(', ')} WHERE uid = ?;`, updateParams);

      if (['provider', 'service_provider'].includes(String(user.role).toLowerCase())) {
        providerMeta = await fetchProviderMeta(conn, String(user.uid), user);
      }
    }

    await recordLoginAudit(
      conn,
      String(user!.uid),
      `firebase_${signInProvider || 'token'}`,
      reqMeta?.ipAddress,
      reqMeta?.userAgent
    );

    const userPayload = formatUserResponse(user!, providerMeta);
    const token = signUserToken({
      uid: String(user!.uid),
      role: userPayload.role,
      email: user!.email,
      name: user!.name,
      providerId: providerMeta?.id || null,
    });

    return {
      success: true,
      httpStatus: 200,
      token,
      user: userPayload,
      role: userPayload.role,
      account_status: userPayload.account_status,
      message: 'Signed in successfully.',
    };
  });
}

// ---------------------------------------------------------------------------
// 6. FORGOT & RESET PASSWORD (Verified 6-Digit OTP, Never Leaks Reset Code)
// ---------------------------------------------------------------------------
export async function forgotPassword(
  rawIdentifier: string,
  channel?: OtpChannel | string
): Promise<Record<string, any>> {
  if (!rawIdentifier) {
    return { success: false, httpStatus: 400, error: 'Email or mobile number is required.' };
  }
  const res = await requestOtp(rawIdentifier, channel, { purpose: 'password_reset' });
  if (!res.success) return res;
  return {
    success: true,
    httpStatus: 200,
    channel: res.channel,
    mode: res.mode,
    identifier: res.identifier,
    expiresInSeconds: res.expiresInSeconds,
    message: `If an account exists for ${res.identifier}, a 6-digit password recovery code has been sent via ${String(res.channel).toUpperCase()}.`,
  };
}

export async function resetPasswordWithOtp(
  rawIdentifier: string,
  code: string,
  newPassword: string,
  channel?: OtpChannel | string | null
): Promise<Record<string, any>> {
  if (!newPassword || newPassword.length < 8) {
    return {
      success: false,
      httpStatus: 400,
      error: 'New password must be at least 8 characters long.',
    };
  }
  const verification = await verifyOtpRecord(rawIdentifier, code, channel);
  if (!verification.ok) {
    return { success: false, httpStatus: verification.httpStatus, error: verification.error };
  }

  const hashed = hashPassword(newPassword);
  return withConnection(async (conn) => {
    let user: Record<string, any> | null = null;
    if (verification.type === 'email') {
      user = await queryOne(conn, 'SELECT uid FROM users WHERE LOWER(email) = ? LIMIT 1;', [
        verification.value,
      ]);
    } else {
      const last10 = normalizeLast10Digits(verification.value);
      user = await queryOne(
        conn,
        `SELECT uid FROM users
         WHERE phone = ?
            OR (LENGTH(?) >= 10 AND RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(phone, ''), '+', ''), ' ', ''), '-', ''), 10) = ?)
         LIMIT 1;`,
        [verification.value, last10, last10]
      );
    }

    if (!user) {
      return {
        success: false,
        httpStatus: 404,
        error: 'No account found for this verified identifier.',
      };
    }

    await executeStmt(
      conn,
      `UPDATE users
       SET password_hash = ?, failed_login_attempts = 0, locked_until = NULL
       WHERE uid = ?;`,
      [hashed, user.uid]
    );
    return {
      success: true,
      httpStatus: 200,
      message: 'Password updated successfully. You can now sign in with your new password.',
    };
  });
}

// ---------------------------------------------------------------------------
// 7. CURRENT USER SESSION HYDRATION (/api/auth/me) & LOGOUT
// ---------------------------------------------------------------------------
export async function getCurrentAuthenticatedUser(uid: string): Promise<Record<string, any> | null> {
  await Promise.all([ensureAuthSchema(), ensureAdminSchema()]);
  return withConnection(async (conn) => {
    const user = await queryOne(conn, 'SELECT * FROM users WHERE uid = ? LIMIT 1;', [uid]);
    if (!user) return null;
    const providerMeta = ['provider', 'service_provider'].includes(String(user.role).toLowerCase())
      ? await fetchProviderMeta(conn, String(user.uid), user)
      : null;
    return formatUserResponse(user, providerMeta);
  });
}

export async function logoutUser(payload: Record<string, any>): Promise<Record<string, any>> {
  const userId = String(payload.userId || payload.uid || '').trim();
  const providerId = String(payload.providerId || '').trim();
  await withConnection(async (conn) => {
    let resolvedUid = userId;
    if (!resolvedUid && providerId) {
      const prow = await queryOne(conn, 'SELECT user_id FROM providers WHERE id = ? LIMIT 1;', [
        providerId,
      ]);
      if (prow?.user_id) resolvedUid = String(prow.user_id);
    }
    if (resolvedUid) {
      const urow = await queryOne(conn, 'SELECT uid FROM users WHERE uid = ? LIMIT 1;', [
        resolvedUid,
      ]);
      if (urow) {
        await recordLoginAudit(
          conn,
          resolvedUid,
          'logged_out',
          payload.ipAddress,
          payload.userAgent
        );
      }
    }
  });
  return { success: true, message: 'Logged out successfully.' };
}

// ---------------------------------------------------------------------------
// 8. PATIENT PROFILE & ADDRESS OPERATIONS
// ---------------------------------------------------------------------------
function safeIsoUtc(val: unknown): string | null {
  if (val === null || val === undefined || val === '') return null;
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? null : val.toISOString();
  }
  const s = String(val).trim();
  if (!s) return null;
  const d = new Date(s.includes('T') ? s : s.replace(' ', 'T') + (s.endsWith('Z') ? '' : 'Z'));
  return Number.isNaN(d.getTime()) ? s : d.toISOString();
}

function computeAgeFromDob(dobStr: string | null): number | null {
  if (!dobStr) return null;
  const d = new Date(dobStr);
  if (Number.isNaN(d.getTime())) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - d.getUTCFullYear();
  const m = now.getUTCMonth() - d.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < d.getUTCDate())) {
    age -= 1;
  }
  return age >= 0 && age <= 130 ? age : null;
}

function resolveDobInput(dateOfBirth: unknown, ageVal: unknown): string | null {
  if (dateOfBirth !== undefined && dateOfBirth !== null && String(dateOfBirth).trim()) {
    const s = String(dateOfBirth).trim().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  }
  if (ageVal !== undefined && ageVal !== null && String(ageVal).trim() !== '') {
    const parsedAge = Number.parseInt(String(ageVal), 10);
    if (Number.isFinite(parsedAge) && parsedAge >= 0 && parsedAge <= 125) {
      const yr = new Date().getUTCFullYear() - parsedAge;
      return `${yr}-01-01`;
    }
  }
  return null;
}

function normalizeFamilyRelationship(raw: unknown): string {
  const s = String(raw || '')
    .trim()
    .toLowerCase();
  if (['father', 'mother', 'parent', 'spouse', 'child', 'sibling', 'other'].includes(s)) {
    return s;
  }
  return 'other';
}

async function fetchVisitMedicalHistory(
  conn: DbConnection,
  patientRecordId: string
): Promise<Record<string, any>[]> {
  const rows = await queryAll(
    conn,
    `SELECT b.id AS booking_id,
            b.service_name,
            b.scheduled_date,
            b.created_at,
            b.medical_notes,
            b.provider_name,
            b.status,
            vh.id AS vitals_id,
            vh.blood_pressure_sys,
            vh.blood_pressure_dia,
            vh.heart_rate,
            vh.temperature_c,
            vh.spo2,
            vh.glucose_mg_dl,
            vh.notes AS vitals_notes,
            vh.recorded_at
     FROM bookings b
     LEFT JOIN patient_vitals_history vh ON vh.booking_id = b.id
     WHERE b.patient_id = ?
       AND (
         (b.medical_notes IS NOT NULL AND TRIM(b.medical_notes) <> '')
         OR vh.id IS NOT NULL
       )
     ORDER BY COALESCE(vh.recorded_at, b.created_at) DESC
     LIMIT 30;`,
    [patientRecordId]
  );

  return rows.map((r) => {
    const bpSys =
      r.blood_pressure_sys !== null && r.blood_pressure_sys !== undefined
        ? Number(r.blood_pressure_sys)
        : null;
    const bpDia =
      r.blood_pressure_dia !== null && r.blood_pressure_dia !== undefined
        ? Number(r.blood_pressure_dia)
        : null;
    const tempC =
      r.temperature_c !== null && r.temperature_c !== undefined ? Number(r.temperature_c) : null;
    const tempF =
      tempC !== null ? Math.round(((tempC * 9.0) / 5.0 + 32.0) * 10) / 10 : null;
    const recIso = safeIsoUtc(r.recorded_at || r.created_at);
    const vitalsParts: string[] = [];
    if (bpSys !== null && bpDia !== null) {
      vitalsParts.push(`BP ${bpSys}/${bpDia} mmHg`);
    } else if (bpSys !== null) {
      vitalsParts.push(`BP ${bpSys} mmHg`);
    }
    if (r.heart_rate !== null && r.heart_rate !== undefined) {
      vitalsParts.push(`Pulse ${r.heart_rate} bpm`);
    }
    if (r.spo2 !== null && r.spo2 !== undefined) {
      vitalsParts.push(`SpO2 ${r.spo2}%`);
    }
    if (tempC !== null) {
      vitalsParts.push(`Temp ${tempC}°C`);
    }
    if (r.glucose_mg_dl !== null && r.glucose_mg_dl !== undefined) {
      vitalsParts.push(`Glucose ${r.glucose_mg_dl} mg/dL`);
    }
    const rawNote = String(r.vitals_notes || r.medical_notes || '').trim();
    const combinedNote = [vitalsParts.join(' • '), rawNote].filter(Boolean).join(' | ');

    return {
      id: r.vitals_id || `vmh-${r.booking_id}`,
      source: r.vitals_id ? 'vitals' : 'visit_note',
      bookingId: r.booking_id,
      serviceName: r.service_name || 'Clinical Visit',
      providerName: r.provider_name || 'Care Specialist',
      note: combinedNote || r.medical_notes || '',
      status: r.status || 'completed',
      visitDate: recIso ? recIso.slice(0, 10) : r.scheduled_date ? String(r.scheduled_date).slice(0, 10) : '',
      recordedAt: recIso,
      clinicianNotes: rawNote,
      bookingNotes: r.medical_notes || '',
      vitals: r.vitals_id
        ? {
            bloodPressure:
              bpSys !== null && bpDia !== null
                ? `${bpSys}/${bpDia} mmHg`
                : bpSys !== null
                ? `${bpSys} mmHg`
                : null,
            pulseRate:
              r.heart_rate !== null && r.heart_rate !== undefined ? `${r.heart_rate} bpm` : null,
            temperature: tempF !== null ? `${tempF} °F` : null,
            spO2: r.spo2 !== null && r.spo2 !== undefined ? `${r.spo2}%` : null,
            bloodSugar:
              r.glucose_mg_dl !== null && r.glucose_mg_dl !== undefined
                ? `${r.glucose_mg_dl} mg/dL`
                : null,
          }
        : null,
      readOnly: true,
    };
  });
}

export async function getPatientProfile(opts: {
  email?: string;
  phone?: string;
  uid?: string;
}): Promise<Record<string, any> | null> {
  let cleanUid = (opts.uid || '').trim();
  if (cleanUid === 'usr-patient-default' || cleanUid === 'usr-default') cleanUid = '';
  const cleanEmail = (opts.email || '').trim().toLowerCase();
  const cleanPhone = (opts.phone || '').trim();

  if (!cleanUid && !cleanEmail && !cleanPhone) return null;

  const baseSelect = `
    SELECT p.*, u.uid AS resolved_uid, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
    FROM patients p
    LEFT JOIN users u ON p.user_id = u.uid
  `;

  return withConnection(async (conn) => {
    let row: Record<string, any> | null = null;
    if (cleanUid) {
      row = await queryOne(
        conn,
        `${baseSelect}
         WHERE (p.user_id = ? OR u.uid = ? OR p.id = ?)
         ORDER BY p.is_primary_profile DESC, CASE WHEN p.relationship_to_user = 'self' THEN 0 ELSE 1 END ASC, p.created_at ASC
         LIMIT 1;`,
        [cleanUid, cleanUid, cleanUid]
      );
    }
    if (!row && cleanEmail) {
      row = await queryOne(
        conn,
        `${baseSelect}
         WHERE LOWER(u.email) = ?
         ORDER BY p.is_primary_profile DESC, CASE WHEN p.relationship_to_user = 'self' THEN 0 ELSE 1 END ASC, p.created_at ASC
         LIMIT 1;`,
        [cleanEmail]
      );
    }
    if (!row && cleanPhone) {
      const last10 = normalizeLast10Digits(cleanPhone);
      if (last10.length >= 10) {
        row = await queryOne(
          conn,
          `${baseSelect}
           WHERE u.phone = ? OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.phone, ''), '+', ''), ' ', ''), '-', ''), 10) = ?
           ORDER BY p.is_primary_profile DESC, CASE WHEN p.relationship_to_user = 'self' THEN 0 ELSE 1 END ASC, p.created_at ASC
           LIMIT 1;`,
          [cleanPhone, last10]
        );
      } else {
        row = await queryOne(
          conn,
          `${baseSelect}
           WHERE u.phone = ?
           ORDER BY p.is_primary_profile DESC, CASE WHEN p.relationship_to_user = 'self' THEN 0 ELSE 1 END ASC, p.created_at ASC
           LIMIT 1;`,
          [cleanPhone]
        );
      }
    }

    if (!row) {
      let uRow: Record<string, any> | null = null;
      if (cleanUid) {
        uRow = await queryOne(conn, 'SELECT * FROM users WHERE uid = ? LIMIT 1;', [cleanUid]);
      }
      if (!uRow && cleanEmail) {
        uRow = await queryOne(conn, 'SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1;', [
          cleanEmail,
        ]);
      }
      if (!uRow && cleanPhone) {
        const last10 = normalizeLast10Digits(cleanPhone);
        if (last10.length >= 10) {
          uRow = await queryOne(
            conn,
            "SELECT * FROM users WHERE phone = ? OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(phone, ''), '+', ''), ' ', ''), '-', ''), 10) = ? LIMIT 1;",
            [cleanPhone, last10]
          );
        } else {
          uRow = await queryOne(conn, 'SELECT * FROM users WHERE phone = ? LIMIT 1;', [
            cleanPhone,
          ]);
        }
      }
      if (!uRow) return null;

      const addrRow = await queryOne(
        conn,
        'SELECT full_address, landmark, latitude, longitude FROM user_addresses WHERE user_id = ? ORDER BY is_primary DESC, is_default DESC, created_at ASC LIMIT 1;',
        [uRow.uid]
      );
      return {
        id: uRow.uid,
        patientRecordId: null,
        name: uRow.name || '',
        email: uRow.email || '',
        phone: uRow.phone || '',
        avatar: '',
        address: addrRow?.full_address || '',
        landmark: addrRow?.landmark || '',
        latitude: addrRow?.latitude != null ? Number(addrRow.latitude) : null,
        longitude: addrRow?.longitude != null ? Number(addrRow.longitude) : null,
        gender: '',
        dateOfBirth: null,
        bloodGroup: '',
        allergies: '',
        medicalHistory: '',
        visitMedicalHistory: [],
        emergencyContact: {
          name: '',
          relationship: '',
          phone: '',
        },
        insuranceProvider: '',
        insurancePolicyNumber: '',
      };
    }

    const resolvedUid = String(row.user_id || row.resolved_uid || row.id);
    const addrRow = await queryOne(
      conn,
      'SELECT full_address, landmark, latitude, longitude FROM user_addresses WHERE user_id = ? ORDER BY is_primary DESC, is_default DESC, created_at ASC LIMIT 1;',
      [resolvedUid]
    );

    const dob = row.date_of_birth;
    const dobStr = dob instanceof Date ? dob.toISOString().slice(0, 10) : dob ? String(dob).slice(0, 10) : null;
    const allergiesRows = await queryAll(
      conn,
      'SELECT allergen FROM patient_allergies WHERE patient_id = ? ORDER BY id ASC;',
      [row.id]
    );
    const allergiesStr = allergiesRows
      .map((a) => a.allergen)
      .filter(Boolean)
      .join(', ');

    const visitMedicalHistory = await fetchVisitMedicalHistory(conn, String(row.id));

    return {
      id: resolvedUid,
      patientRecordId: row.id,
      name: row.patient_full_name || row.user_name || '',
      email: row.user_email || '',
      phone: row.user_phone || '',
      avatar: row.avatar || '',
      address: addrRow?.full_address || '',
      landmark: addrRow?.landmark || '',
      latitude: addrRow?.latitude != null ? Number(addrRow.latitude) : null,
      longitude: addrRow?.longitude != null ? Number(addrRow.longitude) : null,
      gender: row.gender || '',
      dateOfBirth: dobStr,
      bloodGroup: row.blood_group || '',
      allergies: allergiesStr,
      medicalHistory: row.medical_notes || '',
      visitMedicalHistory,
      emergencyContact: {
        name: row.emergency_contact_name || '',
        relationship: row.emergency_contact_relationship || '',
        phone: row.emergency_contact_phone || '',
      },
      insuranceProvider: row.insurance_provider || '',
      insurancePolicyNumber: row.insurance_policy_number || '',
    };
  });
}

export async function updatePatientProfile(
  payload: Record<string, any>
): Promise<Record<string, any>> {
  const email = String(payload.email || '').trim().toLowerCase();
  const hasPhone = Object.prototype.hasOwnProperty.call(payload, 'phone');
  const rawPhone = hasPhone ? String(payload.phone || '').trim() : '';
  let phone = rawPhone;
  if (rawPhone) {
    try {
      phone = normalizePhoneOptional(rawPhone) || rawPhone;
    } catch {
      phone = rawPhone;
    }
  }
  const uid = String(payload.uid || payload.id || '').trim();
  const hasName = Object.prototype.hasOwnProperty.call(payload, 'name');
  const rawName = hasName ? String(payload.name || '').trim() : '';

  const hasEcObj = Boolean(payload.emergencyContact && typeof payload.emergencyContact === 'object');
  const ecObj = hasEcObj ? payload.emergencyContact : {};
  const hasEcName =
    Object.prototype.hasOwnProperty.call(payload, 'emergencyContactName') ||
    (hasEcObj && Object.prototype.hasOwnProperty.call(ecObj, 'name'));
  const hasEcRel =
    Object.prototype.hasOwnProperty.call(payload, 'emergencyContactRelationship') ||
    (hasEcObj && Object.prototype.hasOwnProperty.call(ecObj, 'relationship'));
  const hasEcPhone =
    Object.prototype.hasOwnProperty.call(payload, 'emergencyContactPhone') ||
    (hasEcObj && Object.prototype.hasOwnProperty.call(ecObj, 'phone'));

  const ecName = hasEcName
    ? String(
        payload.emergencyContactName !== undefined ? payload.emergencyContactName : ecObj.name || ''
      ).trim()
    : undefined;
  const ecRel = hasEcRel
    ? String(
        payload.emergencyContactRelationship !== undefined
          ? payload.emergencyContactRelationship
          : ecObj.relationship || ''
      ).trim()
    : undefined;
  const ecPhone = hasEcPhone
    ? String(
        payload.emergencyContactPhone !== undefined
          ? payload.emergencyContactPhone
          : ecObj.phone || ''
      ).trim()
    : undefined;

  const hasAvatar = Object.prototype.hasOwnProperty.call(payload, 'avatar');
  const avatarVal = hasAvatar ? String(payload.avatar || '') : null;
  const hasGender = Object.prototype.hasOwnProperty.call(payload, 'gender');
  const hasDob = Object.prototype.hasOwnProperty.call(payload, 'dateOfBirth');
  const hasBloodGroup = Object.prototype.hasOwnProperty.call(payload, 'bloodGroup');
  const hasMedicalHistory = Object.prototype.hasOwnProperty.call(payload, 'medicalHistory');
  const hasInsProvider = Object.prototype.hasOwnProperty.call(payload, 'insuranceProvider');
  const hasInsPolicy = Object.prototype.hasOwnProperty.call(payload, 'insurancePolicyNumber');

  return withTransaction(async (conn) => {
    let userRow: Record<string, any> | null = null;
    if (uid) userRow = await queryOne(conn, 'SELECT * FROM users WHERE uid = ? LIMIT 1;', [uid]);
    if (!userRow && email)
      userRow = await queryOne(conn, 'SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1;', [
        email,
      ]);
    if (!userRow && phone)
      userRow = await queryOne(conn, 'SELECT * FROM users WHERE phone = ? LIMIT 1;', [phone]);

    const resolvedUid = String(userRow?.uid || uid || `usr-${base36Now()}`);
    const resolvedName = rawName || String(userRow?.name || '').trim() || 'Patient';

    if (userRow) {
      if (hasName || hasPhone) {
        await executeStmt(
          conn,
          "UPDATE users SET name = COALESCE(NULLIF(?, ''), name), phone = CASE WHEN ? = 1 THEN NULLIF(?, '') ELSE phone END WHERE uid = ?;",
          [rawName, hasPhone ? 1 : 0, phone, resolvedUid]
        );
      }
    } else {
      const resolvedEmail = email || null;
      await executeStmt(
        conn,
        "INSERT INTO users (uid, email, name, phone, role, created_at) VALUES (?, ?, ?, ?, 'patient', NOW());",
        [resolvedUid, resolvedEmail, resolvedName, phone || null]
      );
    }

    const patRow = await queryOne(
      conn,
      `SELECT * FROM patients
       WHERE user_id = ?
       ORDER BY is_primary_profile DESC, CASE WHEN relationship_to_user = 'self' THEN 0 ELSE 1 END ASC, created_at ASC
       LIMIT 1;`,
      [resolvedUid]
    );
    const patId = patRow ? String(patRow.id) : `pat-${resolvedUid}`;

    const nextFullName = hasName
      ? resolvedName
      : String(patRow?.patient_full_name || resolvedName).trim();
    const nextGender = hasGender ? payload.gender || null : patRow?.gender ?? null;
    const existingDob =
      patRow?.date_of_birth instanceof Date
        ? patRow.date_of_birth.toISOString().slice(0, 10)
        : patRow?.date_of_birth
        ? String(patRow.date_of_birth).slice(0, 10)
        : null;
    const nextDob = hasDob ? payload.dateOfBirth || null : existingDob;
    const nextBloodGroup = hasBloodGroup ? payload.bloodGroup || null : patRow?.blood_group ?? null;
    const nextEcName = hasEcName ? ecName || null : patRow?.emergency_contact_name ?? null;
    const nextEcRel = hasEcRel ? ecRel || null : patRow?.emergency_contact_relationship ?? null;
    const nextEcPhone = hasEcPhone ? ecPhone || null : patRow?.emergency_contact_phone ?? null;
    const nextMedNotes = hasMedicalHistory
      ? payload.medicalHistory || null
      : patRow?.medical_notes ?? null;
    const nextInsProv = hasInsProvider
      ? payload.insuranceProvider || null
      : patRow?.insurance_provider ?? null;
    const nextInsPol = hasInsPolicy
      ? payload.insurancePolicyNumber || null
      : patRow?.insurance_policy_number ?? null;

    if (patRow) {
      await executeStmt(
        conn,
        `UPDATE patients
         SET patient_full_name = ?,
             avatar = CASE WHEN ? = 1 THEN ? ELSE avatar END,
             gender = ?,
             date_of_birth = ?,
             blood_group = ?,
             relationship_to_user = 'self',
             is_primary_profile = 1,
             emergency_contact_name = ?,
             emergency_contact_relationship = ?,
             emergency_contact_phone = ?,
             medical_notes = ?,
             insurance_provider = ?,
             insurance_policy_number = ?
         WHERE id = ?;`,
        [
          nextFullName,
          hasAvatar ? 1 : 0,
          avatarVal,
          nextGender,
          nextDob,
          nextBloodGroup,
          nextEcName,
          nextEcRel,
          nextEcPhone,
          nextMedNotes,
          nextInsProv,
          nextInsPol,
          patId,
        ]
      );
    } else {
      await executeStmt(
        conn,
        `INSERT INTO patients
          (id, user_id, relationship_to_user, patient_full_name, avatar, gender, date_of_birth,
           blood_group, emergency_contact_name, emergency_contact_relationship, emergency_contact_phone,
           medical_notes, insurance_provider, insurance_policy_number, is_primary_profile, created_at)
         VALUES (?, ?, 'self', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NOW());`,
        [
          patId,
          resolvedUid,
          nextFullName,
          avatarVal,
          nextGender,
          nextDob,
          nextBloodGroup,
          nextEcName,
          nextEcRel,
          nextEcPhone,
          nextMedNotes,
          nextInsProv,
          nextInsPol,
        ]
      );
    }

    if (Object.prototype.hasOwnProperty.call(payload, 'allergies')) {
      const rawAllergies = String(payload.allergies || '').trim();
      await executeStmt(conn, 'DELETE FROM patient_allergies WHERE patient_id = ?;', [patId]);
      if (rawAllergies) {
        for (const item of rawAllergies.split(',')) {
          const cleaned = item.trim();
          if (cleaned) {
            await executeStmt(
              conn,
              'INSERT IGNORE INTO patient_allergies (patient_id, allergen) VALUES (?, ?);',
              [patId, cleaned.slice(0, 255)]
            );
          }
        }
      }
    }

    const addrLat = parseCoord(payload.latitude ?? payload.lat);
    const addrLng = parseCoord(payload.longitude ?? payload.lng);
    if (payload.address) {
      const defAddr = await queryOne(
        conn,
        'SELECT id FROM user_addresses WHERE user_id = ? ORDER BY is_primary DESC, is_default DESC, created_at ASC LIMIT 1;',
        [resolvedUid]
      );
      if (defAddr) {
        await executeStmt(
          conn,
          `UPDATE user_addresses
           SET full_address = ?,
               landmark = COALESCE(?, landmark),
               latitude = COALESCE(?, latitude),
               longitude = COALESCE(?, longitude)
           WHERE id = ?;`,
          [payload.address, payload.landmark ?? null, addrLat, addrLng, defAddr.id]
        );
      } else {
        await executeStmt(
          conn,
          `INSERT INTO user_addresses (id, user_id, label, full_address, landmark, latitude, longitude, is_default, is_primary, created_at)
           VALUES (?, ?, 'HOME', ?, ?, ?, ?, 1, 1, NOW());`,
          [
            `addr-${base36Now()}`,
            resolvedUid,
            payload.address,
            payload.landmark || '',
            addrLat,
            addrLng,
          ]
        );
      }
    }

    return {
      success: true,
      uid: resolvedUid,
      id: resolvedUid,
      patientRecordId: patId,
      avatar: hasAvatar ? avatarVal : null,
      message: 'Profile updated in Hostinger MySQL database',
    };
  });
}

function formatFamilyMemberRow(
  r: DbRow,
  allergiesList: string[] = []
): Record<string, any> {
  const dobRaw = r.date_of_birth;
  const dobStr =
    dobRaw instanceof Date
      ? dobRaw.toISOString().slice(0, 10)
      : dobRaw
      ? String(dobRaw).slice(0, 10)
      : null;
  const age = computeAgeFromDob(dobStr);
  return {
    id: r.id,
    userId: r.user_id,
    name: r.patient_full_name || '',
    relationship: r.relationship_to_user || 'other',
    gender: r.gender || '',
    dateOfBirth: dobStr,
    age,
    bloodGroup: r.blood_group || '',
    allergies: allergiesList.join(', '),
    medicalHistory: r.medical_notes || '',
    createdAt: safeIsoUtc(r.created_at),
  };
}

export async function getFamilyMembers(uid: string): Promise<Record<string, any>[]> {
  return withConnection(async (conn) => {
    const rows = await queryAll(
      conn,
      `SELECT * FROM patients
       WHERE user_id = ?
         AND is_primary_profile = 0
         AND relationship_to_user <> 'self'
       ORDER BY created_at ASC;`,
      [uid]
    );
    if (!rows.length) return [];
    const ids = rows.map((r) => String(r.id));
    const ph = ids.map(() => '?').join(', ');
    const allergyRows = await queryAll(
      conn,
      `SELECT patient_id, allergen FROM patient_allergies WHERE patient_id IN (${ph}) ORDER BY id ASC;`,
      ids
    );
    const allergiesByPat: Record<string, string[]> = {};
    for (const ar of allergyRows) {
      const pid = String(ar.patient_id || '');
      if (pid && ar.allergen) {
        if (!allergiesByPat[pid]) allergiesByPat[pid] = [];
        allergiesByPat[pid].push(String(ar.allergen));
      }
    }
    return rows.map((r) => formatFamilyMemberRow(r, allergiesByPat[String(r.id)] || []));
  });
}

export async function createFamilyMember(
  uid: string,
  payload: Record<string, any>
): Promise<Record<string, any>> {
  const name = String(payload.name || payload.patientFullName || '').trim();
  if (!name) {
    throw new Error('Family member name is required.');
  }
  const relationship = normalizeFamilyRelationship(payload.relationship);
  const gender = String(payload.gender || '').trim() || null;
  const dobVal = resolveDobInput(payload.dateOfBirth, payload.age);
  const bloodGroup = String(payload.bloodGroup || '').trim() || null;
  const medicalNotes = String(payload.medicalHistory || payload.medicalNotes || '').trim() || null;
  const rawAllergies = String(payload.allergies || '').trim();
  const memberId = `fam-${base36Now()}-${randomInt(100, 999)}`;

  await withTransaction(async (conn) => {
    const uExists = await queryOne(conn, 'SELECT uid FROM users WHERE uid = ? LIMIT 1;', [uid]);
    if (!uExists) {
      throw new Error('Account user not found.');
    }
    await executeStmt(
      conn,
      `INSERT INTO patients
         (id, user_id, relationship_to_user, patient_full_name, gender, date_of_birth,
          blood_group, medical_notes, is_primary_profile, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NOW());`,
      [memberId, uid, relationship, name, gender, dobVal, bloodGroup, medicalNotes]
    );
    if (rawAllergies) {
      for (const item of rawAllergies.split(',')) {
        const cleaned = item.trim();
        if (cleaned) {
          await executeStmt(
            conn,
            'INSERT IGNORE INTO patient_allergies (patient_id, allergen) VALUES (?, ?);',
            [memberId, cleaned.slice(0, 255)]
          );
        }
      }
    }
  });

  const members = await getFamilyMembers(uid);
  const created = members.find((m) => m.id === memberId);
  if (created) return created;
  return {
    id: memberId,
    userId: uid,
    name,
    relationship,
    gender: gender || '',
    dateOfBirth: dobVal,
    age: computeAgeFromDob(dobVal),
    bloodGroup: bloodGroup || '',
    allergies: rawAllergies,
    medicalHistory: medicalNotes || '',
    createdAt: new Date().toISOString(),
  };
}

export async function updateFamilyMember(
  uid: string,
  memberId: string,
  payload: Record<string, any>
): Promise<Record<string, any> | null> {
  return withTransaction(async (conn) => {
    const existing = await queryOne(
      conn,
      "SELECT * FROM patients WHERE id = ? AND user_id = ? AND is_primary_profile = 0 AND relationship_to_user <> 'self' LIMIT 1;",
      [memberId, uid]
    );
    if (!existing) return null;

    const name = Object.prototype.hasOwnProperty.call(payload, 'name')
      ? String(payload.name || '').trim()
      : String(existing.patient_full_name || '');
    if (!name) {
      throw new Error('Family member name is required.');
    }
    const relationship = Object.prototype.hasOwnProperty.call(payload, 'relationship')
      ? normalizeFamilyRelationship(payload.relationship)
      : String(existing.relationship_to_user || 'other');
    const gender = Object.prototype.hasOwnProperty.call(payload, 'gender')
      ? String(payload.gender || '').trim() || null
      : existing.gender ?? null;
    const existingDob =
      existing.date_of_birth instanceof Date
        ? existing.date_of_birth.toISOString().slice(0, 10)
        : existing.date_of_birth
        ? String(existing.date_of_birth).slice(0, 10)
        : null;
    const dobVal =
      Object.prototype.hasOwnProperty.call(payload, 'dateOfBirth') ||
      Object.prototype.hasOwnProperty.call(payload, 'age')
        ? resolveDobInput(payload.dateOfBirth, payload.age)
        : existingDob;
    const bloodGroup = Object.prototype.hasOwnProperty.call(payload, 'bloodGroup')
      ? String(payload.bloodGroup || '').trim() || null
      : existing.blood_group ?? null;
    const medicalNotes =
      Object.prototype.hasOwnProperty.call(payload, 'medicalHistory') ||
      Object.prototype.hasOwnProperty.call(payload, 'medicalNotes')
        ? String(payload.medicalHistory ?? payload.medicalNotes ?? '').trim() || null
        : existing.medical_notes ?? null;

    await executeStmt(
      conn,
      `UPDATE patients
       SET patient_full_name = ?,
           relationship_to_user = ?,
           gender = ?,
           date_of_birth = ?,
           blood_group = ?,
           medical_notes = ?
       WHERE id = ? AND user_id = ?;`,
      [name, relationship, gender, dobVal, bloodGroup, medicalNotes, memberId, uid]
    );

    if (Object.prototype.hasOwnProperty.call(payload, 'allergies')) {
      const rawAllergies = String(payload.allergies || '').trim();
      await executeStmt(conn, 'DELETE FROM patient_allergies WHERE patient_id = ?;', [memberId]);
      if (rawAllergies) {
        for (const item of rawAllergies.split(',')) {
          const cleaned = item.trim();
          if (cleaned) {
            await executeStmt(
              conn,
              'INSERT IGNORE INTO patient_allergies (patient_id, allergen) VALUES (?, ?);',
              [memberId, cleaned.slice(0, 255)]
            );
          }
        }
      }
    }

    const updated = await queryOne(conn, 'SELECT * FROM patients WHERE id = ? LIMIT 1;', [memberId]);
    const allergyRows = await queryAll(
      conn,
      'SELECT allergen FROM patient_allergies WHERE patient_id = ? ORDER BY id ASC;',
      [memberId]
    );
    return updated
      ? formatFamilyMemberRow(
          updated,
          allergyRows.map((a) => String(a.allergen)).filter(Boolean)
        )
      : null;
  });
}

export async function deleteFamilyMember(uid: string, memberId: string): Promise<boolean> {
  const affected = await withConnection((conn) =>
    executeStmt(
      conn,
      "DELETE FROM patients WHERE id = ? AND user_id = ? AND is_primary_profile = 0 AND relationship_to_user <> 'self';",
      [memberId, uid]
    )
  );
  return affected > 0;
}

export async function getUserAddresses(uid: string): Promise<Record<string, any>[]> {
  const rows = await withConnection((conn) =>
    queryAll(
      conn,
      'SELECT * FROM user_addresses WHERE user_id = ? ORDER BY is_primary DESC, is_default DESC, created_at ASC;',
      [uid]
    )
  );
  return rows.map((r) => {
    const primary = Boolean(r.is_primary) || Boolean(r.is_default);
    return {
      id: r.id,
      label: r.label || 'HOME',
      address: r.full_address || '',
      fullAddress: r.full_address || '',
      landmark: r.landmark || '',
      latitude: r.latitude != null ? Number(r.latitude) : null,
      longitude: r.longitude != null ? Number(r.longitude) : null,
      isDefault: primary,
      isPrimary: primary,
    };
  });
}

export async function addUserAddress(
  uid: string,
  data: Record<string, any>
): Promise<Record<string, any>> {
  const newId = `addr-${base36Now()}`;
  const addrText = String(data.address || data.fullAddress || '').trim();
  const label = String(data.label || 'HOME').trim() || 'HOME';
  const landmark = String(data.landmark || '').trim();
  const requestedPrimary = Boolean(
    data.isPrimary ?? data.is_primary ?? data.isDefault ?? data.is_default
  );
  const lat = parseCoord(data.latitude ?? data.lat);
  const lng = parseCoord(data.longitude ?? data.lng);
  let finalPrimary = requestedPrimary;

  await withTransaction(async (conn) => {
    const uExists = await queryOne(conn, 'SELECT uid FROM users WHERE uid = ? LIMIT 1;', [uid]);
    if (!uExists) {
      await executeStmt(
        conn,
        "INSERT INTO users (uid, email, name, phone, role, created_at) VALUES (?, NULL, 'Patient User', '', 'patient', NOW());",
        [uid]
      );
    }
    const existingCountRow = await queryOne(
      conn,
      'SELECT COUNT(*) AS cnt FROM user_addresses WHERE user_id = ?;',
      [uid]
    );
    const hasExisting = Number(existingCountRow?.cnt || 0) > 0;
    if (!hasExisting) {
      finalPrimary = true;
    }
    if (finalPrimary) {
      await executeStmt(
        conn,
        'UPDATE user_addresses SET is_default = 0, is_primary = 0 WHERE user_id = ?;',
        [uid]
      );
    }
    await executeStmt(
      conn,
      `INSERT INTO user_addresses (id, user_id, label, full_address, landmark, latitude, longitude, is_default, is_primary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW());`,
      [newId, uid, label, addrText, landmark, lat, lng, finalPrimary ? 1 : 0, finalPrimary ? 1 : 0]
    );
  });

  return {
    id: newId,
    label,
    address: addrText,
    fullAddress: addrText,
    landmark,
    latitude: lat,
    longitude: lng,
    isDefault: finalPrimary,
    isPrimary: finalPrimary,
  };
}

export async function setDefaultUserAddress(
  uid: string,
  addressId: string
): Promise<boolean> {
  return withTransaction(async (conn) => {
    const target = await queryOne(
      conn,
      'SELECT id FROM user_addresses WHERE user_id = ? AND id = ? LIMIT 1;',
      [uid, addressId]
    );
    if (!target) return false;
    await executeStmt(
      conn,
      'UPDATE user_addresses SET is_default = 0, is_primary = 0 WHERE user_id = ?;',
      [uid]
    );
    await executeStmt(
      conn,
      'UPDATE user_addresses SET is_default = 1, is_primary = 1 WHERE user_id = ? AND id = ?;',
      [uid, addressId]
    );
    return true;
  });
}

export const setPrimaryUserAddress = setDefaultUserAddress;

export async function deleteUserAddress(uid: string, addressId: string): Promise<boolean> {
  return withTransaction(async (conn) => {
    const existing = await queryOne(
      conn,
      'SELECT id, is_primary, is_default FROM user_addresses WHERE user_id = ? AND id = ? LIMIT 1;',
      [uid, addressId]
    );
    if (!existing) return false;
    await executeStmt(conn, 'DELETE FROM user_addresses WHERE user_id = ? AND id = ?;', [
      uid,
      addressId,
    ]);
    if (Boolean(existing.is_primary) || Boolean(existing.is_default)) {
      const nextAddr = await queryOne(
        conn,
        'SELECT id FROM user_addresses WHERE user_id = ? ORDER BY created_at ASC LIMIT 1;',
        [uid]
      );
      if (nextAddr?.id) {
        await executeStmt(
          conn,
          'UPDATE user_addresses SET is_default = 1, is_primary = 1 WHERE id = ?;',
          [nextAddr.id]
        );
      }
    }
    return true;
  });
}
