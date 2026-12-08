import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

function resolveCurrentDir(): string {
  if (typeof __dirname !== 'undefined') {
    return __dirname;
  }
  try {
    if (import.meta.url) {
      return path.dirname(fileURLToPath(import.meta.url));
    }
  } catch {
    // ignore
  }
  return process.cwd();
}

function findProjectRoot(startDir: string): string {
  let dir = startDir;
  while (dir !== path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      return dir;
    }
    dir = path.dirname(dir);
  }
  return process.cwd();
}

export const PROJECT_ROOT = findProjectRoot(resolveCurrentDir());
export const BACKEND_DIR = path.join(PROJECT_ROOT, 'backend');

// Load backend/.env then project root .env (existing OS env vars take precedence)
dotenv.config({ path: path.join(BACKEND_DIR, '.env'), override: false, quiet: true });
dotenv.config({ path: path.join(PROJECT_ROOT, '.env'), override: false, quiet: true });

export interface MySQLConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

export function resolveMySQLConfig(): MySQLConfig {
  let host = (process.env.MYSQL_HOST || 'localhost').trim();
  let port = Number.parseInt(process.env.MYSQL_PORT || '3306', 10) || 3306;
  let user = (process.env.MYSQL_USER || '').trim();
  let password = process.env.MYSQL_PASSWORD ?? '';
  let database = (process.env.MYSQL_DATABASE || 'u822437904_map2medic').trim();

  const databaseUrl = (process.env.DATABASE_URL || '').trim();
  if (databaseUrl && databaseUrl.startsWith('mysql')) {
    try {
      const normalized = databaseUrl.replace(/^mysql\+pymysql:\/\//i, 'mysql://');
      const parsed = new URL(normalized);
      if (parsed.hostname) host = parsed.hostname;
      if (parsed.port) port = Number.parseInt(parsed.port, 10) || port;
      if (parsed.username) user = decodeURIComponent(parsed.username);
      if (parsed.password !== undefined) password = decodeURIComponent(parsed.password);
      if (parsed.pathname && parsed.pathname.length > 1) {
        database = parsed.pathname.replace(/^\/+/, '');
      }
    } catch {
      // Fall back to discrete MYSQL_* variables if DATABASE_URL cannot be parsed
    }
  }

  return { host, port, user, password, database };
}

export const MYSQL_CONFIG = resolveMySQLConfig();

const allowedOriginsRaw =
  process.env.ALLOWED_ORIGINS ||
  'http://localhost:3000,http://127.0.0.1:3000,http://localhost:5173';

export const ALLOWED_ORIGINS: string[] = allowedOriginsRaw
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const appUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
if (appUrl && appUrl !== 'MY_APP_URL' && !ALLOWED_ORIGINS.includes(appUrl)) {
  ALLOWED_ORIGINS.push(appUrl);
}

export const ACCEPTANCE_WINDOW_SECONDS = 20;

export const ACTIVE_PROVIDER_BOOKING_STATUSES = [
  'requested',
  'accepted',
  'enroute',
  'on_the_way',
  'en_route',
  'arriving',
  'arrived',
  'assigned',
  'in_progress',
  'service_started',
  'awaiting_completion_confirmation',
  'awaiting_provider_approval',
  'confirmed',
  'scheduled',
  'pending',
];

export const PRE_ACCEPTANCE_REDACTION_STATUSES = new Set([
  'requested',
  'searching',
  'assigning',
  'awaiting_provider_approval',
  'reassigning',
  'provider_cancelled',
  'pending',
  'no_provider_available',
]);

export const TERMINAL_BOOKING_STATUSES = new Set(['completed', 'cancelled']);

export const NO_STORE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};
