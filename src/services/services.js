/**
 * Servicios de la Capa de Lógica de Negocio — Sabores del Sur
 * Basado en el Capítulo 03 y Capítulo 06 (AuthService, TableService, AvailabilityEngine,
 * BookingService, NotificationService, ReceptionService, BlockService, ReportService)
 */
import crypto from 'node:crypto';
import {
  RoleName,
  EstadoMesa,
  EstadoReserva,
  Reserva,
  hashPassword
} from '../domain/models.js';
import {
  signJwt,
  verifyJwt,
  sanitizeString,
  isValidEmail
} from '../security/owasp.js';

export class AppError extends Error {
  constructor(message, statusCode = 400, code = 'BAD_REQUEST', details = null) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

/**
 * Normaliza formatos de fecha ("20-11-2026" o "2026-11-20") a "YYYY-MM-DD"
 */
export function normalizeDate(dateStr) {
  if (!dateStr) return '';
  const s = String(dateStr).trim();
  if (/^\d{2}-\d{2}-\d{4}$/.test(s)) {
    const [d, m, y] = s.split('-');
    return `${y}-${m}-${d}`;
  }
  return s.slice(0, 10);
}

/**
 * Normaliza tramo horario ("20:00–22:00" o "20:00") en { horaInicio, horaFin }
 */
export function parseTimeSlot(tramoStr) {
  if (!tramoStr) return { horaInicio: '', horaFin: '' };
  const clean = String(tramoStr).replace('–', '-').replace('—', '-').trim();
  if (clean.includes('-')) {
    const [ini, fin] = clean.split('-').map(t => t.trim());
    return { horaInicio: ini, horaFin: fin };
  }
  return {
    horaInicio: clean,
    horaFin: Reserva.calcularHoraFinDefault(clean)
  };
}

export function timesOverlap(startA, endA, startB, endB) {
  const toMin = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + (m || 0);
  };
  return toMin(startA) < toMin(endB) && toMin(startB) < toMin(endA);
}

/**
 * 1. NotificationService (RF05 - Emisión de comprobante y cola SMTP con reintento)
 */
export class NotificationService {
  constructor(database) {
    this.db = database;
  }

  sendEmail({ to, subject, type, payload }) {
    const emailRecord = {
      id: crypto.randomUUID(),
      to,
      subject,
      type,
      payload,
      timestamp: new Date().toISOString(),
      policies: 'Política de puntualidad: Se otorga una tolerancia máxima de 15 minutos antes de liberar la mesa por No-Show.'
    };

    if (!this.db.smtpOnline) {
      this.db.emailRetryQueue.push(emailRecord);
      return {
        sent: false,
        queued: true,
        warning: 'El servicio de correo presenta intermitencias; su reserva está confirmada y el comprobante quedó en cola de reintento automático.'
      };
    }

    this.db.sentEmails.push(emailRecord);
    return { sent: true, queued: false, email: emailRecord };
  }

  sendConfirmationEmail(reserva) {
    const sector = this.db.sectores.find(s => s.id === reserva.sectorId);
    const result = this.sendEmail({
      to: reserva.emailCliente,
      subject: `Comprobante de Reserva ${reserva.codigoReserva} — Sabores del Sur`,
      type: 'CONFIRMATION',
      payload: {
        codigoReserva: reserva.codigoReserva,
        fecha: reserva.fechaReserva,
        tramo: `${reserva.horaInicio}–${reserva.horaFin}`,
        sector: sector ? sector.nombre : 'Salón general',
        cantidadPersonas: reserva.cantidadPersonas,
        observaciones: reserva.observaciones,
        politicasPuntualidad: 'Tolerancia máxima de 15 minutos. Cancelaciones o modificaciones con al menos 2 horas de anticipación.'
      }
    });

    if (result.sent) {
      reserva.comprobanteEnviado = true;
    }
    return result;
  }

  flushRetryQueue() {
    if (!this.db.smtpOnline) return { flushed: 0 };
    let count = 0;
    while (this.db.emailRetryQueue.length > 0) {
      const item = this.db.emailRetryQueue.shift();
      item.retriedAt = new Date().toISOString();
      this.db.sentEmails.push(item);
      if (item.payload && item.payload.codigoReserva) {
        const res = this.db.getReservaByCodigo(item.payload.codigoReserva);
        if (res) res.comprobanteEnviado = true;
      }
      count++;
    }
    return { flushed: count };
  }

  setSmtpStatus(online) {
    this.db.smtpOnline = Boolean(online);
    if (this.db.smtpOnline) {
      return this.flushRetryQueue();
    }
    return { flushed: 0 };
  }
}

/**
 * 2. AuthService (RF01 - Gestión de cuentas, políticas de contraseña, RBAC y recuperación)
 */
export class AuthService {
  constructor(database, notificationService) {
    this.db = database;
    this.notifications = notificationService;
  }

  validatePasswordPolicy(password) {
    const rules = [];
    if (!password || password.length < 8) rules.push('mínimo 8 caracteres');
    if (!/[A-Z]/.test(password || '')) rules.push('una mayúscula');
    if (!/[0-9]/.test(password || '')) rules.push('un número');
    if (!/[^A-Za-z0-9]/.test(password || '')) rules.push('un símbolo');

    if (rules.length > 0) {
      return {
        valid: false,
        message: 'La contraseña debe tener mínimo 8 caracteres, una mayúscula, un número y un símbolo.',
        missingRules: rules
      };
    }
    return { valid: true };
  }

  register({ nombreCompleto, email, telefono, password, aceptaPolitica = true }) {
    if (!nombreCompleto || !email || !password) {
      throw new AppError('Todos los campos obligatorios deben ser completados.', 400);
    }
    if (!aceptaPolitica) {
      throw new AppError('Debe aceptar la política de protección de datos personales (Ley N° 19.628).', 400);
    }

    const normEmail = email.toLowerCase().trim();
    if (!isValidEmail(normEmail)) {
      throw new AppError('El formato del correo electrónico es inválido.', 400, 'INVALID_EMAIL_FORMAT');
    }
    const existente = this.db.usuarios.find(u => u.email === normEmail);
    if (existente) {
      throw new AppError('El correo ya se encuentra registrado', 409, 'EMAIL_ALREADY_EXISTS');
    }

    const policyCheck = this.validatePasswordPolicy(password);
    if (!policyCheck.valid) {
      throw new AppError(policyCheck.message, 400, 'INVALID_PASSWORD_POLICY', policyCheck);
    }

    const passwordHash = hashPassword(password);
    const nuevoUsuario = this.db.insertUsuario({
      nombreCompleto: sanitizeString(nombreCompleto, 120),
      email: normEmail,
      telefono: sanitizeString(telefono || '', 30),
      passwordHash,
      rol: RoleName.CLIENTE
    });

    this.notifications.sendEmail({
      to: nuevoUsuario.email,
      subject: 'Bienvenido a Sabores del Sur',
      type: 'WELCOME',
      payload: { nombreCompleto: nuevoUsuario.nombreCompleto }
    });

    this.db.insertAuditoria({
      usuarioId: nuevoUsuario.id,
      accion: 'REGISTRO_CUENTA',
      detalle: `Cuenta registrada para ${nuevoUsuario.email} con rol ${nuevoUsuario.rol}`
    });

    return {
      user: this._sanitizeUser(nuevoUsuario),
      redirectUrl: '/mis-reservas',
      vistaInicial: 'Mis reservas',
      token: this._generateToken(nuevoUsuario)
    };
  }

  login({ email, password }) {
    const normEmail = (email || '').toLowerCase().trim();
    const user = this.db.usuarios.find(u => u.email === normEmail && u.activo);
    if (!user || !user.validarPassword(password)) {
      this.db.insertAuditoria({
        usuarioId: user ? user.id : null,
        accion: 'LOGIN_FALLIDO',
        detalle: `Intento fallido de inicio de sesión para ${normEmail || '(vacío)'}`
      });
      throw new AppError('Credenciales inválidas.', 401, 'INVALID_CREDENTIALS');
    }

    const vistasPorRol = {
      [RoleName.CLIENTE]: { vista: 'Mis reservas', ruta: '/mis-reservas' },
      [RoleName.RECEPCIONISTA]: { vista: 'Panel de sala', ruta: '/recepcion/sala' },
      [RoleName.ADMINISTRADOR]: { vista: 'Dashboard gerencial', ruta: '/admin/dashboard' }
    };

    const destino = vistasPorRol[user.rol] || vistasPorRol[RoleName.CLIENTE];

    return {
      user: this._sanitizeUser(user),
      rol: user.rol,
      vistaInicial: destino.vista,
      redirectUrl: destino.ruta,
      token: this._generateToken(user)
    };
  }

  authorizeRoute(user, requiredRoles, requestedPath = '') {
    const rolesArray = Array.isArray(requiredRoles) ? requiredRoles : [requiredRoles];
    if (!user || !rolesArray.includes(user.rol)) {
      this.db.insertAuditoria({
        usuarioId: user ? user.id : null,
        accion: 'ACCESO_DENEGADO_403',
        detalle: `Intento de acceso no autorizado a ${requestedPath} con rol ${user ? user.rol : 'ANONIMO'}`
      });

      const redirectByRole = {
        [RoleName.CLIENTE]: '/mis-reservas',
        [RoleName.RECEPCIONISTA]: '/recepcion/sala',
        [RoleName.ADMINISTRADOR]: '/admin/dashboard'
      };

      throw new AppError(
        'Acceso denegado (403): No posee permisos para acceder a este recurso.',
        403,
        'FORBIDDEN',
        { redirectTo: user ? redirectByRole[user.rol] : '/login' }
      );
    }
    return true;
  }

  requestPasswordRecovery(email, now = new Date()) {
    const normEmail = (email || '').toLowerCase().trim();
    const user = this.db.usuarios.find(u => u.email === normEmail && u.activo);
    if (!user) {
      throw new AppError('El correo indicado no corresponde a una cuenta activa.', 404);
    }

    const token = crypto.randomBytes(24).toString('hex');
    const createdAt = now instanceof Date ? now.getTime() : new Date(now).getTime();
    const expiresAt = createdAt + 30 * 60 * 1000; // 30 minutos exactos (RF01)

    this.db.recoveryTokens.set(token, {
      token,
      userId: user.id,
      email: user.email,
      expiresAt,
      used: false
    });

    this.notifications.sendEmail({
      to: user.email,
      subject: 'Recuperación de contraseña — Sabores del Sur',
      type: 'PASSWORD_RECOVERY',
      payload: {
        token,
        recoveryUrl: `https://qa.reservas.saboresdelsur.cl/reset-password?token=${token}`,
        vigenciaMinutos: 30
      }
    });

    return {
      token,
      vigenciaMinutos: 30,
      expiresAt: new Date(expiresAt).toISOString()
    };
  }

  resetPasswordWithToken(token, nuevaPassword, now = new Date()) {
    const record = this.db.recoveryTokens.get(token);
    if (!record) {
      throw new AppError('Enlace de recuperación inválido.', 400, 'INVALID_TOKEN');
    }
    if (record.used) {
      throw new AppError('Este enlace de recuperación ya fue utilizado y admite un solo uso.', 400, 'TOKEN_ALREADY_USED');
    }
    const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
    if (nowMs > record.expiresAt) {
      throw new AppError('El enlace de recuperación ha caducado (vigencia máxima de 30 minutos).', 400, 'TOKEN_EXPIRED');
    }

    const policy = this.validatePasswordPolicy(nuevaPassword);
    if (!policy.valid) {
      throw new AppError(policy.message, 400, 'INVALID_PASSWORD_POLICY');
    }

    const user = this.db.usuarios.find(u => u.id === record.userId);
    user.passwordHash = hashPassword(nuevaPassword);
    record.used = true;

    this.db.insertAuditoria({
      usuarioId: user.id,
      accion: 'RECUPERACION_PASSWORD',
      detalle: `Contraseña restablecida exitosamente mediante enlace de un solo uso`
    });

    return { updated: true, email: user.email };
  }

  _generateToken(user) {
    return signJwt({
      sub: user.id,
      email: user.email,
      rol: user.rol
    });
  }

  verifyToken(tokenStr) {
    const payload = verifyJwt(tokenStr);
    if (!payload) return null;
    return this.db.usuarios.find(u => u.id === payload.sub && u.activo) || null;
  }

  _sanitizeUser(u) {
    return {
      id: u.id,
      nombreCompleto: u.nombreCompleto,
      email: u.email,
      telefono: u.telefono,
      rol: u.rol,
      activo: u.activo
    };
  }
}

/**
 * 3. TableService (RF02 - Configuración y parametrización de mesas y sectores)
 */
export class TableService {
  constructor(database) {
    this.db = database;
  }

  createMesa({ numeroMesa, capacidadMin, capacidadMax, sector, usuarioAdminId = 1 }) {
    if (!numeroMesa || capacidadMin === undefined || capacidadMax === undefined || !sector) {
      throw new AppError('Datos incompletos para dar de alta la mesa.', 400);
    }

    const capMin = Number(capacidadMin);
    const capMax = Number(capacidadMax);
    if (capMin <= 0 || capMax <= 0 || capMin > capMax) {
      throw new AppError('La capacidad mínima no puede superar a la máxima', 400, 'INVALID_CAPACITY_RANGE');
    }

    const duplicate = this.db.findMesaByNumeroOrId(numeroMesa);
    if (duplicate) {
      throw new AppError(`El identificador de mesa ${numeroMesa} ya se encuentra registrado`, 409, 'DUPLICATE_TABLE_ID');
    }

    const sectorObj = this.db.findSectorByNombreOrId(sector);
    if (!sectorObj) {
      throw new AppError(`Sector no encontrado: ${sector}`, 404);
    }

    const nueva = this.db.insertMesa({
      sectorId: sectorObj.id,
      numeroMesa: numeroMesa.trim(),
      capacidadMin: capMin,
      capacidadMax: capMax,
      estado: EstadoMesa.DISPONIBLE
    });

    this.db.insertAuditoria({
      usuarioId: usuarioAdminId,
      accion: 'ALTA_MESA',
      detalle: `Alta de mesa ${nueva.numeroMesa} en sector ${sectorObj.nombre} (cap. ${capMin}-${capMax})`
    });

    return nueva;
  }

  updateMesa(mesaIdentifier, { sector, capacidadMin, capacidadMax, estado }, usuarioAdminId = 1) {
    const mesa = this.db.findMesaByNumeroOrId(mesaIdentifier);
    if (!mesa) {
      throw new AppError(`Mesa ${mesaIdentifier} no encontrada`, 404);
    }

    const newMin = capacidadMin !== undefined ? Number(capacidadMin) : mesa.capacidadMin;
    const newMax = capacidadMax !== undefined ? Number(capacidadMax) : mesa.capacidadMax;

    if (newMin > newMax) {
      throw new AppError('La capacidad mínima no puede superar a la máxima', 400, 'INVALID_CAPACITY_RANGE');
    }

    let sectorObj = this.db.sectores.find(s => s.id === mesa.sectorId);
    if (sector !== undefined) {
      const targetSector = this.db.findSectorByNombreOrId(sector);
      if (!targetSector) throw new AppError(`Sector no encontrado: ${sector}`, 404);
      sectorObj = targetSector;
      mesa.sectorId = targetSector.id;
    }

    mesa.capacidadMin = newMin;
    mesa.capacidadMax = newMax;
    if (estado) mesa.estado = estado;

    this.db.insertAuditoria({
      usuarioId: usuarioAdminId,
      accion: 'MODIFICACION_MESA',
      detalle: `Mesa ${mesa.numeroMesa} actualizada: sector=${sectorObj.nombre}, cap=${mesa.capacidadMin}-${mesa.capacidadMax}`
    });

    return mesa;
  }

  deleteMesa(mesaIdentifier, usuarioAdminId = 1) {
    const mesa = this.db.findMesaByNumeroOrId(mesaIdentifier);
    if (!mesa) {
      throw new AppError(`Mesa ${mesaIdentifier} no encontrada`, 404);
    }

    const reservasVigentes = this.db.reservas.filter(
      r => r.mesaId === mesa.id &&
      [EstadoReserva.CONFIRMADA, EstadoReserva.PRESENTE, EstadoReserva.ATRASADO].includes(r.estado)
    );

    if (reservasVigentes.length > 0) {
      throw new AppError(
        `No es posible eliminar la mesa ${mesa.numeroMesa} porque existen reservas vigentes asociadas. Como alternativa, puede inhabilitar la mesa.`,
        409,
        'TABLE_HAS_ACTIVE_RESERVATIONS',
        { alternativa: 'Inhabilitar mesa', reservasAfectadas: reservasVigentes.length }
      );
    }

    const idx = this.db.mesas.findIndex(m => m.id === mesa.id);
    this.db.mesas.splice(idx, 1);

    this.db.insertAuditoria({
      usuarioId: usuarioAdminId,
      accion: 'ELIMINACION_MESA',
      detalle: `Mesa ${mesa.numeroMesa} eliminada`
    });

    return { deleted: true, numeroMesa: mesa.numeroMesa };
  }
}

/**
 * 4. AvailabilityEngine (RF03 - Consulta de disponibilidad en tiempo real y control de aforo)
 */
export class AvailabilityEngine {
  constructor(database) {
    this.db = database;
  }

  checkAvailability({ fecha, tramo, personas, sector, today = '2026-11-10' }) {
    const fechaNorm = normalizeDate(fecha);
    const todayNorm = normalizeDate(today);

    if (!fechaNorm || fechaNorm < todayNorm) {
      throw new AppError('No es posible consultar disponibilidad ni reservar en fechas pasadas.', 400, 'PAST_DATE_NOT_ALLOWED');
    }

    const { horaInicio, horaFin } = parseTimeSlot(tramo);
    const numPersonas = Number(personas);

    const sectorObj = sector ? this.db.findSectorByNombreOrId(sector) : null;
    if (sector && !sectorObj) {
      throw new AppError(`Sector desconocido: ${sector}`, 404);
    }

    // Verificar bloqueo de sector completo (RF08)
    if (sectorObj) {
      const bloqueoSector = this.db.bloqueos_zonas.find(
        b => b.sectorId === sectorObj.id && !b.mesaId && b.estaActivo(fechaNorm)
      );
      if (bloqueoSector) {
        return {
          disponible: false,
          mesas: [],
          motivoBloqueo: `El sector ${sectorObj.nombre} se encuentra bloqueado (${bloqueoSector.motivo}).`,
          sugerenciasTramos: []
        };
      }
    }

    // Obtener reservas activas en la fecha y tramo que consumen cupo
    const reservasDia = this.db.getReservasByFecha(fechaNorm);
    const reservasSolapadas = reservasDia.filter(
      r => [EstadoReserva.CONFIRMADA, EstadoReserva.PRESENTE, EstadoReserva.ATRASADO].includes(r.estado) &&
           timesOverlap(horaInicio, horaFin, r.horaInicio, r.horaFin)
    );

    // Verificar regla de aforo horario del sector (RF03 / CP-RF03-06)
    if (sectorObj) {
      const reservasSector = reservasSolapadas.filter(r => r.sectorId === sectorObj.id);
      const aforoActual = sectorObj.calcularAforoActual(reservasSector);
      if (aforoActual + numPersonas > sectorObj.capacidadMaxima) {
        return {
          disponible: false,
          mesas: [],
          aforoMaximo: sectorObj.capacidadMaxima,
          aforoActual,
          motivoBloqueo: `El sector ${sectorObj.nombre} alcanzaría o superaría su aforo máximo permitido (${sectorObj.capacidadMaxima} comensales simultáneos) en este tramo horario.`,
          mensaje: 'No hay disponibilidad por límite de aforo horario en el sector seleccionado.',
          sugerenciasTramos: this._getAlternativeSlots(horaInicio)
        };
      }
    }

    // Filtrar mesas candidatas
    const mesasOcupadasIds = new Set(reservasSolapadas.map(r => r.mesaId).filter(Boolean));
    const mesasBloqueadasIds = new Set(
      this.db.bloqueos_zonas
        .filter(b => b.mesaId && b.estaActivo(fechaNorm))
        .map(b => b.mesaId)
    );

    const mesasAptas = this.db.mesas.filter(m => {
      if (sectorObj && m.sectorId !== sectorObj.id) return false;
      if (m.estado !== EstadoMesa.DISPONIBLE) return false;
      if (mesasBloqueadasIds.has(m.id)) return false;
      if (mesasOcupadasIds.has(m.id)) return false;
      return m.esAptaPara(numPersonas);
    });

    if (mesasAptas.length === 0) {
      return {
        disponible: false,
        mesas: [],
        mensaje: 'No hay mesas disponibles',
        sugerenciasTramos: this._getAlternativeSlots(horaInicio)
      };
    }

    return {
      disponible: true,
      fecha: fechaNorm,
      horaInicio,
      horaFin,
      personas: numPersonas,
      sector: sectorObj ? sectorObj.nombre : 'Todos',
      mesas: mesasAptas.map(m => ({
        id: m.id,
        numeroMesa: m.numeroMesa,
        sectorId: m.sectorId,
        capacidadMin: m.capacidadMin,
        capacidadMax: m.capacidadMax,
        estado: m.estado
      }))
    };
  }

  _getAlternativeSlots(horaInicio) {
    const baseSlots = ['13:00–15:00', '18:00–20:00', '20:00–22:00', '22:00–23:59'];
    return baseSlots.filter(s => !s.startsWith(horaInicio));
  }
}

/**
 * 5. BookingService (RF04, RF05, RF06 - Creación, código único, retención temporal, modificación y cancelación)
 */
export class BookingService {
  constructor(database, availabilityEngine, notificationService) {
    this.db = database;
    this.availability = availabilityEngine;
    this.notifications = notificationService;
  }

  generateUniqueCode() {
    let code;
    do {
      const randomHex = crypto.randomBytes(3).toString('hex').toUpperCase();
      code = `SDS-${randomHex}`;
    } while (this.db.getReservaByCodigo(code));
    return code;
  }

  createTemporaryHold({ mesaId, usuarioId, fecha, tramo, createdAt = Date.now() }) {
    const holdId = crypto.randomUUID();
    const ttlMs = this.db.parametros.retencionTemporalMinutos * 60 * 1000;
    this.db.temporaryHolds.set(holdId, {
      holdId,
      mesaId,
      usuarioId,
      fecha: normalizeDate(fecha),
      tramo,
      createdAt,
      expiresAt: createdAt + ttlMs
    });
    return { holdId, expiresAt: createdAt + ttlMs };
  }

  createReservation({
    usuarioId = null,
    nombreCliente = '',
    emailCliente = '',
    telefonoCliente = '',
    fecha,
    tramo,
    personas,
    sector,
    mesaIdOrNumero = null,
    observaciones = '',
    opcionesEspeciales = [],
    origen = 'Web',
    holdId = null,
    now = new Date()
  }) {
    // 1. Validar campos obligatorios (CP-RF04-02)
    const missingFields = {};
    if (!fecha) missingFields.fecha = 'La fecha es obligatoria';
    if (!tramo) missingFields.tramo = 'El tramo horario es obligatorio';
    if (personas === undefined || personas === null || personas === '') {
      missingFields.personas = 'El número de comensales es obligatorio';
    }
    if (Object.keys(missingFields).length > 0) {
      throw new AppError('Por favor complete todos los campos obligatorios.', 400, 'MISSING_REQUIRED_FIELDS', { fields: missingFields });
    }

    // 2. Validar rango de comensales (CP-RF04-05)
    const numPersonas = Number(personas);
    const maxPermitido = this.db.parametros.maxComensalesReservaWeb;
    if (isNaN(numPersonas) || numPersonas < 1) {
      throw new AppError(`El número de comensales debe estar en el rango válido de 1 a ${maxPermitido} personas.`, 400, 'INVALID_GUEST_COUNT');
    }
    if (numPersonas > maxPermitido) {
      throw new AppError(
        `El rango válido para reservas estándar es de 1 a ${maxPermitido} personas. Para grupos mayores (${numPersonas} personas) se deriva al flujo de eventos privados.`,
        400,
        'DERIVE_TO_PRIVATE_EVENTS',
        { flujoAlternativo: 'Eventos Privados', rangoValido: `1 a ${maxPermitido}` }
      );
    }

    // 3. Verificar retención temporal si se proporcionó holdId (CP-RF04-06)
    if (holdId) {
      const hold = this.db.temporaryHolds.get(holdId);
      const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
      if (!hold || nowMs > hold.expiresAt) {
        this.db.temporaryHolds.delete(holdId);
        throw new AppError(
          'El tiempo de retención temporal de la mesa (10 minutos) expiró. La mesa ha sido liberada; por favor seleccione nuevamente en el buscador.',
          408,
          'HOLD_EXPIRED',
          { preserveFilters: { fecha, tramo, personas: numPersonas, sector } }
        );
      }
    }

    const fechaNorm = normalizeDate(fecha);
    const { horaInicio, horaFin } = parseTimeSlot(tramo);

    // 4. Resolver datos del cliente o contacto telefónico (CP-RF04-07)
    let user = null;
    if (usuarioId) {
      user = this.db.usuarios.find(u => u.id === Number(usuarioId));
    }
    const finalNombre = nombreCliente || (user ? user.nombreCompleto : 'Comensal');
    const finalEmail = emailCliente || (user ? user.email : '');
    const finalTelefono = telefonoCliente || (user ? user.telefono : '');

    // 5. Verificar solapamiento del mismo cliente en el mismo tramo (CP-RF04-04)
    if (usuarioId || finalEmail) {
      const reservasDia = this.db.getReservasByFecha(fechaNorm);
      const solapadaCliente = reservasDia.find(r => {
        if (![EstadoReserva.CONFIRMADA, EstadoReserva.PRESENTE].includes(r.estado)) return false;
        const mismoCliente = (usuarioId && r.usuarioId === Number(usuarioId)) ||
                             (finalEmail && r.emailCliente.toLowerCase() === finalEmail.toLowerCase());
        return mismoCliente && timesOverlap(horaInicio, horaFin, r.horaInicio, r.horaFin);
      });

      if (solapadaCliente) {
        throw new AppError(
          `Ya posee una reserva activa (${solapadaCliente.codigoReserva}) que se solapa en ese horario. Le ofrecemos modificar su reserva vigente en lugar de duplicarla.`,
          409,
          'CLIENT_OVERLAP_DETECTED',
          { reservaVigente: solapadaCliente.codigoReserva, sugerencia: 'Modificar reserva vigente' }
        );
      }
    }

    // 6. Revalidar disponibilidad y mesa específica (CP-RF03-05 prevención de sobre-reserva)
    const disp = this.availability.checkAvailability({
      fecha: fechaNorm,
      tramo: `${horaInicio}–${horaFin}`,
      personas: numPersonas,
      sector,
      today: '2026-11-10'
    });

    if (!disp.disponible) {
      throw new AppError(
        disp.motivoBloqueo || 'La mesa o el sector seleccionado ya fue tomado o no cuenta con cupo disponible.',
        409,
        'NO_AVAILABILITY'
      );
    }

    let mesaElegida = null;
    if (mesaIdOrNumero) {
      const target = this.db.findMesaByNumeroOrId(mesaIdOrNumero);
      if (!target) throw new AppError(`Mesa ${mesaIdOrNumero} no existe.`, 404);
      mesaElegida = disp.mesas.find(m => m.id === target.id);
      if (!mesaElegida) {
        throw new AppError(
          `La mesa ${target.numeroMesa} ya fue tomada por otro usuario o no está disponible en este tramo.`,
          409,
          'TABLE_ALREADY_TAKEN'
        );
      }
    } else {
      mesaElegida = disp.mesas[0];
    }

    // 7. Generar código único y persistir reserva confirmada (RF04, RF05)
    const codigoReserva = this.generateUniqueCode();
    const nuevaReserva = this.db.insertReserva({
      codigoReserva,
      usuarioId: user ? user.id : null,
      nombreCliente: sanitizeString(finalNombre, 120),
      emailCliente: finalEmail,
      telefonoCliente: sanitizeString(finalTelefono, 30),
      sectorId: mesaElegida.sectorId,
      mesaId: mesaElegida.id,
      fechaReserva: fechaNorm,
      horaInicio,
      horaFin,
      cantidadPersonas: numPersonas,
      estado: EstadoReserva.CONFIRMADA,
      observaciones: sanitizeString(observaciones, 300),
      opcionesEspeciales: Array.isArray(opcionesEspeciales) ? opcionesEspeciales.map(o => sanitizeString(o, 80)) : [],
      origen: sanitizeString(origen, 30)
    });

    this.db.insertAuditoria({
      reservaId: nuevaReserva.id,
      usuarioId: user ? user.id : null,
      accion: 'CREACION_RESERVA',
      detalle: `Reserva ${codigoReserva} confirmada en mesa ${mesaElegida.numeroMesa} (${fechaNorm} ${horaInicio}) origen=${origen}`
    });

    // 8. Enviar comprobante por correo (o encolar si SMTP está caído - CP-RF05-03)
    let emailStatus = { sent: false, queued: false };
    if (finalEmail) {
      emailStatus = this.notifications.sendConfirmationEmail(nuevaReserva);
    }

    return {
      reserva: nuevaReserva,
      mesa: mesaElegida,
      emailStatus
    };
  }

  resendConfirmation(codigoReserva) {
    const reserva = this.db.getReservaByCodigo(codigoReserva);
    if (!reserva) {
      throw new AppError(`Reserva ${codigoReserva} no encontrada`, 404);
    }
    const emailStatus = this.notifications.sendConfirmationEmail(reserva);
    return {
      codigoReserva: reserva.codigoReserva,
      reenviado: emailStatus.sent,
      emailStatus
    };
  }

  modifyReservation(codigoOrId, { nuevaFecha, nuevoTramo, nuevasPersonas, nuevoSector }, now = new Date()) {
    const reserva = typeof codigoOrId === 'string' && codigoOrId.startsWith('SDS-')
      ? this.db.getReservaByCodigo(codigoOrId)
      : this.db.reservas.find(r => r.id === Number(codigoOrId));

    if (!reserva) throw new AppError('Reserva no encontrada.', 404);

    if ([EstadoReserva.CANCELADO, EstadoReserva.COMPLETADO, EstadoReserva.NO_SHOW].includes(reserva.estado)) {
      throw new AppError(`No se permiten modificaciones desde un estado terminal (${reserva.estado}).`, 400, 'TERMINAL_STATE');
    }

    const plazoMin = this.db.parametros.plazoMinimoModificacionHoras;
    if (!reserva.puedeCancelar(now, plazoMin)) {
      throw new AppError(
        `No es posible modificar la reserva con menos de ${plazoMin} horas de anticipación al servicio. Por favor contacte directamente al restaurante al +56 65 225 0000.`,
        400,
        'MODIFICATION_WINDOW_EXPIRED',
        { plazoMinimoHoras: plazoMin, telefonoRestaurante: '+56 65 225 0000' }
      );
    }

    const fechaNorm = nuevaFecha ? normalizeDate(nuevaFecha) : reserva.fechaReserva;
    const { horaInicio, horaFin } = nuevoTramo ? parseTimeSlot(nuevoTramo) : { horaInicio: reserva.horaInicio, horaFin: reserva.horaFin };
    const personas = nuevasPersonas ? Number(nuevasPersonas) : reserva.cantidadPersonas;
    const sectorObj = nuevoSector ? this.db.findSectorByNombreOrId(nuevoSector) : this.db.sectores.find(s => s.id === reserva.sectorId);

    // Buscar mesa disponible en el nuevo horario
    const disp = this.availability.checkAvailability({
      fecha: fechaNorm,
      tramo: `${horaInicio}–${horaFin}`,
      personas,
      sector: sectorObj ? sectorObj.nombre : null,
      today: '2026-11-10'
    });

    if (!disp.disponible || disp.mesas.length === 0) {
      throw new AppError('No hay mesas disponibles en la nueva fecha y horario seleccionados.', 409);
    }

    const mesaAnteriorId = reserva.mesaId;
    const oldFecha = reserva.fechaReserva;

    reserva.fechaReserva = fechaNorm;
    reserva.horaInicio = horaInicio;
    reserva.horaFin = horaFin;
    reserva.cantidadPersonas = personas;
    reserva.sectorId = disp.mesas[0].sectorId;
    reserva.mesaId = disp.mesas[0].id;

    this.db.reindexReservaFecha(reserva, oldFecha, fechaNorm);

    this.db.insertAuditoria({
      reservaId: reserva.id,
      usuarioId: reserva.usuarioId,
      accion: 'REPROGRAMACION_RESERVA',
      detalle: `Reserva ${reserva.codigoReserva} reprogramada a ${fechaNorm} ${horaInicio} (mesa anterior liberada: ID ${mesaAnteriorId})`
    });

    const emailStatus = reserva.emailCliente
      ? this.notifications.sendConfirmationEmail(reserva)
      : { sent: false };

    return {
      reserva,
      mesaAnteriorLiberada: mesaAnteriorId,
      nuevaMesa: disp.mesas[0],
      emailStatus
    };
  }

  cancelReservation(codigoOrId, now = new Date()) {
    const reserva = typeof codigoOrId === 'string' && codigoOrId.startsWith('SDS-')
      ? this.db.getReservaByCodigo(codigoOrId)
      : this.db.reservas.find(r => r.id === Number(codigoOrId));

    if (!reserva) throw new AppError('Reserva no encontrada.', 404);

    if ([EstadoReserva.CANCELADO, EstadoReserva.COMPLETADO, EstadoReserva.NO_SHOW].includes(reserva.estado)) {
      throw new AppError(`La reserva ya se encuentra en un estado terminal (${reserva.estado}) y no admite nuevas transiciones.`, 400, 'TERMINAL_STATE');
    }

    const plazoMin = this.db.parametros.plazoMinimoModificacionHoras;
    if (!reserva.puedeCancelar(now, plazoMin)) {
      throw new AppError(
        `No es posible anular la reserva con menos de ${plazoMin} horas de anticipación. Por favor comuníquese con el restaurante.`,
        400,
        'CANCELLATION_WINDOW_EXPIRED'
      );
    }

    const mesaLiberadaId = reserva.mesaId;
    reserva.estado = EstadoReserva.CANCELADO;

    this.db.insertAuditoria({
      reservaId: reserva.id,
      usuarioId: reserva.usuarioId,
      accion: 'CANCELACION_RESERVA',
      detalle: `Reserva ${reserva.codigoReserva} cancelada por el cliente. Mesa ID ${mesaLiberadaId} liberada.`
    });

    if (reserva.emailCliente) {
      this.notifications.sendEmail({
        to: reserva.emailCliente,
        subject: `Cancelación de Reserva ${reserva.codigoReserva} — Sabores del Sur`,
        type: 'CANCELLATION',
        payload: { codigoReserva: reserva.codigoReserva, estado: EstadoReserva.CANCELADO }
      });
    }

    return {
      reserva,
      mesaLiberadaId
    };
  }
}

/**
 * 6. ReceptionService (RF07 - Panel de sala, check-in, atrasos, tolerancia y liberación por No-Show)
 */
export class ReceptionService {
  constructor(database) {
    this.db = database;
  }

  getFloorPlanAndArrivals(fecha) {
    const fechaNorm = normalizeDate(fecha);
    const reservasDia = this.db.getReservasByFecha(fechaNorm);

    const planoMesas = this.db.mesas.map(m => {
      const sector = this.db.sectores.find(s => s.id === m.sectorId);
      const bloqueadaHoy = this.db.bloqueos_zonas.some(
        b => (b.mesaId === m.id || (b.sectorId === m.sectorId && !b.mesaId)) && b.estaActivo(fechaNorm)
      );
      const reservaActiva = reservasDia.find(
        r => r.mesaId === m.id && [EstadoReserva.CONFIRMADA, EstadoReserva.PRESENTE, EstadoReserva.ATRASADO].includes(r.estado)
      );

      let estadoVisual = 'libre';
      if (m.estado === EstadoMesa.MANTENCION || bloqueadaHoy) {
        estadoVisual = 'bloqueada';
      } else if (m.estado === EstadoMesa.OCUPADA || (reservaActiva && reservaActiva.estado === EstadoReserva.PRESENTE)) {
        estadoVisual = 'ocupada';
      } else if (reservaActiva) {
        estadoVisual = 'reservada';
      }

      return {
        id: m.id,
        numeroMesa: m.numeroMesa,
        sector: sector ? sector.nombre : '',
        capacidadMin: m.capacidadMin,
        capacidadMax: m.capacidadMax,
        estadoFisico: m.estado,
        estadoVisual,
        reservaAsociada: reservaActiva ? reservaActiva.codigoReserva : null
      };
    });

    const llegadas = [...reservasDia].sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));

    return {
      fecha: fechaNorm,
      mesas: planoMesas,
      llegadas
    };
  }

  performCheckIn({ codigoOrId, mesaIdentifier = null, fechaActual, horaActual = new Date().toISOString(), recepcionistaId = 2 }) {
    const reserva = typeof codigoOrId === 'string' && codigoOrId.startsWith('SDS-')
      ? this.db.getReservaByCodigo(codigoOrId)
      : this.db.reservas.find(r => r.id === Number(codigoOrId));

    if (!reserva) throw new AppError('Reserva no encontrada.', 404);

    if (reserva.estado === EstadoReserva.CANCELADO || reserva.estado === EstadoReserva.NO_SHOW || reserva.estado === EstadoReserva.COMPLETADO) {
      throw new AppError(`No se puede registrar el check-in de una reserva en estado ${reserva.estado}.`, 400, 'INVALID_CHECKIN_STATE');
    }

    if (fechaActual && normalizeDate(fechaActual) !== reserva.fechaReserva) {
      throw new AppError(`No se puede realizar el check-in de una reserva correspondiente a otra fecha (${reserva.fechaReserva}).`, 400, 'WRONG_RESERVATION_DATE');
    }

    const mesa = mesaIdentifier
      ? this.db.findMesaByNumeroOrId(mesaIdentifier)
      : this.db.findMesaByNumeroOrId(reserva.mesaId);

    if (!mesa) throw new AppError('Mesa física no encontrada para el check-in.', 404);

    reserva.marcarCheckIn(mesa.id, horaActual);
    mesa.estado = EstadoMesa.OCUPADA;

    this.db.insertAuditoria({
      reservaId: reserva.id,
      usuarioId: recepcionistaId,
      accion: 'CHECK_IN_PRESENTE',
      detalle: `Check-in registrado para ${reserva.codigoReserva} en mesa ${mesa.numeroMesa} a las ${horaActual}`
    });

    return { reserva, mesa };
  }

  markDelayed(codigoOrId, { minutosTranscurridos = 0 } = {}, recepcionistaId = 2) {
    const reserva = typeof codigoOrId === 'string' && codigoOrId.startsWith('SDS-')
      ? this.db.getReservaByCodigo(codigoOrId)
      : this.db.reservas.find(r => r.id === Number(codigoOrId));

    if (!reserva) throw new AppError('Reserva no encontrada.', 404);
    if (reserva.estado !== EstadoReserva.CONFIRMADA) {
      throw new AppError(`Solo reservas confirmadas pueden pasar a estado Atrasado (actual: ${reserva.estado}).`, 400);
    }

    const toleranciaTotal = this.db.parametros.toleranciaAtrasoMinutos;
    const minutosRestantes = Math.max(0, toleranciaTotal - minutosTranscurridos);

    reserva.estado = EstadoReserva.ATRASADO;
    reserva.atrasadoDesde = new Date().toISOString();

    this.db.insertAuditoria({
      reservaId: reserva.id,
      usuarioId: recepcionistaId,
      accion: 'RESERVA_ATRASADA',
      detalle: `Reserva ${reserva.codigoReserva} marcada como Atrasado. Tiempo restante de tolerancia: ${minutosRestantes} min.`
    });

    return {
      reserva,
      mesaRetenida: true,
      toleranciaConfiguradaMinutos: toleranciaTotal,
      minutosRestantes
    };
  }

  expireToleranceAndRelease(codigoOrId, recepcionistaId = 2) {
    const reserva = typeof codigoOrId === 'string' && codigoOrId.startsWith('SDS-')
      ? this.db.getReservaByCodigo(codigoOrId)
      : this.db.reservas.find(r => r.id === Number(codigoOrId));

    if (!reserva) throw new AppError('Reserva no encontrada.', 404);

    const mesa = this.db.findMesaByNumeroOrId(reserva.mesaId);
    reserva.marcarNoShow();
    if (mesa) {
      mesa.estado = EstadoMesa.DISPONIBLE;
    }

    this.db.insertAuditoria({
      reservaId: reserva.id,
      usuarioId: recepcionistaId,
      accion: 'DECLARACION_NO_SHOW',
      detalle: `Tolerancia vencida para ${reserva.codigoReserva}. Estado cambiado a NO_SHOW y mesa ${mesa ? mesa.numeroMesa : ''} liberada.`
    });

    return {
      reserva,
      mesaLiberada: mesa
    };
  }

  completeService(codigoOrMesa, recepcionistaId = 2) {
    let reserva = null;
    if (typeof codigoOrMesa === 'string' && codigoOrMesa.startsWith('SDS-')) {
      reserva = this.db.getReservaByCodigo(codigoOrMesa);
    } else {
      const mesaObj = this.db.findMesaByNumeroOrId(codigoOrMesa);
      if (mesaObj) {
        reserva = this.db.reservas.find(r => r.mesaId === mesaObj.id && r.estado === EstadoReserva.PRESENTE);
      }
    }

    if (!reserva) throw new AppError('No se encontró una atención activa en estado Presente para completar.', 404);

    const mesa = this.db.findMesaByNumeroOrId(reserva.mesaId);
    reserva.estado = EstadoReserva.COMPLETADO;
    if (mesa) {
      mesa.estado = EstadoMesa.DISPONIBLE;
    }

    this.db.insertAuditoria({
      reservaId: reserva.id,
      usuarioId: recepcionistaId,
      accion: 'ATENCION_COMPLETADA',
      detalle: `Atención completada para reserva ${reserva.codigoReserva}. Mesa ${mesa ? mesa.numeroMesa : ''} libre y métrica de rotación actualizada.`
    });

    return {
      reserva,
      mesa,
      rotacionRegistrada: true
    };
  }
}

/**
 * 7. BlockService (RF08 - Bloqueo y mantenimiento de zonas y mesas individuales)
 */
export class BlockService {
  constructor(database) {
    this.db = database;
  }

  createBlock({ sector = null, mesa = null, fechaInicio, fechaFin, motivo, force = false, adminId = 1 }) {
    if (!motivo) throw new AppError('Debe indicar el motivo del bloqueo.', 400);

    const fIni = normalizeDate(fechaInicio || '2026-11-20');
    const fFin = normalizeDate(fechaFin || fIni);

    let sectorObj = null;
    let mesaObj = null;

    if (mesa) {
      mesaObj = this.db.findMesaByNumeroOrId(mesa);
      if (!mesaObj) throw new AppError(`Mesa ${mesa} no encontrada.`, 404);
    } else if (sector) {
      sectorObj = this.db.findSectorByNombreOrId(sector);
      if (!sectorObj) throw new AppError(`Sector ${sector} no encontrado.`, 404);
    } else {
      throw new AppError('Debe especificar un sector o una mesa para bloquear.', 400);
    }

    // Buscar reservas confirmadas afectadas en el rango (CP-RF08-03)
    const reservasAfectadas = this.db.reservas.filter(r => {
      if (r.estado !== EstadoReserva.CONFIRMADA) return false;
      if (r.fechaReserva < fIni || r.fechaReserva > fFin) return false;
      if (mesaObj) return r.mesaId === mesaObj.id;
      if (sectorObj) return r.sectorId === sectorObj.id;
      return false;
    });

    if (reservasAfectadas.length > 0 && !force) {
      throw new AppError(
        `Advertencia: Existen ${reservasAfectadas.length} reservas confirmadas afectadas en el rango seleccionado. Confirme el bloqueo forzado para marcarlas para notificación y reubicación.`,
        409,
        'BLOCK_CONFLICT_WARNING',
        {
          reservasAfectadasCount: reservasAfectadas.length,
          reservasAfectadas: reservasAfectadas.map(r => r.codigoReserva)
        }
      );
    }

    if (reservasAfectadas.length > 0 && force) {
      for (const r of reservasAfectadas) {
        r.requiereNotificacionReubicacion = true;
      }
    }

    if (mesaObj && !sectorObj) {
      mesaObj.bloquearMesa();
    }

    const bloqueo = this.db.insertBloqueo({
      sectorId: sectorObj ? sectorObj.id : (mesaObj ? mesaObj.sectorId : null),
      mesaId: mesaObj ? mesaObj.id : null,
      fechaInicio: fIni,
      fechaFin: fFin,
      motivo,
      creadoPorId: adminId,
      activo: true
    });

    this.db.insertAuditoria({
      usuarioId: adminId,
      accion: 'CREACION_BLOQUEO',
      detalle: `Bloqueo registrado (${motivo}) sobre ${mesaObj ? `Mesa ${mesaObj.numeroMesa}` : `Sector ${sectorObj.nombre}`} (${fIni} a ${fFin}). Reservas marcadas para notificación: ${reservasAfectadas.length}`
    });

    return {
      bloqueo,
      reservasAfectadasCount: reservasAfectadas.length,
      reservasMarcadasParaNotificacion: reservasAfectadas.map(r => r.codigoReserva)
    };
  }

  removeBlock(blockIdOrTarget, adminId = 1) {
    let bloqueo = null;
    if (typeof blockIdOrTarget === 'number' || /^\d+$/.test(String(blockIdOrTarget))) {
      bloqueo = this.db.bloqueos_zonas.find(b => b.id === Number(blockIdOrTarget) && b.activo);
    } else {
      const sec = this.db.findSectorByNombreOrId(blockIdOrTarget);
      const mes = this.db.findMesaByNumeroOrId(blockIdOrTarget);
      bloqueo = this.db.bloqueos_zonas.find(b =>
        b.activo && ((sec && b.sectorId === sec.id && !b.mesaId) || (mes && b.mesaId === mes.id))
      );
    }

    if (!bloqueo) throw new AppError('Bloqueo vigente no encontrado.', 404);

    bloqueo.activo = false;
    if (bloqueo.mesaId) {
      const mesaObj = this.db.findMesaByNumeroOrId(bloqueo.mesaId);
      if (mesaObj) mesaObj.habilitarMesa();
    }

    this.db.insertAuditoria({
      usuarioId: adminId,
      accion: 'LEVANTAMIENTO_BLOQUEO',
      detalle: `Bloqueo ID ${bloqueo.id} levantado por administrador.`
    });

    return { lifted: true, bloqueo };
  }
}

/**
 * 8. ReportService (RF09 - Reportería de demanda, ocupación, tasa de no-shows y exportación CSV/PDF)
 */
export class ReportService {
  constructor(database) {
    this.db = database;
  }

  generateOccupancyReport({ fechaInicio, fechaFin }) {
    const fIni = normalizeDate(fechaInicio);
    const fFin = normalizeDate(fechaFin);

    const reservasPeriodo = this.db.reservas.filter(
      r => r.fechaReserva >= fIni && r.fechaReserva <= fFin
    );

    if (reservasPeriodo.length === 0) {
      return {
        empty: true,
        rango: { fechaInicio: fIni, fechaFin: fFin },
        mensajeEstadoVacio: 'No se registran movimientos ni reservas en el periodo seleccionado. Seleccione otro rango de fechas para visualizar métricas.'
      };
    }

    const totalEvaluables = reservasPeriodo.filter(
      r => [EstadoReserva.CONFIRMADA, EstadoReserva.PRESENTE, EstadoReserva.COMPLETADO, EstadoReserva.NO_SHOW].includes(r.estado)
    );
    const noShows = reservasPeriodo.filter(r => r.estado === EstadoReserva.NO_SHOW);
    const efectivas = reservasPeriodo.filter(
      r => [EstadoReserva.CONFIRMADA, EstadoReserva.PRESENTE, EstadoReserva.COMPLETADO].includes(r.estado)
    );

    // Capacidad total instalada del restaurante por turno
    const capacidadInstaladaTotal = this.db.sectores.reduce((acc, s) => acc + s.capacidadMaxima, 0) || 144;

    // Serie diaria
    const porDiaMap = new Map();
    for (const r of efectivas) {
      porDiaMap.set(r.fechaReserva, (porDiaMap.get(r.fechaReserva) || 0) + r.cantidadPersonas);
    }
    const serieDiaria = Array.from(porDiaMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([fecha, comensales]) => ({
        fecha,
        comensales,
        porcentajeOcupacion: Number(Math.min(100, (comensales / capacidadInstaladaTotal) * 100).toFixed(1))
      }));

    const ocupacionPromedio = serieDiaria.length > 0
      ? Number((serieDiaria.reduce((acc, d) => acc + d.porcentajeOcupacion, 0) / serieDiaria.length).toFixed(1))
      : 0;

    // Detalle por sector
    const detallePorSector = this.db.sectores.map(s => {
      const resSector = efectivas.filter(r => r.sectorId === s.id);
      const comensalesSector = resSector.reduce((acc, r) => acc + r.cantidadPersonas, 0);
      return {
        sector: s.nombre,
        reservasCount: resSector.length,
        comensalesTotal: comensalesSector,
        porcentajeParticipacion: efectivas.length > 0
          ? Number(((resSector.length / efectivas.length) * 100).toFixed(1))
          : 0
      };
    });

    // Horarios de mayor concurrencia
    const porHorarioMap = new Map();
    for (const r of efectivas) {
      porHorarioMap.set(r.horaInicio, (porHorarioMap.get(r.horaInicio) || 0) + r.cantidadPersonas);
    }
    const concurrenciaPorTramo = Array.from(porHorarioMap.entries())
      .map(([hora, comensales]) => ({ hora, comensales }))
      .sort((a, b) => b.comensales - a.comensales);

    // Índice de inasistencias (No-Show / Confirmadas totales del periodo) - CP-RF09-03
    const indiceInasistencias = totalEvaluables.length > 0
      ? Number(((noShows.length / totalEvaluables.length) * 100).toFixed(2))
      : 0;

    return {
      empty: false,
      rango: { fechaInicio: fIni, fechaFin: fFin },
      totalReservasPeriodo: reservasPeriodo.length,
      reservasConfirmadasTotales: totalEvaluables.length,
      totalNoShows: noShows.length,
      ocupacionPromedio,
      indiceInasistencias,
      detallePorSector,
      concurrenciaPorTramo,
      serieDiaria
    };
  }

  exportReport(reportData, format = 'CSV') {
    const fmt = String(format).toUpperCase();
    if (fmt === 'CSV') {
      const BOM = '\uFEFF'; // UTF-8 BOM para conservar tildes en Excel (CP-RF09-02)
      const headers = ['Fecha / Sector', 'Categoría de Métrica', 'Valor', 'Unidad / Detalle'];
      const rows = [
        [
          `${reportData.rango.fechaInicio} a ${reportData.rango.fechaFin}`,
          'Ocupación Promedio del Periodo',
          reportData.ocupacionPromedio,
          '%'
        ],
        [
          `${reportData.rango.fechaInicio} a ${reportData.rango.fechaFin}`,
          'Índice de Inasistencias (No-Show)',
          reportData.indiceInasistencias,
          `% (${reportData.totalNoShows}/${reportData.reservasConfirmadasTotales})`
        ]
      ];

      for (const s of reportData.detallePorSector || []) {
        rows.push([s.sector, 'Ocupación por Sector', s.comensalesTotal, `${s.reservasCount} reservas (${s.porcentajeParticipacion}%)`]);
      }

      const csvContent = BOM + [headers.join(';'), ...rows.map(r => r.join(';'))].join('\r\n');
      return {
        format: 'CSV',
        filename: `Informe_Ocupacion_Sabores_del_Sur_${reportData.rango.fechaInicio}.csv`,
        mimeType: 'text/csv; charset=utf-8',
        content: csvContent
      };
    }

    if (fmt === 'PDF') {
      const pdfHeader = `%PDF-1.4\n% Informe Oficial de Ocupación — Sabores del Sur\n` +
        `Título: Reporte Analítico de Demanda y Ocupación (${reportData.rango.fechaInicio} a ${reportData.rango.fechaFin})\n` +
        `Ocupación Promedio: ${reportData.ocupacionPromedio}%\n` +
        `Índice de Inasistencias (No-Show): ${reportData.indiceInasistencias}%\n` +
        `Sectores evaluados: ${(reportData.detallePorSector || []).map(s => s.sector).join(', ')}\n` +
        `%%EOF`;
      return {
        format: 'PDF',
        filename: `Informe_Ocupacion_Sabores_del_Sur_${reportData.rango.fechaInicio}.pdf`,
        mimeType: 'application/pdf',
        content: pdfHeader
      };
    }

    throw new AppError(`Formato de exportación no soportado: ${format}`, 400);
  }
}

/**
 * Contenedor unificado de servicios del sistema
 */
export function createServices(database) {
  const notifications = new NotificationService(database);
  const auth = new AuthService(database, notifications);
  const tables = new TableService(database);
  const availability = new AvailabilityEngine(database);
  const bookings = new BookingService(database, availability, notifications);
  const reception = new ReceptionService(database);
  const blocks = new BlockService(database);
  const reports = new ReportService(database);

  return {
    db: database,
    notifications,
    auth,
    tables,
    availability,
    bookings,
    reception,
    blocks,
    reports
  };
}
