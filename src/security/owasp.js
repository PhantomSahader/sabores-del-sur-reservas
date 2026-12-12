/**
 * Módulo de Seguridad OWASP Top 10 & Normativa Chilena (Ley N° 19.628 / Ley N° 21.459)
 * Sabores del Sur — Evaluación 4 (Prototipo y Arquitectura)
 *
 * Controles implementados:
 *  - OWASP A01 (Broken Access Control): JWT firmado con HMAC-SHA256 y expiración + verificación RBAC.
 *  - OWASP A03 (Injection / XSS): Sanitización de entradas de texto y validación estricta de formatos.
 *  - OWASP A04/A07 (Rate Limiting / Fuerza bruta): Limitador de tasa por IP y ruta con HTTP 429.
 *  - OWASP A05 (Security Misconfiguration): Cabeceras HTTP seguras (HSTS, CSP, nosniff, DENY) y límite de payload.
 */
import crypto from 'node:crypto';

const JWT_SECRET = process.env.JWT_SECRET || 'SaboresDelSur_2026_SuperSecret_HMAC_SHA256_Key!';
const DEFAULT_TOKEN_TTL_SECONDS = 8 * 60 * 60; // 8 horas

export const SECURITY_HEADERS = Object.freeze({
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
  'X-TLS-Protocol': 'TLSv1.3',
  'Content-Security-Policy':
    "default-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com https://fonts.googleapis.com https://fonts.gstatic.com; frame-ancestors 'none'; base-uri 'self'"
});

export const MAX_BODY_BYTES = 1024 * 1024; // 1 MB límite contra ataques DoS por payload

/**
 * Emite un token JWT estándar firmado con HMAC-SHA256 (HS256)
 */
export function signJwt(payload, ttlSeconds = DEFAULT_TOKEN_TTL_SECONDS) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const nowSec = Math.floor(Date.now() / 1000);
  const fullPayload = {
    ...payload,
    iat: nowSec,
    exp: nowSec + ttlSeconds
  };

  const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
  const encodedPayload = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const data = `${encodedHeader}.${encodedPayload}`;

  const signature = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(data)
    .digest('base64url');

  return `${data}.${signature}`;
}

/**
 * Verifica la firma criptográfica HMAC-SHA256 (tiempo constante) y vigencia del JWT
 */
export function verifyJwt(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [encodedHeader, encodedPayload, providedSig] = parts;
  const data = `${encodedHeader}.${encodedPayload}`;
  const expectedSig = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(data)
    .digest('base64url');

  const bufProvided = Buffer.from(providedSig);
  const bufExpected = Buffer.from(expectedSig);
  if (bufProvided.length !== bufExpected.length || !crypto.timingSafeEqual(bufProvided, bufExpected)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.exp && nowSec > payload.exp) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

/**
 * Sanitización contra XSS e inyección de etiquetas/scripts (OWASP A03)
 */
export function sanitizeString(value, maxLength = 500) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<\/?[^>]+(>|$)/g, '')
    .replace(/javascript:/gi, '')
    .replace(/on\w+\s*=/gi, '')
    .trim()
    .slice(0, maxLength);
}

/**
 * Validación de formato de correo electrónico (OWASP A03)
 */
export function isValidEmail(email) {
  if (!email || typeof email !== 'string') return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

/**
 * Limitador de tasa por ventana deslizante (OWASP A04 / A07 — Mitigación de DoS y fuerza bruta)
 */
export class RateLimiter {
  constructor({ windowMs = 60_000, maxRequests = 120 } = {}) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
    this.hits = new Map();
  }

  check(key, now = Date.now()) {
    const timestamps = this.hits.get(key) || [];
    const windowStart = now - this.windowMs;
    const recent = timestamps.filter(ts => ts > windowStart);

    if (recent.length >= this.maxRequests) {
      const oldest = recent[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.hits.set(key, recent);
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }

    recent.push(now);
    this.hits.set(key, recent);
    return { allowed: true, remaining: this.maxRequests - recent.length, retryAfterSeconds: 0 };
  }

  reset() {
    this.hits.clear();
  }
}
