export function base36Now(): string {
  return Date.now().toString(36);
}

export function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

export function calculateHaversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const earthRadiusKm = 6371.0;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dlat = toRad(lat2 - lat1);
  const dlon = toRad(lon2 - lon1);
  const a =
    Math.sin(dlat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dlon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return Math.round(earthRadiusKm * c * 10) / 10;
}

export function calculateEtaMinutes(distanceKm: number): number {
  return Math.max(5, Math.round(distanceKm * 5.0 + 3.0));
}

export function generateServiceOtp(): string {
  return String(randomInt(1000, 9999));
}

export function normalizeLast10Digits(raw: unknown): string {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

export function strParam(val: unknown): string {
  if (Array.isArray(val)) return String(val[0] ?? '').trim();
  return String(val ?? '').trim();
}

export function strQuery(val: unknown, fallback = ''): string {
  if (Array.isArray(val)) return String(val[0] ?? fallback);
  if (val === undefined || val === null) return fallback;
  return String(val);
}

export function intQuery(val: unknown, fallback: number, min = 1, max = 1000): number {
  const raw = strQuery(val, '');
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}
