import type { IncomingMessage } from 'http';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import { queryOne, withConnection } from './db.ts';

const ALLOWED_WS_ROLES = new Set(['patient', 'provider', 'admin']);
const WS_PATHS = new Set(['/api/ws/events', '/ws/events', '/ws/bookings']);

interface ClientSubscription {
  ws: WebSocket;
  role: string;
  userId: string | null;
  resolvedPatientIds: Set<string>;
  providerId: string | null;
  bookingIds: Set<string>;
  lastPongAt: number;
}

interface WsAuthResult {
  ok: boolean;
  code?: number;
  reason?: string;
  role?: string;
  userId?: string | null;
  resolvedPatientIds?: Set<string>;
  providerId?: string | null;
}

async function lookupWsIdentity(
  role: string,
  userId: string | null,
  providerId: string | null,
  bookingIds: Set<string>
): Promise<WsAuthResult> {
  const normRole = (role || '').trim().toLowerCase();
  if (!ALLOWED_WS_ROLES.has(normRole)) {
    return { ok: false, code: 1008, reason: 'Unsupported role' };
  }

  const cleanUid = (userId || '').trim() || null;
  const cleanPid = (providerId || '').trim() || null;

  if (normRole === 'provider' && !cleanPid) {
    return { ok: false, code: 1008, reason: 'providerId is required for provider stream' };
  }
  if (normRole === 'patient' && !cleanUid && bookingIds.size === 0) {
    return { ok: false, code: 1008, reason: 'userId or bookingIds is required for patient stream' };
  }

  const resolvedPatientIds = new Set<string>();
  if (cleanUid) resolvedPatientIds.add(cleanUid);

  try {
    const dbCheck = await withConnection<WsAuthResult | null>(async (conn) => {
      if (cleanPid) {
        const provRow = await queryOne(
          conn,
          'SELECT id, user_id FROM providers WHERE id = ? LIMIT 1;',
          [cleanPid]
        );
        if (!provRow) {
          return { ok: false, code: 1008, reason: 'Unknown providerId' };
        }
      }

      if (
        cleanUid &&
        !['usr-patient-default', 'usr-default', 'usr-admin-default'].includes(cleanUid)
      ) {
        const uRow = await queryOne(conn, 'SELECT uid, role FROM users WHERE uid = ? LIMIT 1;', [
          cleanUid,
        ]);
        const pRow = await queryOne(
          conn,
          'SELECT id, user_id FROM patients WHERE id = ? OR user_id = ? LIMIT 1;',
          [cleanUid, cleanUid]
        );
        if (!uRow && !pRow && normRole === 'patient' && bookingIds.size === 0) {
          return { ok: false, code: 1008, reason: 'Unknown userId' };
        }
        if (uRow?.uid) resolvedPatientIds.add(String(uRow.uid));
        if (pRow?.id) resolvedPatientIds.add(String(pRow.id));
        if (pRow?.user_id) resolvedPatientIds.add(String(pRow.user_id));
      }
      return null;
    });
    if (dbCheck) return dbCheck;
  } catch {
    // Allow transient DB startup/reconnect window without blocking WS client bootstrap
  }

  if (cleanUid?.startsWith('usr-')) {
    resolvedPatientIds.add(`pat-${cleanUid}`);
  } else if (cleanUid?.startsWith('pat-')) {
    resolvedPatientIds.add(cleanUid.slice(4));
  }

  return {
    ok: true,
    role: normRole,
    userId: cleanUid,
    resolvedPatientIds,
    providerId: cleanPid,
  };
}

function enrichPatientIdsFromBookingPayload(event: Record<string, any>): Set<string> {
  const ids = new Set<string>();
  const addId = (val: unknown) => {
    if (!val) return;
    const s = String(val).trim();
    if (!s) return;
    ids.add(s);
    if (s.startsWith('pat-')) ids.add(s.slice(4));
    else if (s.startsWith('usr-')) ids.add(`pat-${s}`);
  };
  addId(event.patientId);
  addId(event.patientUserId);
  if (event.booking && typeof event.booking === 'object') {
    addId(event.booking.patientId);
  }
  return ids;
}

class ConnectionManager {
  private readonly connections = new Map<WebSocket, ClientSubscription>();
  private readonly wss = new WebSocketServer({ noServer: true });
  private heartbeatTimer: NodeJS.Timeout | null = null;

  startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      this.sweepAndPingOnce(55_000);
    }, 20_000);
    this.heartbeatTimer.unref?.();
  }

  stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const ws of this.connections.keys()) {
      try {
        ws.close(1001, 'Server shutting down');
      } catch {
        // ignore
      }
    }
    this.connections.clear();
  }

  shouldHandlePath(urlString: string | undefined): boolean {
    if (!urlString) return false;
    const pathname = urlString.split('?')[0];
    return WS_PATHS.has(pathname);
  }

  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const parsed = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    const role = parsed.searchParams.get('role') || 'patient';
    const userId = parsed.searchParams.get('userId');
    const providerId = parsed.searchParams.get('providerId');
    const bookingIdsRaw = parsed.searchParams.get('bookingIds') || '';
    const bookingIds = new Set(
      bookingIdsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    );

    this.wss.handleUpgrade(request, socket, head, async (ws) => {
      const authCheck = await lookupWsIdentity(role, userId, providerId, bookingIds);
      if (!authCheck.ok) {
        try {
          ws.close(authCheck.code || 1008, authCheck.reason || 'Unauthorized');
        } catch {
          // ignore
        }
        return;
      }

      const sub: ClientSubscription = {
        ws,
        role: authCheck.role || 'patient',
        userId: authCheck.userId ?? null,
        resolvedPatientIds: authCheck.resolvedPatientIds || new Set(),
        providerId: authCheck.providerId ?? null,
        bookingIds,
        lastPongAt: Date.now(),
      };
      this.connections.set(ws, sub);

      ws.on('pong', () => {
        const cur = this.connections.get(ws);
        if (cur) cur.lastPongAt = Date.now();
      });

      ws.on('message', (raw) => {
        const cur = this.connections.get(ws);
        if (cur) cur.lastPongAt = Date.now();
        const text = raw.toString();
        if (text === 'ping') {
          try {
            ws.send('pong');
          } catch {
            // ignore
          }
          return;
        }
        if (text === 'pong') return;
        let data: any = null;
        try {
          data = JSON.parse(text);
        } catch {
          return;
        }
        if (data && typeof data === 'object') {
          const msgType = String(data.type || '').trim().toLowerCase();
          if (msgType === 'ping') {
            try {
              ws.send(JSON.stringify({ type: 'pong', ts: new Date().toISOString() }));
            } catch {
              // ignore
            }
          } else {
            this.updateSubscription(ws, data);
          }
        }
      });

      ws.on('close', () => {
        this.connections.delete(ws);
      });

      ws.on('error', () => {
        this.connections.delete(ws);
      });

      try {
        ws.send(
          JSON.stringify({
            type: 'connected',
            role: sub.role,
            userId: sub.userId,
            providerId: sub.providerId,
            bookingIds: Array.from(sub.bookingIds).sort(),
            timestamp: new Date().toISOString(),
          })
        );
      } catch {
        this.connections.delete(ws);
      }
    });
  }

  private updateSubscription(ws: WebSocket, payload: Record<string, any>): void {
    const sub = this.connections.get(ws);
    if (!sub) return;
    const msgType = String(payload.type || '').trim().toLowerCase();
    if (msgType === 'pong') {
      sub.lastPongAt = Date.now();
      return;
    }
    if (msgType === 'subscribe') {
      if (Array.isArray(payload.bookingIds)) {
        for (const bid of payload.bookingIds) {
          const s = String(bid || '').trim();
          if (s) sub.bookingIds.add(s);
        }
      }
      if (payload.bookingId) {
        const s = String(payload.bookingId).trim();
        if (s) sub.bookingIds.add(s);
      }
    } else if (msgType === 'unsubscribe') {
      if (Array.isArray(payload.bookingIds)) {
        for (const bid of payload.bookingIds) {
          sub.bookingIds.delete(String(bid || '').trim());
        }
      }
    }
  }

  private matchesRecipient(sub: ClientSubscription, event: Record<string, any>): boolean {
    if (sub.role === 'admin') return true;
    const evType = String(event.type || '');
    const bookingId = String(event.bookingId || event.booking?.id || '').trim();

    if (sub.role === 'provider') {
      if (!sub.providerId) return false;
      const targetPids = new Set(
        [
          event.providerId,
          event.targetProviderId,
          event.previousProviderId,
          event.booking?.providerId,
        ]
          .filter(Boolean)
          .map((x) => String(x).trim())
      );
      if (targetPids.has(sub.providerId)) return true;
      if (
        !['dispatch_offer', 'dispatch_expired', 'dispatch_rerouted', 'booking_declined'].includes(
          evType
        )
      ) {
        if (bookingId && sub.bookingIds.has(bookingId)) return true;
      }
      return false;
    }

    // Patient
    if (bookingId && sub.bookingIds.has(bookingId)) return true;
    const evPatientIds = enrichPatientIdsFromBookingPayload(event);
    const subIds = new Set(sub.resolvedPatientIds);
    if (sub.userId) subIds.add(sub.userId);
    for (const id of evPatientIds) {
      if (subIds.has(id)) return true;
    }
    if (
      (sub.userId === 'usr-patient-default' || sub.userId === 'usr-default') &&
      evPatientIds.size === 0
    ) {
      return true;
    }
    return false;
  }

  private sanitizeForSubscription(
    sub: ClientSubscription,
    event: Record<string, any>
  ): Record<string, any> {
    const payload = structuredClone(event);
    if (sub.role !== 'patient') return payload;

    const evType = String(payload.type || '');
    const mode = String(payload.assignmentMode || 'AUTO').toUpperCase();
    if (
      ['dispatch_offer', 'dispatch_rerouted', 'dispatch_expired'].includes(evType) &&
      mode !== 'MANUAL'
    ) {
      delete payload.providerId;
      delete payload.targetProviderId;
      delete payload.providerName;
      delete payload.providerPhone;
      delete payload.selectedProviderId;
      if (payload.booking && typeof payload.booking === 'object') {
        const st = String(payload.booking.status || '').toLowerCase();
        if (
          [
            'requested',
            'searching',
            'assigning',
            'awaiting_provider_approval',
            'reassigning',
            'provider_cancelled',
            'no_provider_available',
            'pending',
          ].includes(st)
        ) {
          payload.booking.providerId = null;
          payload.booking.providerName = null;
          payload.booking.providerPhone = null;
        }
      }
    }
    return payload;
  }

  broadcastEvent(event: Record<string, any>): number {
    if (!event || typeof event !== 'object') return 0;
    const enriched = {
      ...event,
      timestamp: event.timestamp || new Date().toISOString(),
    };
    let delivered = 0;
    const dead: WebSocket[] = [];

    for (const [ws, sub] of this.connections.entries()) {
      if (ws.readyState !== WebSocket.OPEN) {
        dead.push(ws);
        continue;
      }
      if (!this.matchesRecipient(sub, enriched)) continue;
      const scoped = this.sanitizeForSubscription(sub, enriched);
      try {
        ws.send(JSON.stringify(scoped));
        delivered += 1;
      } catch {
        dead.push(ws);
      }
    }

    for (const ws of dead) {
      this.connections.delete(ws);
    }
    return delivered;
  }

  private sweepAndPingOnce(timeoutMs = 55_000): void {
    const now = Date.now();
    const dead: WebSocket[] = [];
    for (const [ws, sub] of this.connections.entries()) {
      if (now - sub.lastPongAt > timeoutMs || ws.readyState !== WebSocket.OPEN) {
        dead.push(ws);
        continue;
      }
      try {
        ws.send(JSON.stringify({ type: 'ping', ts: new Date().toISOString() }));
      } catch {
        dead.push(ws);
      }
    }
    for (const ws of dead) {
      this.connections.delete(ws);
      try {
        ws.close(1001, 'Heartbeat timeout');
      } catch {
        // ignore
      }
    }
  }
}

export const realtimeManager = new ConnectionManager();

export function emitRealtimeEvent(
  eventType: string,
  fields: Record<string, any> = {}
): void {
  const payload: Record<string, any> = { type: eventType };
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) {
      payload[k] = v;
    }
  }
  realtimeManager.broadcastEvent(payload);
}
