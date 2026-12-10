import './server/config.ts';

import { execSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';

import {
  ALLOWED_ORIGINS,
  BACKEND_DIR,
  NO_STORE_HEADERS,
  PROJECT_ROOT,
} from './server/config.ts';
import { closePool, isMysqlDisconnectError, warmUpPool } from './server/db.ts';
import { realtimeManager } from './server/realtime.ts';
import adminRouter from './server/routes/admin.ts';
import authRouter from './server/routes/auth.ts';
import bookingsRouter from './server/routes/bookings.ts';
import catalogRouter from './server/routes/catalog.ts';
import dispatchRouter from './server/routes/dispatch.ts';
import teleconsultRouter from './server/routes/teleconsult.ts';
import workspaceRouter from './server/routes/workspace.ts';
import { HttpError } from './server/services/adminAuth.ts';
import { ensureAdminSchema } from './server/services/adminSchema.ts';
import { ensureAuthSchema } from './server/services/authSchema.ts';
import { BookingDispatchError } from './server/services/bookingService.ts';
import { NotFoundError } from './server/services/catalogService.ts';
import * as dispatchService from './server/services/dispatchService.ts';

const PORT = Number.parseInt(String(process.env.PORT || '3000'), 10) || 3000;
const IS_PROD =
  process.argv.includes('--prod') ||
  process.env.MAP2MEDIC_PROD === '1' ||
  String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production';

const app = express();
app.set('trust proxy', 1);

const allowedOriginsSet = new Set(ALLOWED_ORIGINS.map((o) => o.toLowerCase()));

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) {
        callback(null, true);
        return;
      }
      const norm = origin.replace(/\/+$/, '').toLowerCase();
      if (
        allowedOriginsSet.has(norm) ||
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(norm) ||
        /^https:\/\/([a-z0-9-]+\.)?map2medic\.com$/i.test(norm) ||
        /^https:\/\/[a-z0-9-]+\.run\.app$/i.test(norm)
      ) {
        callback(null, true);
        return;
      }
      callback(null, true);
    },
    credentials: true,
  })
);

app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

const uploadsRoot = path.join(BACKEND_DIR, 'uploads');
fs.mkdirSync(path.join(uploadsRoot, 'prescriptions'), { recursive: true });
app.use('/uploads', express.static(uploadsRoot));

app.get('/downloads/Map2Medic_Kanban_Tasks.xlsx', (_req: Request, res: Response) => {
  const candidates = [
    path.join(PROJECT_ROOT, 'frontend', 'public', 'downloads', 'Map2Medic_Kanban_Tasks.xlsx'),
    path.join(PROJECT_ROOT, 'Map2Medic_Kanban_Tasks.xlsx'),
    path.join(PROJECT_ROOT, 'dist', 'downloads', 'Map2Medic_Kanban_Tasks.xlsx'),
  ];
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) {
    res.status(404).json({ success: false, error: 'Workbook file not found' });
    return;
  }
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader('Cache-Control', 'no-cache');
  res.download(filePath, 'Map2Medic_Kanban_Tasks.xlsx');
});

app.get('/downloads/Map2Medic_Kanban_Tasks_Latest.csv', (_req: Request, res: Response) => {
  const candidates = [
    path.join(PROJECT_ROOT, 'frontend', 'public', 'downloads', 'Map2Medic_Kanban_Tasks_Latest.csv'),
    path.join(PROJECT_ROOT, 'dist', 'downloads', 'Map2Medic_Kanban_Tasks_Latest.csv'),
  ];
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) {
    res.status(404).json({ success: false, error: 'CSV file not found' });
    return;
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.download(filePath, 'Map2Medic_Kanban_Tasks_Latest.csv');
});

// Mount API routes
app.use('/api/admin', adminRouter);
app.use(workspaceRouter);
app.use(authRouter);
app.use(dispatchRouter);
app.use(catalogRouter);
app.use(bookingsRouter);
app.use(teleconsultRouter);

// Unmatched /api/* routes return JSON 404 rather than HTML SPA fallback
app.use('/api', (_req, res) => {
  res.setHeader('Cache-Control', NO_STORE_HEADERS['Cache-Control']);
  res.status(404).json({ success: false, error: 'API endpoint not found' });
});

// Central error middleware
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  res.setHeader('Cache-Control', NO_STORE_HEADERS['Cache-Control']);

  if (err instanceof HttpError) {
    res.status(err.statusCode).json({
      success: false,
      detail: err.message,
      error: err.message,
    });
    return;
  }
  if (err instanceof BookingDispatchError) {
    res.status(err.statusCode).json({
      success: false,
      error: err.message,
      ...(err.detail || {}),
    });
    return;
  }
  if (err instanceof NotFoundError) {
    res.status(404).json({ success: false, error: err.message });
    return;
  }
  if (err instanceof multer.MulterError) {
    const msg =
      err.code === 'LIMIT_FILE_SIZE' ? 'File size exceeds 10 MB limit.' : err.message;
    res.status(400).json({ success: false, error: msg });
    return;
  }
  if (isMysqlDisconnectError(err)) {
    res.status(503).json({
      success: false,
      error: 'Database Connection Error / Service Unavailable',
      detail: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  console.error('Unhandled server error:', err);
  res.status(500).json({
    success: false,
    error: err instanceof Error ? err.message : 'Internal server error',
  });
});

const httpServer = http.createServer(app);

httpServer.on('upgrade', (request, socket, head) => {
  try {
    const rawUrl = request.url || '/';
    const pathname = rawUrl.split('?')[0];
    if (
      pathname === '/api/ws/events' ||
      pathname === '/ws/events' ||
      pathname === '/ws/bookings'
    ) {
      realtimeManager.handleUpgrade(request, socket, head);
      return;
    }
    if (IS_PROD) {
      socket.destroy();
    }
  } catch {
    socket.destroy();
  }
});

function resolveServerDir(): string {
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
  return PROJECT_ROOT;
}

function resolveDistDir(): string {
  const serverDir = resolveServerDir();
  const candidates = [
    path.join(PROJECT_ROOT, 'frontend', 'dist'),
    path.join(PROJECT_ROOT, 'dist'),
    path.join(PROJECT_ROOT, 'build'),
    path.join(process.cwd(), 'frontend', 'dist'),
    path.join(process.cwd(), 'dist'),
    path.join(serverDir, '..', 'frontend', 'dist'),
    path.join(serverDir, '..', 'dist'),
    path.join(serverDir, 'frontend', 'dist'),
    path.join(serverDir, 'dist'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'index.html'))) {
      return c;
    }
  }

  // If no compiled dist exists, attempt automatic on-the-fly build
  const primaryDist = candidates[0];
  try {
    console.warn('[Server] Frontend build not found. Attempting automatic build via npm run build...');
    execSync('npm run build', {
      cwd: PROJECT_ROOT,
      stdio: 'inherit',
      timeout: 180000,
      env: { ...process.env, NODE_ENV: 'production' },
    });
    for (const c of candidates) {
      if (fs.existsSync(path.join(c, 'index.html'))) {
        console.log(`[Server] Automatic build succeeded: serving from ${c}`);
        return c;
      }
    }
  } catch (err) {
    console.error('[Server] Automatic build attempt failed:', err);
  }

  return primaryDist;
}

function isAdminPath(reqPath: string): boolean {
  return (
    reqPath === '/admin' ||
    reqPath === '/admin/' ||
    reqPath.startsWith('/admin/') ||
    reqPath === '/admin.html'
  );
}

function setupProductionStaticServing(): void {
  const distDir = resolveDistDir();
  app.use(
    express.static(distDir, {
      index: false,
      setHeaders(res, filePath) {
        const lower = filePath.toLowerCase();
        if (
          lower.endsWith('sw.js') ||
          lower.endsWith('index.html') ||
          lower.endsWith('admin.html') ||
          lower.endsWith('manifest.webmanifest')
        ) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else if (
          filePath.includes(`${path.sep}assets${path.sep}generated${path.sep}`) ||
          filePath.includes(`${path.sep}assets${path.sep}services${path.sep}`) ||
          filePath.includes(`${path.sep}assets${path.sep}ui${path.sep}`)
        ) {
          res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    })
  );

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    const reqPath = req.path || '/';
    if (reqPath.startsWith('/api') || reqPath.startsWith('/uploads')) {
      next();
      return;
    }
    const ext = path.extname(reqPath);
    if (ext && ext !== '.html') {
      res.status(404).end('Not found');
      return;
    }

    const htmlName = isAdminPath(reqPath) ? 'admin.html' : 'index.html';
    let targetFile = path.join(distDir, htmlName);
    if (!fs.existsSync(targetFile)) {
      const freshDist = resolveDistDir();
      targetFile = path.join(freshDist, htmlName);
    }
    if (!fs.existsSync(targetFile)) {
      res
        .status(503)
        .set({
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'Content-Type': 'text/html; charset=utf-8',
        })
        .send(`
          <!DOCTYPE html>
          <html lang="en">
            <head>
              <meta charset="utf-8">
              <title>Map2Medic - Build Required</title>
              <meta name="viewport" content="width=device-width, initial-scale=1">
              <style>
                body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 20px; box-sizing: border-box; }
                .card { background: #1e293b; border: 1px solid #334155; border-radius: 16px; max-width: 580px; width: 100%; padding: 32px; box-shadow: 0 25px 50px -12px rgba(0,0,0,0.5); }
                h1 { color: #14b8a6; font-size: 22px; margin-top: 0; }
                p { color: #94a3b8; font-size: 14px; line-height: 1.6; }
                .code-box { background: #090d16; border: 1px solid #334155; border-radius: 8px; padding: 12px 16px; font-family: monospace; font-size: 13px; color: #38bdf8; margin: 16px 0; word-break: break-all; }
                ol { color: #cbd5e1; font-size: 13px; line-height: 1.8; padding-left: 20px; }
                .btn { display: inline-block; background: #0d9488; color: #fff; text-decoration: none; padding: 10px 20px; border-radius: 8px; font-size: 14px; font-weight: 600; margin-top: 16px; cursor: pointer; }
                .btn:hover { background: #0f766e; }
              </style>
            </head>
            <body>
              <div class="card">
                <h1>Frontend Build Required</h1>
                <p>The Map2Medic Node.js backend and MySQL database are running, but the frontend static assets have not been compiled into <code>frontend/dist</code> yet.</p>
                <div class="code-box">npm run build</div>
                <p><strong>To resolve on Hostinger:</strong></p>
                <ol>
                  <li>Open <strong>Hostinger hPanel &rarr; Advanced &rarr; SSH / Terminal</strong>.</li>
                  <li>Run: <code>npm run build</code></li>
                  <li>Click <strong>Restart</strong> on your Node.js application in Hostinger.</li>
                </ol>
                <a class="btn" href="javascript:location.reload()">Reload Page</a>
              </div>
            </body>
          </html>
        `);
      return;
    }
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(targetFile);
  });
}

async function setupViteDevServing(): Promise<void> {
  try {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      configFile: path.join(PROJECT_ROOT, 'frontend', 'vite.config.ts'),
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: hmrDisabled ? false : true,
        ws: hmrDisabled ? false : { server: httpServer },
        watch: hmrDisabled ? null : {},
      },
      appType: 'custom',
    });

    if (hmrDisabled) {
      app.get('/@vite/client', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style && style.parentNode) {
    style.parentNode.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    accept() {}, prune() {}, dispose() {}, decline() {}, invalidate() {},
    on() {}, off() {}, send() {}, data: {}
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends HTMLElement {}
`);
      });
    }

    app.use(vite.middlewares);

    app.use(async (req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      const reqPath = req.path || '/';
      if (reqPath.startsWith('/api') || reqPath.startsWith('/uploads')) {
        next();
        return;
      }
      const ext = path.extname(reqPath);
      if (ext && ext !== '.html') {
        next();
        return;
      }

      try {
        const htmlFile = isAdminPath(reqPath) ? 'admin.html' : 'index.html';
        const templatePath = path.join(PROJECT_ROOT, 'frontend', htmlFile);
        const rawHtml = await fs.promises.readFile(templatePath, 'utf-8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        res
          .status(200)
          .set({
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
          })
          .end(transformed);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        next(err);
      }
    });
  } catch (err) {
    console.warn('Vite dev middleware unavailable, falling back to static bundle:', err);
    setupProductionStaticServing();
  }
}

let dispatchTimer: NodeJS.Timeout | null = null;

async function startServer(): Promise<void> {
  if (IS_PROD) {
    setupProductionStaticServing();
  } else {
    await setupViteDevServing();
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Map2Medic full-stack server running on http://0.0.0.0:${PORT} (${IS_PROD ? 'production' : 'development'})`
    );
  });

  // Non-blocking startup tasks so Hostinger health checks answer immediately
  warmUpPool(2)
    .then(async (warmed) => {
      console.log(`Hostinger MySQL pool ready (${warmed} warm connections).`);
      await Promise.all([ensureAdminSchema(), ensureAuthSchema()]);
    })
    .catch((err) => {
      console.warn('Database warmup / auth & admin schema notice:', err);
    });

  realtimeManager.startHeartbeat();
  dispatchTimer = setInterval(() => {
    void dispatchService.processExpiredDispatches(2800);
  }, 3000);
}

async function shutdown(signal: string): Promise<void> {
  console.log(`Shutting down Map2Medic server (${signal})...`);
  if (dispatchTimer) clearInterval(dispatchTimer);
  realtimeManager.stopHeartbeat();
  httpServer.close(async () => {
    await closePool();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

void startServer();
