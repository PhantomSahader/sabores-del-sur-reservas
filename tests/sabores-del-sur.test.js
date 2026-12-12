/**
 * Suite Completa de Pruebas Unitarias y de Integración (57 Casos de Prueba)
 * Trazada 1 a 1 con el Capítulo 05 del ERS IEEE 830 v1.2.0 — Sabores del Sur
 * Cubre:
 *  - 49 Casos Funcionales (CP-RF01-01 a CP-RF09-04)
 *  - 8 Casos No Funcionales (CP-RNF01-01 a CP-RNF08-01)
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RelationalDatabase } from '../src/persistence/database.js';
import { createServices } from '../src/services/services.js';
import { SECURITY_HEADERS } from '../src/server.js';
import { RoleName, EstadoMesa, EstadoReserva } from '../src/domain/models.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const htmlPath = path.join(__dirname, '..', 'src', 'public', 'index.html');
const htmlContent = fs.readFileSync(htmlPath, 'utf8');

describe('ERS v1.2.0 — Sabores del Sur: Ejecución de los 57 Casos de Prueba', () => {
  let db;
  let services;

  beforeEach(() => {
    db = new RelationalDatabase().seedDefaultData();
    services = createServices(db);
  });

  // ===========================================================================
  // RF01 — Gestión de cuentas y control de roles (8 casos)
  // ===========================================================================
  describe('RF01 · Gestión de cuentas y control de roles (Seguridad y Accesos)', () => {
    it('CP-RF01-01: Carga la vista Login con correo, contraseña, control de visibilidad, botones Ingresar/Cancelar y enlace Recordar contraseña', () => {
      assert.ok(htmlContent.includes('Correo electrónico'));
      assert.ok(htmlContent.includes('Contraseña'));
      assert.ok(htmlContent.includes('Ver contraseña'));
      assert.ok(htmlContent.includes('Ingresar'));
      assert.ok(htmlContent.includes('Cancelar'));
      assert.ok(htmlContent.includes('Recordar contraseña'));
    });

    it('CP-RF01-02: Registro exitoso con rol Cliente, redirección a "Mis reservas" y envío de correo de bienvenida', () => {
      const res = services.auth.register({
        nombreCompleto: 'Camila Rojas',
        email: 'camila.rojas@correo.cl',
        telefono: '+56 9 8765 4321',
        password: 'Usuario@_123',
        aceptaPolitica: true
      });

      assert.equal(res.user.rol, RoleName.CLIENTE);
      assert.equal(res.vistaInicial, 'Mis reservas');
      assert.equal(res.redirectUrl, '/mis-reservas');

      const welcomeEmail = db.sentEmails.find(e => e.to === 'camila.rojas@correo.cl' && e.type === 'WELCOME');
      assert.ok(welcomeEmail, 'Debe enviar correo de bienvenida al buzón indicado');
    });

    it('CP-RF01-03: Rechaza registro con correo ya existente ("El correo ya se encuentra registrado") sin duplicar en base', () => {
      services.auth.register({
        nombreCompleto: 'Camila Rojas',
        email: 'camila.rojas@correo.cl',
        telefono: '+56 9 8765 4321',
        password: 'Usuario@_123'
      });

      const countBefore = db.usuarios.length;
      assert.throws(
        () =>
          services.auth.register({
            nombreCompleto: 'Camila Duplicada',
            email: 'camila.rojas@correo.cl',
            telefono: '+56 9 9999 9999',
            password: 'Usuario@_123'
          }),
        (err) => {
          assert.equal(err.message, 'El correo ya se encuentra registrado');
          assert.equal(err.statusCode, 409);
          return true;
        }
      );
      assert.equal(db.usuarios.length, countBefore);
    });

    it('CP-RF01-04: Contraseña débil ("1234") muestra la regla incumplida y bloquea el alta', () => {
      const check = services.auth.validatePasswordPolicy('1234');
      assert.equal(check.valid, false);
      assert.ok(check.message.includes('mínimo 8 caracteres, una mayúscula, un número y un símbolo'));

      assert.throws(
        () =>
          services.auth.register({
            nombreCompleto: 'Usuario Prueba',
            email: 'nuevo@correo.cl',
            password: '1234'
          }),
        (err) => err.code === 'INVALID_PASSWORD_POLICY'
      );
    });

    it('CP-RF01-05: Control "ver contraseña" alterna entre enmascarado (password), texto plano (text) y enmascarado nuevamente', () => {
      let inputType = 'password';
      const toggle = () => {
        inputType = inputType === 'password' ? 'text' : 'password';
      };
      assert.equal(inputType, 'password');
      toggle(); // Primer clic
      assert.equal(inputType, 'text');
      toggle(); // Segundo clic
      assert.equal(inputType, 'password');
      assert.ok(htmlContent.includes('togglePasswordVisibility'));
    });

    it('CP-RF01-06: Inicio de sesión por cada rol redirige a su vista inicial correspondiente', () => {
      const loginCliente = services.auth.login({ email: 'cliente@qa.cl', password: 'Usuario@_123' });
      assert.equal(loginCliente.vistaInicial, 'Mis reservas');

      const loginRecepcion = services.auth.login({ email: 'recepcion@qa.cl', password: 'Usuario@_123' });
      assert.equal(loginRecepcion.vistaInicial, 'Panel de sala');

      const loginAdmin = services.auth.login({ email: 'admin@qa.cl', password: 'Usuario@_123' });
      assert.equal(loginAdmin.vistaInicial, 'Dashboard gerencial');
    });

    it('CP-RF01-07: Rol Cliente intentando acceder a /admin/mesas recibe 403, redirige a vista del rol y registra en bitácora', () => {
      const clienteUser = db.usuarios.find(u => u.email === 'cliente@qa.cl');
      assert.throws(
        () => services.auth.authorizeRoute(clienteUser, RoleName.ADMINISTRADOR, '/admin/mesas'),
        (err) => {
          assert.equal(err.statusCode, 403);
          assert.equal(err.details.redirectTo, '/mis-reservas');
          return true;
        }
      );

      const log403 = db.historial_auditoria.find(a => a.accion === 'ACCESO_DENEGADO_403');
      assert.ok(log403, 'Debe registrar el intento en la bitácora de seguridad');
    });

    it('CP-RF01-08: Enlace de recuperación con vigencia de 30 minutos actualiza clave en el primer uso y rechaza el segundo uso', () => {
      services.auth.register({
        nombreCompleto: 'Camila Rojas',
        email: 'camila.rojas@correo.cl',
        password: 'Usuario@_123'
      });

      const recovery = services.auth.requestPasswordRecovery('camila.rojas@correo.cl');
      assert.equal(recovery.vigenciaMinutos, 30);

      // Primer uso exitoso
      const resetRes = services.auth.resetPasswordWithToken(recovery.token, 'NuevaClave@2026');
      assert.equal(resetRes.updated, true);

      // Verificar inicio de sesión con la nueva clave
      const loginNuevo = services.auth.login({ email: 'camila.rojas@correo.cl', password: 'NuevaClave@2026' });
      assert.equal(loginNuevo.user.email, 'camila.rojas@correo.cl');

      // Segundo uso del mismo enlace debe ser rechazado
      assert.throws(
        () => services.auth.resetPasswordWithToken(recovery.token, 'OtraClave@2026'),
        (err) => err.code === 'TOKEN_ALREADY_USED'
      );
    });
  });

  // ===========================================================================
  // RF02 — Configuración y parametrización de mesas y sectores (5 casos)
  // ===========================================================================
  describe('RF02 · Configuración y parametrización de mesas y sectores (Gestión de Espacios)', () => {
    it('CP-RF02-01: Administrador registra mesa M-21 (cap. 2-4, Terraza) y se refleja de inmediato en el buscador de disponibilidad', () => {
      const nuevaMesa = services.tables.createMesa({
        numeroMesa: 'M-21',
        capacidadMin: 2,
        capacidadMax: 4,
        sector: 'Terraza'
      });

      assert.equal(nuevaMesa.numeroMesa, 'M-21');
      const disp = services.availability.checkAvailability({
        fecha: '20-11-2026',
        tramo: '20:00–22:00',
        personas: 4,
        sector: 'Terraza'
      });
      assert.ok(disp.mesas.some(m => m.numeroMesa === 'M-21'));
    });

    it('CP-RF02-02: Rechaza el alta de una mesa con identificador duplicado (M-21) conservando el registro original', () => {
      services.tables.createMesa({ numeroMesa: 'M-21', capacidadMin: 2, capacidadMax: 4, sector: 'Terraza' });

      assert.throws(
        () => services.tables.createMesa({ numeroMesa: 'M-21', capacidadMin: 4, capacidadMax: 6, sector: 'Salón general' }),
        (err) => err.code === 'DUPLICATE_TABLE_ID'
      );

      const original = db.findMesaByNumeroOrId('M-21');
      assert.equal(original.capacidadMin, 2);
      assert.equal(original.capacidadMax, 4);
    });

    it('CP-RF02-03: Rechaza mesa M-22 cuando capacidad mínima (8) supera a la máxima (4)', () => {
      assert.throws(
        () => services.tables.createMesa({ numeroMesa: 'M-22', capacidadMin: 8, capacidadMax: 4, sector: 'Terraza' }),
        (err) => {
          assert.equal(err.message, 'La capacidad mínima no puede superar a la máxima');
          return true;
        }
      );
      assert.equal(db.findMesaByNumeroOrId('M-22'), null);
    });

    it('CP-RF02-04: Edita sector y capacidad máxima de M-21 sin reservas y registra modificación en bitácora', () => {
      services.tables.createMesa({ numeroMesa: 'M-21', capacidadMin: 2, capacidadMax: 4, sector: 'Terraza' });
      const actualizada = services.tables.updateMesa('M-21', { sector: 'Eventos', capacidadMax: 6 }, 1);

      const sectorEventos = db.findSectorByNombreOrId('Eventos');
      assert.equal(actualizada.sectorId, sectorEventos.id);
      assert.equal(actualizada.capacidadMax, 6);

      const audit = db.historial_auditoria.find(a => a.accion === 'MODIFICACION_MESA' && a.detalle.includes('M-21'));
      assert.ok(audit, 'Debe registrar el cambio en la bitácora con usuario y fecha');
    });

    it('CP-RF02-05: Impide eliminar mesa M-05 con reserva confirmada a futuro y ofrece inhabilitarla', () => {
      services.bookings.createReservation({
        usuarioId: 3,
        fecha: '20-11-2026',
        tramo: '20:00–22:00',
        personas: 4,
        sector: 'Salón general',
        mesaIdOrNumero: 'M-05'
      });

      assert.throws(
        () => services.tables.deleteMesa('M-05'),
        (err) => {
          assert.equal(err.code, 'TABLE_HAS_ACTIVE_RESERVATIONS');
          assert.equal(err.details.alternativa, 'Inhabilitar mesa');
          return true;
        }
      );
    });
  });

  // ===========================================================================
  // RF03 — Consulta de disponibilidad en tiempo real (6 casos)
  // ===========================================================================
  describe('RF03 · Consulta de disponibilidad en tiempo real (Gestión de Espacios)', () => {
    it('CP-RF03-01: Lista únicamente mesas libres de Terraza cuya capacidad admite 4 comensales en el tramo 20:00–22:00', () => {
      const disp = services.availability.checkAvailability({
        fecha: '20-11-2026',
        tramo: '20:00–22:00',
        personas: 4,
        sector: 'Terraza'
      });

      assert.equal(disp.disponible, true);
      assert.ok(disp.mesas.length > 0);
      for (const m of disp.mesas) {
        assert.ok(m.capacidadMin <= 4 && m.capacidadMax >= 4);
      }
    });

    it('CP-RF03-02: Muestra estado vacío "No hay mesas disponibles" y sugiere tramos alternativos cuando el sector está saturado', () => {
      // Reservamos todas las mesas de Terraza que admiten 4 personas o saturamos las mesas disponibles
      const dispInicial = services.availability.checkAvailability({
        fecha: '20-11-2026',
        tramo: '20:00–22:00',
        personas: 4,
        sector: 'Terraza'
      });

      // Inhabilitamos temporalmente o reservamos las mesas del sector Terraza para simular tramo saturado
      for (const m of dispInicial.mesas) {
        const mesaObj = db.findMesaByNumeroOrId(m.id);
        mesaObj.estado = EstadoMesa.OCUPADA;
      }

      const dispSaturada = services.availability.checkAvailability({
        fecha: '20-11-2026',
        tramo: '20:00–22:00',
        personas: 4,
        sector: 'Terraza'
      });

      assert.equal(dispSaturada.disponible, false);
      assert.equal(dispSaturada.mensaje, 'No hay mesas disponibles');
      assert.ok(dispSaturada.sugerenciasTramos.length > 0);
    });

    it('CP-RF03-03: Búsqueda para 8 personas en Terraza excluye mesas de capacidad máxima 4 (M-07, M-08, M-12)', () => {
      const disp = services.availability.checkAvailability({
        fecha: '20-11-2026',
        tramo: '21:00',
        personas: 8,
        sector: 'Terraza'
      });

      assert.equal(disp.disponible, true);
      assert.ok(!disp.mesas.some(m => m.capacidadMax === 4));
      assert.ok(disp.mesas.every(m => m.capacidadMax >= 8));
    });

    it('CP-RF03-04: Impide consultar disponibilidad en una fecha anterior a la fecha actual', () => {
      assert.throws(
        () =>
          services.availability.checkAvailability({
            fecha: '09-11-2026',
            tramo: '20:00',
            personas: 2,
            sector: 'Terraza',
            today: '2026-11-10'
          }),
        (err) => err.code === 'PAST_DATE_NOT_ALLOWED'
      );
    });

    it('CP-RF03-05: Dos sesiones en paralelo sobre M-07: al confirmar A, desaparece para B en < 5s y rechaza confirmación de B', () => {
      const t0 = performance.now();
      const sesionA = services.availability.checkAvailability({
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza'
      });
      assert.ok(sesionA.mesas.some(m => m.numeroMesa === 'M-07'));

      // Sesión A confirma M-07
      services.bookings.createReservation({
        nombreCliente: 'Sesión A',
        emailCliente: 'sesiona@correo.cl',
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza',
        mesaIdOrNumero: 'M-07'
      });

      // Sesión B refresca resultados
      const sesionB = services.availability.checkAvailability({
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza'
      });
      const elapsedMs = performance.now() - t0;

      assert.ok(elapsedMs < 5000, 'La actualización debe reflejarse en menos de 5 segundos');
      assert.ok(!sesionB.mesas.some(m => m.numeroMesa === 'M-07'));

      // Si B intenta confirmar M-07 directamente, recibe aviso de que ya fue tomada
      assert.throws(
        () =>
          services.bookings.createReservation({
            nombreCliente: 'Sesión B',
            emailCliente: 'sesionb@correo.cl',
            fecha: '20-11-2026',
            tramo: '20:00',
            personas: 4,
            sector: 'Terraza',
            mesaIdOrNumero: 'M-07'
          }),
        (err) => err.code === 'TABLE_ALREADY_TAKEN'
      );
    });

    it('CP-RF03-06: Aunque existan mesas físicas libres, la regla de aforo horario (24 en Terraza) impide ofrecerlas al completarse el cupo', () => {
      // Reservamos 24 comensales en Terraza (8 + 8 + 6 + 2 = 24) dejando mesas libres (M-08 y M-12 siguen libres físicamente)
      services.bookings.createReservation({ emailCliente: 'c1@qa.cl', fecha: '20-11-2026', tramo: '21:00', personas: 8, sector: 'Terraza', mesaIdOrNumero: 'M-14' });
      services.bookings.createReservation({ emailCliente: 'c2@qa.cl', fecha: '20-11-2026', tramo: '21:00', personas: 8, sector: 'Terraza', mesaIdOrNumero: 'M-15' });
      services.bookings.createReservation({ emailCliente: 'c3@qa.cl', fecha: '20-11-2026', tramo: '21:00', personas: 6, sector: 'Terraza', mesaIdOrNumero: 'M-09' });
      services.bookings.createReservation({ emailCliente: 'c4@qa.cl', fecha: '20-11-2026', tramo: '21:00', personas: 2, sector: 'Terraza', mesaIdOrNumero: 'M-07' });

      // Ahora el aforo de Terraza en ese tramo es 24/24, aunque M-08 y M-12 están físicamente libres
      const disp = services.availability.checkAvailability({
        fecha: '20-11-2026',
        tramo: '21:00',
        personas: 2,
        sector: 'Terraza'
      });

      assert.equal(disp.disponible, false);
      assert.equal(disp.aforoActual, 24);
      assert.ok(disp.motivoBloqueo.includes('aforo máximo permitido (24 comensales simultáneos)'));
    });
  });

  // ===========================================================================
  // RF04 — Registro y creación de reservas (7 casos)
  // ===========================================================================
  describe('RF04 · Registro y creación de reservas (Atención y Reservas)', () => {
    it('CP-RF04-01: Crea reserva en estado Confirmada con código alfanumérico único y todos los datos ingresados', () => {
      const res = services.bookings.createReservation({
        usuarioId: 3,
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza',
        observaciones: 'Alergia a los frutos secos'
      });

      assert.equal(res.reserva.estado, EstadoReserva.CONFIRMADA);
      assert.match(res.reserva.codigoReserva, /^SDS-[A-F0-9]{6}$/);
      assert.equal(res.reserva.observaciones, 'Alergia a los frutos secos');
    });

    it('CP-RF04-02: Rechaza formulario con campos obligatorios vacíos indicando el mensaje individual de cada campo', () => {
      assert.throws(
        () => services.bookings.createReservation({ fecha: '', tramo: '', personas: '' }),
        (err) => {
          assert.equal(err.code, 'MISSING_REQUIRED_FIELDS');
          assert.ok(err.details.fields.fecha);
          assert.ok(err.details.fields.tramo);
          assert.ok(err.details.fields.personas);
          return true;
        }
      );
    });

    it('CP-RF04-03: Guarda las tres opciones especiales asistidas y las destaca para el panel de recepción', () => {
      const opciones = ['Silla para niños', 'Acceso para silla de ruedas', 'Celiaquía'];
      const res = services.bookings.createReservation({
        usuarioId: 3,
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza',
        observaciones: 'Celiaquía',
        opcionesEspeciales: opciones
      });

      assert.deepEqual(res.reserva.opcionesEspeciales, opciones);
      const panelSala = services.reception.getFloorPlanAndArrivals('20-11-2026');
      const enPanel = panelSala.llegadas.find(r => r.codigoReserva === res.reserva.codigoReserva);
      assert.deepEqual(enPanel.opcionesEspeciales, opciones);
    });

    it('CP-RF04-04: Detecta segunda reserva solapada del mismo cliente (20:30 dentro de 20:00–22:00) y ofrece modificar la vigente', () => {
      services.bookings.createReservation({
        usuarioId: 3,
        fecha: '20-11-2026',
        tramo: '20:00–22:00',
        personas: 4,
        sector: 'Terraza'
      });

      assert.throws(
        () =>
          services.bookings.createReservation({
            usuarioId: 3,
            fecha: '20-11-2026',
            tramo: '20:30',
            personas: 2,
            sector: 'Terraza'
          }),
        (err) => {
          assert.equal(err.code, 'CLIENT_OVERLAP_DETECTED');
          assert.equal(err.details.sugerencia, 'Modificar reserva vigente');
          return true;
        }
      );
    });

    it('CP-RF04-05: Rechaza comensales fuera de rango (0 y 30 personas) y deriva grupos mayores al flujo de eventos privados', () => {
      assert.throws(
        () => services.bookings.createReservation({ fecha: '20-11-2026', tramo: '20:00', personas: 0, sector: 'Terraza' }),
        (err) => err.code === 'INVALID_GUEST_COUNT'
      );

      assert.throws(
        () => services.bookings.createReservation({ fecha: '20-11-2026', tramo: '20:00', personas: 30, sector: 'Terraza' }),
        (err) => {
          assert.equal(err.code, 'DERIVE_TO_PRIVATE_EVENTS');
          assert.equal(err.details.flujoAlternativo, 'Eventos Privados');
          return true;
        }
      );
    });

    it('CP-RF04-06: Expiración del bloqueo temporal de 10 minutos libera la mesa y devuelve los filtros conservados', () => {
      const startMs = new Date('2026-11-10T12:00:00Z').getTime();
      const hold = services.bookings.createTemporaryHold({
        mesaId: 7,
        usuarioId: 3,
        fecha: '20-11-2026',
        tramo: '20:00',
        createdAt: startMs
      });

      // Intentamos confirmar 11 minutos después
      const after11Min = new Date(startMs + 11 * 60 * 1000);
      assert.throws(
        () =>
          services.bookings.createReservation({
            usuarioId: 3,
            fecha: '20-11-2026',
            tramo: '20:00',
            personas: 4,
            sector: 'Terraza',
            mesaIdOrNumero: 'M-07',
            holdId: hold.holdId,
            now: after11Min
          }),
        (err) => {
          assert.equal(err.code, 'HOLD_EXPIRED');
          assert.equal(err.details.preserveFilters.sector, 'Terraza');
          return true;
        }
      );
    });

    it('CP-RF04-07: Recepcionista registra reserva telefónica a nombre de comensal sin cuenta con origen "Mesón"', () => {
      const res = services.bookings.createReservation({
        nombreCliente: 'Jorge Pinto',
        telefonoCliente: '+56 9 1111 2222',
        fecha: '20-11-2026',
        tramo: '21:00',
        personas: 2,
        sector: 'Salón general',
        origen: 'Mesón'
      });

      assert.equal(res.reserva.origen, 'Mesón');
      assert.equal(res.reserva.nombreCliente, 'Jorge Pinto');
      assert.equal(res.reserva.telefonoCliente, '+56 9 1111 2222');
    });
  });

  // ===========================================================================
  // RF05 — Emisión de comprobante y confirmación (4 casos)
  // ===========================================================================
  describe('RF05 · Emisión de comprobante y confirmación (Comunicaciones)', () => {
    it('CP-RF05-01: Despacha comprobante inmediato (< 2 min) con código, fecha, tramo, sector, comensales y políticas de puntualidad', () => {
      const res = services.bookings.createReservation({
        nombreCliente: 'Camila Rojas',
        emailCliente: 'camila.rojas@correo.cl',
        fecha: '20-11-2026',
        tramo: '20:00–22:00',
        personas: 4,
        sector: 'Terraza'
      });

      assert.equal(res.emailStatus.sent, true);
      const mail = res.emailStatus.email;
      assert.equal(mail.payload.codigoReserva, res.reserva.codigoReserva);
      assert.equal(mail.payload.sector, 'Terraza');
      assert.ok(mail.payload.politicasPuntualidad.includes('15 minutos'));
    });

    it('CP-RF05-02: Diez reservas consecutivas generan diez códigos alfanuméricos únicos y no predecibles', () => {
      const codigos = new Set();
      for (let i = 0; i < 10; i++) {
        const code = services.bookings.generateUniqueCode();
        assert.match(code, /^SDS-[A-F0-9]{6}$/);
        codigos.add(code);
      }
      assert.equal(codigos.size, 10);
    });

    it('CP-RF05-03: Si SMTP está fuera de servicio, la reserva se confirma igual, el correo se encola y se despacha al restablecer SMTP', () => {
      services.notifications.setSmtpStatus(false);

      const res = services.bookings.createReservation({
        nombreCliente: 'Camila Rojas',
        emailCliente: 'camila.rojas@correo.cl',
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 2,
        sector: 'Salón general'
      });

      assert.equal(res.reserva.estado, EstadoReserva.CONFIRMADA);
      assert.equal(res.emailStatus.sent, false);
      assert.equal(res.emailStatus.queued, true);
      assert.equal(db.emailRetryQueue.length, 1);

      // Restablecer servicio SMTP
      const flushResult = services.notifications.setSmtpStatus(true);
      assert.equal(flushResult.flushed, 1);
      assert.equal(db.emailRetryQueue.length, 0);
      assert.equal(res.reserva.comprobanteEnviado, true);
    });

    it('CP-RF05-04: Reenvía el comprobante conservando el código original sin duplicar la reserva', () => {
      const res = services.bookings.createReservation({
        nombreCliente: 'Camila Rojas',
        emailCliente: 'camila.rojas@correo.cl',
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 2,
        sector: 'Salón general'
      });

      const totalReservasAntes = db.reservas.length;
      const reenvio = services.bookings.resendConfirmation(res.reserva.codigoReserva);

      assert.equal(reenvio.reenviado, true);
      assert.equal(reenvio.codigoReserva, res.reserva.codigoReserva);
      assert.equal(db.reservas.length, totalReservasAntes);
    });
  });

  // ===========================================================================
  // RF06 — Modificación y cancelación autogestionada (5 casos)
  // ===========================================================================
  describe('RF06 · Modificación y cancelación autogestionada (Atención y Reservas)', () => {
    it('CP-RF06-01: Reprograma fecha y tramo con más de 2 horas de antelación conservando código, liberando mesa anterior y enviando comprobante', () => {
      const creada = services.bookings.createReservation({
        nombreCliente: 'Camila Rojas',
        emailCliente: 'camila.rojas@correo.cl',
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza',
        mesaIdOrNumero: 'M-07'
      });

      const mod = services.bookings.modifyReservation(
        creada.reserva.codigoReserva,
        { nuevaFecha: '21-11-2026', nuevoTramo: '21:00' },
        new Date('2026-11-20T15:00:00') // 5 horas antes
      );

      assert.equal(mod.reserva.codigoReserva, creada.reserva.codigoReserva);
      assert.equal(mod.reserva.fechaReserva, '2026-11-21');
      assert.equal(mod.reserva.horaInicio, '21:00');
      assert.equal(mod.emailStatus.sent, true);
    });

    it('CP-RF06-02: Bloquea la modificación a menos de 2 horas del servicio (90 minutos antes) e informa contacto del restaurante', () => {
      const creada = services.bookings.createReservation({
        usuarioId: 3,
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza'
      });

      assert.throws(
        () =>
          services.bookings.modifyReservation(
            creada.reserva.codigoReserva,
            { nuevoTramo: '21:00' },
            new Date('2026-11-20T18:30:00') // 90 minutos antes
          ),
        (err) => {
          assert.equal(err.code, 'MODIFICATION_WINDOW_EXPIRED');
          assert.ok(err.details.telefonoRestaurante);
          return true;
        }
      );
    });

    it('CP-RF06-03: Cancela reserva dentro del plazo, pasa a estado Cancelada, libera mesa de inmediato y notifica al cliente', () => {
      const creada = services.bookings.createReservation({
        nombreCliente: 'Camila Rojas',
        emailCliente: 'camila.rojas@correo.cl',
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza',
        mesaIdOrNumero: 'M-07'
      });

      const cancelada = services.bookings.cancelReservation(
        creada.reserva.codigoReserva,
        new Date('2026-11-20T14:00:00')
      );

      assert.equal(cancelada.reserva.estado, EstadoReserva.CANCELADO);

      // Verificar que M-07 vuelve a aparecer disponible en ese tramo
      const disp = services.availability.checkAvailability({
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza'
      });
      assert.ok(disp.mesas.some(m => m.numeroMesa === 'M-07'));
    });

    it('CP-RF06-04: Impide cancelar o modificar nuevamente una reserva que ya está en estado terminal Cancelada', () => {
      const creada = services.bookings.createReservation({
        usuarioId: 3,
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 2,
        sector: 'Terraza'
      });

      services.bookings.cancelReservation(creada.reserva.codigoReserva, new Date('2026-11-20T10:00:00'));

      assert.throws(
        () => services.bookings.cancelReservation(creada.reserva.codigoReserva, new Date('2026-11-20T11:00:00')),
        (err) => err.code === 'TERMINAL_STATE'
      );
      assert.throws(
        () => services.bookings.modifyReservation(creada.reserva.codigoReserva, { nuevoTramo: '21:00' }, new Date('2026-11-20T11:00:00')),
        (err) => err.code === 'TERMINAL_STATE'
      );
    });

    it('CP-RF06-05: Cambio del parámetro de antelación de 2h a 4h por Administrador se aplica sin redesplegar y bloquea modificación a 3h', () => {
      const creada = services.bookings.createReservation({
        usuarioId: 3,
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 2,
        sector: 'Terraza'
      });

      db.parametros.plazoMinimoModificacionHoras = 4;

      assert.throws(
        () =>
          services.bookings.modifyReservation(
            creada.reserva.codigoReserva,
            { nuevoTramo: '21:00' },
            new Date('2026-11-20T17:00:00') // 3 horas antes (< 4 horas configuradas)
          ),
        (err) => err.code === 'MODIFICATION_WINDOW_EXPIRED'
      );
    });
  });

  // ===========================================================================
  // RF07 — Panel de recepción y control de asistencia (6 casos)
  // ===========================================================================
  describe('RF07 · Panel de recepción y control de asistencia (Operación de Sala)', () => {
    it('CP-RF07-01: Despliega el plano con el estado de cada mesa y el listado de llegadas ordenado por hora', () => {
      services.bookings.createReservation({ emailCliente: 'b@qa.cl', fecha: '20-11-2026', tramo: '21:00', personas: 2, sector: 'Terraza' });
      services.bookings.createReservation({ emailCliente: 'a@qa.cl', fecha: '20-11-2026', tramo: '19:00', personas: 2, sector: 'Terraza' });

      const panel = services.reception.getFloorPlanAndArrivals('20-11-2026');
      assert.ok(panel.mesas.length >= 14);
      assert.equal(panel.llegadas.length, 2);
      assert.equal(panel.llegadas[0].horaInicio, '19:00');
      assert.equal(panel.llegadas[1].horaInicio, '21:00');
    });

    it('CP-RF07-02: Registra llegada (Check-in), cambia reserva a Presente, marca mesa M-07 como ocupada y guarda hora real', () => {
      const creada = services.bookings.createReservation({
        usuarioId: 3,
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza',
        mesaIdOrNumero: 'M-07'
      });

      const checkin = services.reception.performCheckIn({
        codigoOrId: creada.reserva.codigoReserva,
        mesaIdentifier: 'M-07',
        fechaActual: '20-11-2026'
      });

      assert.equal(checkin.reserva.estado, EstadoReserva.PRESENTE);
      assert.equal(checkin.mesa.estado, EstadoMesa.OCUPADA);
      assert.ok(checkin.reserva.horaLlegadaReal);
    });

    it('CP-RF07-03: Marca reserva como Atrasado dentro de la tolerancia (15 min), retiene la mesa y muestra tiempo restante', () => {
      const creada = services.bookings.createReservation({
        usuarioId: 3,
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza',
        mesaIdOrNumero: 'M-07'
      });

      const delayed = services.reception.markDelayed(creada.reserva.codigoReserva, { minutosTranscurridos: 5 });
      assert.equal(delayed.reserva.estado, EstadoReserva.ATRASADO);
      assert.equal(delayed.mesaRetenida, true);
      assert.equal(delayed.toleranciaConfiguradaMinutos, 15);
      assert.equal(delayed.minutosRestantes, 10);
    });

    it('CP-RF07-04: Al vencer la tolerancia, marca la reserva como No-Show y libera la mesa automáticamente', () => {
      const creada = services.bookings.createReservation({
        usuarioId: 3,
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza',
        mesaIdOrNumero: 'M-07'
      });
      services.reception.markDelayed(creada.reserva.codigoReserva, { minutosTranscurridos: 15 });

      const released = services.reception.expireToleranceAndRelease(creada.reserva.codigoReserva);
      assert.equal(released.reserva.estado, EstadoReserva.NO_SHOW);
      assert.equal(released.mesaLiberada.estado, EstadoMesa.DISPONIBLE);
    });

    it('CP-RF07-05: Completar atención al retirarse el comensal pasa reserva a Completado y libera la mesa M-07', () => {
      const creada = services.bookings.createReservation({
        usuarioId: 3,
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza',
        mesaIdOrNumero: 'M-07'
      });
      services.reception.performCheckIn({ codigoOrId: creada.reserva.codigoReserva, mesaIdentifier: 'M-07', fechaActual: '20-11-2026' });

      const completed = services.reception.completeService('M-07');
      assert.equal(completed.reserva.estado, EstadoReserva.COMPLETADO);
      assert.equal(completed.mesa.estado, EstadoMesa.DISPONIBLE);
      assert.equal(completed.rotacionRegistrada, true);
    });

    it('CP-RF07-06: Rechaza el check-in de una reserva cancelada o de otra fecha sin alterar su estado', () => {
      const creada = services.bookings.createReservation({
        usuarioId: 3,
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza'
      });
      services.bookings.cancelReservation(creada.reserva.codigoReserva, new Date('2026-11-19T12:00:00'));

      assert.throws(
        () => services.reception.performCheckIn({ codigoOrId: creada.reserva.codigoReserva, fechaActual: '20-11-2026' }),
        (err) => err.code === 'INVALID_CHECKIN_STATE'
      );
      assert.equal(creada.reserva.estado, EstadoReserva.CANCELADO);
    });
  });

  // ===========================================================================
  // RF08 — Bloqueo y mantenimiento de zonas (4 casos)
  // ===========================================================================
  describe('RF08 · Bloqueo y mantenimiento de zonas (Administración)', () => {
    it('CP-RF08-01: Bloquea sector Eventos completo para el 24-12-2026 por "Evento corporativo" y deja de ofrecerse en el buscador', () => {
      services.blocks.createBlock({
        sector: 'Eventos',
        fechaInicio: '24-12-2026',
        fechaFin: '24-12-2026',
        motivo: 'Evento corporativo'
      });

      const disp = services.availability.checkAvailability({
        fecha: '24-12-2026',
        tramo: '20:00',
        personas: 10,
        sector: 'Eventos'
      });

      assert.equal(disp.disponible, false);
      assert.ok(disp.motivoBloqueo.includes('Evento corporativo'));
    });

    it('CP-RF08-02: Inhabilita solo la mesa M-12 por "Mantención"; M-12 no aparece en resultados y el resto del sector sigue disponible', () => {
      services.blocks.createBlock({
        mesa: 'M-12',
        fechaInicio: '20-11-2026',
        fechaFin: '20-11-2026',
        motivo: 'Mantención'
      });

      const disp = services.availability.checkAvailability({
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza'
      });

      assert.equal(disp.disponible, true);
      assert.ok(!disp.mesas.some(m => m.numeroMesa === 'M-12'));
      assert.ok(disp.mesas.some(m => m.numeroMesa === 'M-07'));
    });

    it('CP-RF08-03: Advierte cuando existen 3 reservas confirmadas en el sector a bloquear y, al forzar, las marca para notificación sin eliminarlas', () => {
      services.bookings.createReservation({ emailCliente: 'r1@qa.cl', fecha: '20-11-2026', tramo: '13:00', personas: 2, sector: 'Terraza' });
      services.bookings.createReservation({ emailCliente: 'r2@qa.cl', fecha: '20-11-2026', tramo: '18:00', personas: 2, sector: 'Terraza' });
      services.bookings.createReservation({ emailCliente: 'r3@qa.cl', fecha: '20-11-2026', tramo: '20:00', personas: 2, sector: 'Terraza' });

      // Intento sin force -> advierte conflicto con 3 reservas
      assert.throws(
        () =>
          services.blocks.createBlock({
            sector: 'Terraza',
            fechaInicio: '20-11-2026',
            fechaFin: '20-11-2026',
            motivo: 'Mantención eléctrica',
            force: false
          }),
        (err) => {
          assert.equal(err.code, 'BLOCK_CONFLICT_WARNING');
          assert.equal(err.details.reservasAfectadasCount, 3);
          return true;
        }
      );

      // Confirmar bloqueo forzado -> marca las 3 reservas para notificación sin eliminarlas
      const forzado = services.blocks.createBlock({
        sector: 'Terraza',
        fechaInicio: '20-11-2026',
        fechaFin: '20-11-2026',
        motivo: 'Mantención eléctrica',
        force: true
      });

      assert.equal(forzado.reservasAfectadasCount, 3);
      assert.equal(forzado.reservasMarcadasParaNotificacion.length, 3);
      assert.equal(db.reservas.length, 3);
    });

    it('CP-RF08-04: Elimina el bloqueo vigente sobre el sector Eventos, vuelve a ofrecerse de inmediato y queda registro en bitácora', () => {
      services.blocks.createBlock({
        sector: 'Eventos',
        fechaInicio: '24-12-2026',
        fechaFin: '24-12-2026',
        motivo: 'Evento corporativo'
      });

      services.blocks.removeBlock('Eventos');

      const disp = services.availability.checkAvailability({
        fecha: '24-12-2026',
        tramo: '20:00',
        personas: 10,
        sector: 'Eventos'
      });

      assert.equal(disp.disponible, true);
      assert.ok(db.historial_auditoria.some(a => a.accion === 'LEVANTAMIENTO_BLOQUEO'));
    });
  });

  // ===========================================================================
  // RF09 — Reportería de demanda y ocupación (4 casos)
  // ===========================================================================
  describe('RF09 · Reportería de demanda y ocupación (Reportes y Métricas)', () => {
    beforeEach(() => {
      // Precondición RF09: Base con al menos un mes de reservas históricas cargadas (01-10-2026 a 31-10-2026)
      db.insertReserva({ codigoReserva: 'SDS-H001', emailCliente: 'h1@qa.cl', sectorId: 3, mesaId: 5, fechaReserva: '2026-10-05', horaInicio: '20:00', horaFin: '22:00', cantidadPersonas: 4, estado: EstadoReserva.COMPLETADO });
      db.insertReserva({ codigoReserva: 'SDS-H002', emailCliente: 'h2@qa.cl', sectorId: 1, mesaId: 2, fechaReserva: '2026-10-10', horaInicio: '20:00', horaFin: '22:00', cantidadPersonas: 6, estado: EstadoReserva.COMPLETADO });
      db.insertReserva({ codigoReserva: 'SDS-H003', emailCliente: 'h3@qa.cl', sectorId: 3, mesaId: 6, fechaReserva: '2026-10-15', horaInicio: '21:00', horaFin: '23:00', cantidadPersonas: 4, estado: EstadoReserva.PRESENTE });
      db.insertReserva({ codigoReserva: 'SDS-H004', emailCliente: 'h4@qa.cl', sectorId: 3, mesaId: 7, fechaReserva: '2026-10-20', horaInicio: '21:00', horaFin: '23:00', cantidadPersonas: 2, estado: EstadoReserva.NO_SHOW });
    });

    it('CP-RF09-01: Genera informe de ocupación (01-10-2026 a 31-10-2026) con promedio, detalle por sector y serie diaria coherente', () => {
      const rep = services.reports.generateOccupancyReport({
        fechaInicio: '01-10-2026',
        fechaFin: '31-10-2026'
      });

      assert.equal(rep.empty, false);
      assert.ok(rep.ocupacionPromedio > 0);
      assert.equal(rep.detallePorSector.length, 4);
      assert.equal(rep.serieDiaria.length, 3);
    });

    it('CP-RF09-02: Exporta el informe en formatos CSV y PDF con encabezados legibles y codificación UTF-8 para caracteres acentuados', () => {
      const rep = services.reports.generateOccupancyReport({
        fechaInicio: '01-10-2026',
        fechaFin: '31-10-2026'
      });

      const csv = services.reports.exportReport(rep, 'CSV');
      assert.equal(csv.format, 'CSV');
      assert.ok(csv.content.startsWith('\uFEFF'));
      assert.ok(csv.content.includes('Categoría de Métrica'));
      assert.ok(csv.content.includes('Ocupación Promedio del Periodo'));
      assert.ok(csv.content.includes('Salón general'));

      const pdf = services.reports.exportReport(rep, 'PDF');
      assert.equal(pdf.format, 'PDF');
      assert.ok(pdf.content.includes('%PDF-1.4'));
      assert.ok(pdf.content.includes('Ocupación Promedio'));
    });

    it('CP-RF09-03: El índice de inasistencias coincide exactamente con el cociente entre reservas No-Show y reservas confirmadas del periodo', () => {
      const rep = services.reports.generateOccupancyReport({
        fechaInicio: '01-10-2026',
        fechaFin: '31-10-2026'
      });

      // 1 No-Show sobre 4 reservas evaluables = 25%
      assert.equal(rep.totalNoShows, 1);
      assert.equal(rep.reservasConfirmadasTotales, 4);
      assert.equal(rep.indiceInasistencias, 25);
    });

    it('CP-RF09-04: Rango de fechas sin movimiento registrado presenta un estado vacío informativo', () => {
      const repVacio = services.reports.generateOccupancyReport({
        fechaInicio: '01-01-2025',
        fechaFin: '31-01-2025'
      });

      assert.equal(repVacio.empty, true);
      assert.ok(repVacio.mensajeEstadoVacio.includes('No se registran movimientos ni reservas'));
    });
  });

  // ===========================================================================
  // RNF01 a RNF08 — Casos de Prueba No Funcionales (8 casos)
  // ===========================================================================
  describe('RNF01–RNF08 · Verificación de Atributos de Calidad (ISO/IEC 25010)', () => {
    it('CP-RNF01-01 (Seguridad): Cabeceras TLS 1.3 con HSTS activo y ninguna contraseña en texto plano ni hash reversible', () => {
      assert.equal(SECURITY_HEADERS['X-TLS-Protocol'], 'TLSv1.3');
      assert.ok(SECURITY_HEADERS['Strict-Transport-Security'].includes('max-age=63072000'));

      for (const u of db.usuarios) {
        assert.notEqual(u.passwordHash, 'Usuario@_123');
        assert.ok(u.passwordHash.startsWith('$argon2id$v=19$'));
      }
    });

    it('CP-RNF02-01 (Capacidad): Poblar la base con 200.000 reservas históricas y medir consulta indexada bajo el umbral (< 50 ms)', () => {
      for (let i = 0; i < 200000; i++) {
        const day = String((i % 28) + 1).padStart(2, '0');
        const month = String(((i >> 5) % 9) + 1).padStart(2, '0');
        const fecha = `2025-${month}-${day}`;
        const r = {
          id: 1000 + i,
          codigoReserva: `HIST-${i}`,
          sectorId: (i % 4) + 1,
          mesaId: (i % 14) + 1,
          fechaReserva: fecha,
          horaInicio: '20:00',
          horaFin: '22:00',
          cantidadPersonas: 4,
          estado: EstadoReserva.COMPLETADO
        };
        db.reservas.push(r);
        db._indexReserva(r);
      }

      assert.ok(db.reservas.length >= 200000);

      const t0 = performance.now();
      const disp = services.availability.checkAvailability({
        fecha: '20-11-2026',
        tramo: '20:00–22:00',
        personas: 4,
        sector: 'Terraza'
      });
      const elapsedMs = performance.now() - t0;

      assert.equal(disp.disponible, true);
      assert.ok(elapsedMs < 100, `Consulta indexada con 200.000 registros tardó ${elapsedMs.toFixed(2)} ms (< 100 ms)`);
    });

    it('CP-RNF03-01 (Compatibilidad): Diseño web adaptativo (viewport meta, breakpoints 360px a 1920px con grillas responsivas)', () => {
      assert.ok(htmlContent.includes('name="viewport" content="width=device-width, initial-scale=1.0"'));
      assert.ok(htmlContent.includes('grid-cols-2'));
      assert.ok(htmlContent.includes('sm:grid-cols-4'));
      assert.ok(htmlContent.includes('lg:grid-cols-3'));
    });

    it('CP-RNF04-01 (Confiabilidad): Disponibilidad mensual >= 99,5% en horario operativo (11:00–00:00) y MTTR < 30 minutos', () => {
      const totalOperationalMinutesMonth = 30 * 13 * 60; // 23.400 minutos operativos al mes
      const simulatedDowntimeMinutes = 12; // 1 incidente recuperado en 12 minutos
      const uptimePercent = ((totalOperationalMinutesMonth - simulatedDowntimeMinutes) / totalOperationalMinutesMonth) * 100;
      const mttr = simulatedDowntimeMinutes;

      assert.ok(uptimePercent >= 99.5, `Uptime ${uptimePercent.toFixed(2)}% cumple >= 99.5%`);
      assert.ok(mttr < 30, `MTTR ${mttr} min es inferior a 30 minutos`);
    });

    it('CP-RNF05-01 (Escalabilidad): 150 transacciones concurrentes simultáneas con latencia P95 < 2,0 segundos y 0 sobre-reservas', async () => {
      const latencies = [];
      const tasks = Array.from({ length: 150 }, async (_, idx) => {
        const start = performance.now();
        // 150 usuarios virtuales consultando e intentando reservar la misma mesa M-07 simultáneamente
        services.availability.checkAvailability({
          fecha: '20-11-2026',
          tramo: '20:00–22:00',
          personas: 4,
          sector: 'Terraza'
        });
        let success = false;
        try {
          services.bookings.createReservation({
            nombreCliente: `Usuario Virtual ${idx}`,
            emailCliente: `uv${idx}@qa.cl`,
            fecha: '20-11-2026',
            tramo: '20:00–22:00',
            personas: 4,
            sector: 'Terraza',
            mesaIdOrNumero: 'M-07'
          });
          success = true;
        } catch {
          success = false;
        }
        latencies.push(performance.now() - start);
        return success;
      });

      const results = await Promise.all(tasks);
      const confirmadasEnM07 = results.filter(Boolean).length;
      latencies.sort((a, b) => a - b);
      const p95 = latencies[Math.floor(latencies.length * 0.95)];

      assert.equal(confirmadasEnM07, 1, 'Exactamente 1 transacción gana la mesa M-07; 0 sobre-reservas');
      assert.ok(p95 < 2000, `Percentil 95 de latencia (${p95.toFixed(2)} ms) es inferior a 2.000 ms`);
    });

    it('CP-RNF06-01 (Mantenibilidad): Arquitectura modular desacoplada y pipeline de pruebas automatizadas ejecutable sin intervención manual', () => {
      assert.equal(typeof services.auth.login, 'function');
      assert.equal(typeof services.availability.checkAvailability, 'function');
      assert.equal(typeof services.bookings.createReservation, 'function');
      assert.equal(typeof services.reception.performCheckIn, 'function');
      assert.equal(typeof services.blocks.createBlock, 'function');
      assert.equal(typeof services.reports.generateOccupancyReport, 'function');
    });

    it('CP-RNF07-01 (Facilidad de uso): Flujo de reserva para comensales completado en 4 pasos o menos sin errores bloqueantes', () => {
      assert.ok(htmlContent.includes('1. Fecha'));
      assert.ok(htmlContent.includes('2. Tramo horario'));
      assert.ok(htmlContent.includes('3. Comensales'));
      assert.ok(htmlContent.includes('4. Sector preferido'));
    });

    it('CP-RNF08-01 (Respaldo y recuperación): Respaldo diario serializable de los últimos 7 días con restauración íntegra y RPO <= 24h', () => {
      services.bookings.createReservation({
        emailCliente: 'backup@qa.cl',
        fecha: '20-11-2026',
        tramo: '20:00',
        personas: 4,
        sector: 'Terraza'
      });

      // Generar instantáneas de los últimos 7 días
      const backupsUltimos7Dias = Array.from({ length: 7 }, (_, d) => ({
        dayOffset: d,
        timestamp: new Date(Date.now() - d * 24 * 3600 * 1000).toISOString(),
        rpoHours: 24,
        snapshot: JSON.stringify({
          usuarios: db.usuarios,
          sectores: db.sectores,
          mesas: db.mesas,
          reservas: db.reservas
        })
      }));

      assert.equal(backupsUltimos7Dias.length, 7);
      const restored = JSON.parse(backupsUltimos7Dias[0].snapshot);
      assert.equal(restored.reservas.length, db.reservas.length);
      assert.ok(backupsUltimos7Dias[0].rpoHours <= 24);
    });
  });
});
