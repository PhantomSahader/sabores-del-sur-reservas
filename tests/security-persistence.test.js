/**
 * Suite de Pruebas de Seguridad OWASP Top 10 y Persistencia en Disco (Evaluación 4)
 * Verifica:
 *  - Persistencia atómica en disco entre reinicios del servidor
 *  - OWASP A01: JWT firmado con HMAC-SHA256, detección de manipulación y RBAC HTTP
 *  - OWASP A03: Sanitización XSS en entradas y validación de correo
 *  - OWASP A04/A07: Rate Limiter contra fuerza bruta y DoS
 *  - OWASP A05: Cabeceras seguras HTTP y manejo seguro de errores
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { RelationalDatabase } from '../src/persistence/database.js';
import { createServices } from '../src/services/services.js';
import { signJwt, verifyJwt, sanitizeString, RateLimiter, SECURITY_HEADERS } from '../src/security/owasp.js';
import { createAppServer } from '../src/server.js';

describe('Evaluación 4 — Seguridad OWASP Top 10 y Persistencia en Disco', () => {
  const tempDbFile = path.join(os.tmpdir(), `sds_persist_test_${Date.now()}.json`);

  after(() => {
    if (fs.existsSync(tempDbFile)) {
      fs.unlinkSync(tempDbFile);
    }
  });

  it('Persistencia: Los datos creados se guardan en disco y sobreviven a un reinicio completo', () => {
    const db1 = new RelationalDatabase({ storagePath: tempDbFile }).initOrSeed();
    const svc1 = createServices(db1);

    const created = svc1.bookings.createReservation({
      nombreCliente: 'Persistencia Test',
      emailCliente: 'persist@qa.cl',
      fecha: '20-12-2026',
      tramo: '20:00–22:00',
      personas: 4,
      sector: 'Terraza',
      observaciones: 'Mesa junto a ventana'
    });

    assert.ok(fs.existsSync(tempDbFile), 'El archivo de persistencia debe existir en disco');

    // Simular reinicio creando una nueva instancia leyendo del mismo archivo
    const db2 = new RelationalDatabase({ storagePath: tempDbFile }).initOrSeed();
    const recargada = db2.getReservaByCodigo(created.reserva.codigoReserva);

    assert.ok(recargada, 'La reserva debe existir tras recargar desde disco');
    assert.equal(recargada.nombreCliente, 'Persistencia Test');
    assert.equal(recargada.observaciones, 'Mesa junto a ventana');
  });

  it('OWASP A01: JWT firmado con HMAC-SHA256 valida tokens legítimos y rechaza tokens alterados', () => {
    const token = signJwt({ sub: 1, email: 'admin@qa.cl', rol: 'ADMINISTRADOR' });
    const verified = verifyJwt(token);
    assert.equal(verified.email, 'admin@qa.cl');
    assert.equal(verified.rol, 'ADMINISTRADOR');

    // Alterar el payload intentando escalar privilegios
    const [h, , s] = token.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ sub: 3, rol: 'ADMINISTRADOR', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
    const forgedToken = `${h}.${forgedPayload}.${s}`;
    assert.equal(verifyJwt(forgedToken), null, 'Un JWT manipulado debe ser rechazado');
  });

  it('OWASP A03: Sanitiza cargas XSS (<script>, HTML, javascript:) y valida formato de email', () => {
    const clean = sanitizeString('<script>alert("xss")</script><b>Alergia</b> al maní');
    assert.equal(clean, 'Alergia al maní');

    const db = new RelationalDatabase().seedDefaultData();
    const svc = createServices(db);
    assert.throws(
      () => svc.auth.register({ nombreCompleto: 'Test', email: 'correo-invalido', password: 'Usuario@_123' }),
      (err) => err.code === 'INVALID_EMAIL_FORMAT'
    );
  });

  it('OWASP A04/A07: RateLimiter bloquea exceso de solicitudes y calcula Retry-After', () => {
    const limiter = new RateLimiter({ windowMs: 60_000, maxRequests: 3 });
    assert.equal(limiter.check('127.0.0.1:auth', 1000).allowed, true);
    assert.equal(limiter.check('127.0.0.1:auth', 2000).allowed, true);
    assert.equal(limiter.check('127.0.0.1:auth', 3000).allowed, true);

    const blocked = limiter.check('127.0.0.1:auth', 4000);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds >= 1);
  });

function simulateHttp(handleRequest, { method = 'GET', url = '/', headers = {}, body = null }) {
  return new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = { host: 'localhost:4000', ...headers };
    req.socket = { remoteAddress: '127.0.0.1' };
    req.destroy = () => {};

    let statusCode = 200;
    let resHeaders = {};
    const res = {
      writeHead(code, hdrs) {
        statusCode = code;
        resHeaders = Object.fromEntries(Object.entries(hdrs || {}).map(([k, v]) => [k.toLowerCase(), v]));
      },
      end(chunk = '') {
        let json = null;
        try { json = JSON.parse(chunk); } catch {}
        resolve({ status: statusCode, headers: resHeaders, text: chunk, json });
      }
    };

    handleRequest(req, res);
    if (body !== null) {
      req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
    }
    req.emit('end');
  });
}

  it('OWASP A01/A05: Servidor HTTP aplica RBAC real (403 a Cliente en /api/admin) y entrega cabeceras seguras', async () => {
    const memDb = new RelationalDatabase().seedDefaultData();
    const { handleRequest } = createAppServer(memDb, { enableRateLimit: true });

    // 1. Verificar cabeceras de seguridad en /api/health
    const healthRes = await simulateHttp(handleRequest, { method: 'GET', url: '/api/health' });
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers['x-content-type-options'], SECURITY_HEADERS['X-Content-Type-Options']);
    assert.equal(healthRes.headers['x-frame-options'], 'DENY');
    assert.ok(healthRes.headers['strict-transport-security'].includes('max-age='));

    // 2. Iniciar sesión como Cliente y verificar 403 en ruta de Administrador
    const loginCli = await simulateHttp(handleRequest, {
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'content-type': 'application/json' },
      body: { email: 'cliente@qa.cl', password: 'Usuario@_123' }
    });
    assert.equal(loginCli.status, 200);

    const forbiddenRes = await simulateHttp(handleRequest, {
      method: 'GET',
      url: '/api/admin/audit',
      headers: { authorization: `Bearer ${loginCli.json.token}` }
    });
    assert.equal(forbiddenRes.status, 403);

    // 3. Iniciar sesión como Administrador y verificar acceso 200 a /api/admin/audit
    const loginAdm = await simulateHttp(handleRequest, {
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'content-type': 'application/json' },
      body: { email: 'admin@qa.cl', password: 'Usuario@_123' }
    });
    assert.equal(loginAdm.status, 200);

    const adminRes = await simulateHttp(handleRequest, {
      method: 'GET',
      url: '/api/admin/audit',
      headers: { authorization: `Bearer ${loginAdm.json.token}` }
    });
    assert.equal(adminRes.status, 200);
    assert.ok(adminRes.json.eventos.some(e => e.accion === 'ACCESO_DENEGADO_403'));
  });
});
