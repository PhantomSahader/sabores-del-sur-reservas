/**
 * Script de captura de evidencias visuales del prototipo funcionando (Evaluación 4)
 * Levanta el servidor con datos demostrativos persistidos en disco y toma 4 capturas con Chrome headless.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RelationalDatabase, DEFAULT_DB_PATH } from '../src/persistence/database.js';
import { createAppServer } from '../src/server.js';
import { EstadoReserva } from '../src/domain/models.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.join(__dirname, '..');
const evidenciasDir = path.join(rootDir, 'evidencias');
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const chromeProfile = path.join(rootDir, '_archivo_respaldo', 'chrome_tmp');

const db = new RelationalDatabase({ storagePath: DEFAULT_DB_PATH }).seedDefaultData();
const { server, services } = createAppServer(db, { enableRateLimit: false });

// Cargar datos demostrativos realistas para las capturas de Cliente, Recepción y Admin
const r1 = services.bookings.createReservation({
  usuarioId: 3,
  fecha: '2026-12-20',
  tramo: '20:00–22:00',
  personas: 4,
  sector: 'Terraza',
  mesaIdOrNumero: 'M-07',
  observaciones: 'Alergia a los frutos secos',
  opcionesEspeciales: ['Silla para niños']
});
const r2 = services.bookings.createReservation({
  nombreCliente: 'Jorge Pinto',
  emailCliente: 'jorge.pinto@correo.cl',
  telefonoCliente: '+56 9 1111 2222',
  fecha: '2026-12-20',
  tramo: '21:00–23:00',
  personas: 2,
  sector: 'Salón general',
  mesaIdOrNumero: 'M-02',
  origen: 'Mesón'
});
services.reception.performCheckIn({
  codigoOrId: r2.reserva.codigoReserva,
  mesaIdentifier: 'M-02',
  fechaActual: '2026-12-20'
});

// Insertar un par de registros históricos para que el Dashboard de Reportes muestre métricas reales
db.insertReserva({
  codigoReserva: 'SDS-OCT001',
  nombreCliente: 'Valentina Soto',
  emailCliente: 'valentina@correo.cl',
  sectorId: 3,
  mesaId: 8,
  fechaReserva: '2026-10-15',
  horaInicio: '20:00',
  horaFin: '22:00',
  cantidadPersonas: 4,
  estado: EstadoReserva.COMPLETADO
});
db.insertReserva({
  codigoReserva: 'SDS-OCT002',
  nombreCliente: 'Matías Vera',
  emailCliente: 'matias@correo.cl',
  sectorId: 1,
  mesaId: 3,
  fechaReserva: '2026-10-18',
  horaInicio: '21:00',
  horaFin: '23:00',
  cantidadPersonas: 6,
  estado: EstadoReserva.NO_SHOW
});

// Registrar un evento 403 en bitácora para demostrar trazabilidad OWASP A09 en pantalla
db.insertAuditoria({
  usuarioId: 3,
  accion: 'ACCESO_DENEGADO_403',
  detalle: 'Intento de acceso no autorizado a /api/admin/mesas con rol CLIENTE (bloqueado por RBAC)'
});

await new Promise((resolve) => server.listen(4055, '127.0.0.1', resolve));
console.log('Servidor temporal de capturas escuchando en http://127.0.0.1:4055');

const shots = [
  { file: '00_inicio_restaurante.png', url: 'http://127.0.0.1:4055/' },
  { file: '01_login_y_roles_RF01.png', url: 'http://127.0.0.1:4055/?view=login' },
  { file: '02_portal_cliente_reservas_RF03_RF06.png', url: 'http://127.0.0.1:4055/?demo=cliente@qa.cl' },
  { file: '03_panel_recepcion_sala_RF07.png', url: 'http://127.0.0.1:4055/?demo=recepcion@qa.cl' },
  { file: '04_dashboard_admin_reportes_auditoria_RF02_RF08_RF09.png', url: 'http://127.0.0.1:4055/?demo=admin@qa.cl' }
];

function runChromeAsync(args) {
  return new Promise((resolve) => {
    const child = spawn(chromePath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', d => { stderr += d.toString(); });
    child.on('close', (code) => resolve({ status: code, stderr }));
  });
}

for (const shot of shots) {
  const outPath = path.join(evidenciasDir, shot.file);
  const res = await runChromeAsync([
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    `--user-data-dir=${chromeProfile}`,
    '--window-size=1440,960',
    '--virtual-time-budget=3500',
    `--screenshot=${outPath}`,
    shot.url
  ]);

  if (res.status === 0) {
    console.log(`✅ Captura guardada: ${shot.file}`);
  } else {
    console.error(`❌ Error capturando ${shot.file}:`, res.stderr);
  }
}

server.close();
console.log(`Reserva de ejemplo activa: ${r1.reserva.codigoReserva}`);
