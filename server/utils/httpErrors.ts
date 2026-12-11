import type { Response } from 'express';
import { NO_STORE_HEADERS } from '../config.ts';

function setNoStore(res: Response): void {
  for (const [k, v] of Object.entries(NO_STORE_HEADERS)) {
    res.setHeader(k, v);
  }
}

export function classifyDbError(err: unknown): {
  error: string;
  detail: string;
  code?: string;
  errno?: number;
} {
  const anyErr = (err && typeof err === 'object' ? err : {}) as {
    code?: unknown;
    errno?: unknown;
    message?: unknown;
  };
  const code = typeof anyErr.code === 'string' ? anyErr.code : undefined;
  const errno = typeof anyErr.errno === 'number' ? anyErr.errno : undefined;
  const detail = err instanceof Error ? err.message : String(err || 'Unknown database error');

  if (code === 'ER_NO_SUCH_TABLE' || code === 'ER_BAD_FIELD_ERROR' || errno === 1146 || errno === 1054) {
    return {
      error: 'Database Schema Error: Required table or column is missing (import backend/schema.sql)',
      detail,
      code,
      errno,
    };
  }

  if (
    code === 'ER_ACCESS_DENIED_ERROR' ||
    code === 'ER_DBACCESS_DENIED_ERROR' ||
    code === 'ER_BAD_DB_ERROR' ||
    errno === 1044 ||
    errno === 1045 ||
    errno === 1049
  ) {
    return {
      error: 'Database Configuration Error: Check MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD, and MYSQL_DATABASE',
      detail,
      code,
      errno,
    };
  }

  if (
    code === 'ER_TOO_MANY_USER_CONNECTIONS' ||
    code === 'ER_USER_LIMIT_REACHED' ||
    errno === 1203 ||
    errno === 1226
  ) {
    return {
      error: 'Database Connection Limit Reached (max_user_connections exceeded)',
      detail,
      code,
      errno,
    };
  }

  return {
    error: 'Database Connection Error / Service Unavailable',
    detail,
    code,
    errno,
  };
}

export function sendDbUnavailable(res: Response, err: unknown, contextLabel?: string) {
  setNoStore(res);
  const classified = classifyDbError(err);
  const label = contextLabel ? ` [${contextLabel}]` : '';
  console.error(
    `[Map2Medic DB/API Error]${label} ${classified.code || classified.errno || 'ERR'}: ${classified.detail}`
  );
  return res.status(503).json({
    success: false,
    error: classified.error,
    detail: classified.detail,
    ...(classified.code ? { code: classified.code } : {}),
  });
}
