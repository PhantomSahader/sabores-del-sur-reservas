/**
 * Modelo de Dominio — Sabores del Sur
 * Basado en el Capítulo 06 (Diagrama de Clases del Dominio) y Capítulo 07 (DER Relacional)
 */
import crypto from 'node:crypto';

export const RoleName = Object.freeze({
  ADMINISTRADOR: 'ADMINISTRADOR',
  RECEPCIONISTA: 'RECEPCIONISTA',
  CLIENTE: 'CLIENTE'
});

export const EstadoMesa = Object.freeze({
  DISPONIBLE: 'DISPONIBLE',
  OCUPADA: 'OCUPADA',
  MANTENCION: 'MANTENCION',
  INACTIVA: 'INACTIVA'
});

export const EstadoReserva = Object.freeze({
  PENDIENTE: 'PENDIENTE',
  CONFIRMADA: 'CONFIRMADA',
  PRESENTE: 'PRESENTE',
  ATRASADO: 'ATRASADO',
  COMPLETADO: 'COMPLETADO',
  CANCELADO: 'CANCELADO',
  NO_SHOW: 'NO_SHOW'
});

/**
 * Simulación de hashing seguro estilo Argon2 / bcrypt usando scrypt con salt aleatorio
 * Cumple RNF01 (ninguna contraseña en texto plano ni hash reversible)
 */
export function hashPassword(plainPassword) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plainPassword, salt, 64).toString('hex');
  return `$argon2id$v=19$m=65536,t=3,p=4$${salt}$${derived}`;
}

export function verifyPassword(plainPassword, storedHash) {
  if (!storedHash || !storedHash.startsWith('$argon2id$')) return false;
  const parts = storedHash.split('$');
  const salt = parts[4];
  const originalDerived = parts[5];
  if (!salt || !originalDerived) return false;
  const derived = crypto.scryptSync(plainPassword, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(originalDerived, 'hex'), Buffer.from(derived, 'hex'));
}

export class Usuario {
  constructor({ id, nombreCompleto, email, passwordHash, telefono = '', rol = RoleName.CLIENTE, activo = true }) {
    this.id = id;
    this.nombreCompleto = nombreCompleto;
    this.email = email.toLowerCase().trim();
    this.passwordHash = passwordHash;
    this.telefono = telefono;
    this.rol = rol;
    this.activo = activo;
  }

  validarPassword(pwd) {
    return verifyPassword(pwd, this.passwordHash);
  }

  cambiarRol(nuevoRol) {
    if (!Object.values(RoleName).includes(nuevoRol)) {
      throw new Error(`Rol inválido: ${nuevoRol}`);
    }
    this.rol = nuevoRol;
  }
}

export class Sector {
  constructor({ id, nombre, capacidadMaxima, activo = true }) {
    this.id = id;
    this.nombre = nombre;
    this.capacidadMaxima = Number(capacidadMaxima);
    this.activo = activo;
  }

  calcularAforoActual(reservasActivasEnTramo) {
    return reservasActivasEnTramo.reduce((acc, r) => acc + Number(r.cantidadPersonas), 0);
  }
}

export class Mesa {
  constructor({ id, sectorId, numeroMesa, capacidadMin, capacidadMax, estado = EstadoMesa.DISPONIBLE }) {
    this.id = id;
    this.sectorId = Number(sectorId);
    this.numeroMesa = numeroMesa.trim();
    this.capacidadMin = Number(capacidadMin);
    this.capacidadMax = Number(capacidadMax);
    this.estado = estado;
  }

  esAptaPara(personas) {
    const n = Number(personas);
    return (
      this.estado === EstadoMesa.DISPONIBLE &&
      n >= this.capacidadMin &&
      n <= this.capacidadMax
    );
  }

  bloquearMesa() {
    this.estado = EstadoMesa.MANTENCION;
  }

  habilitarMesa() {
    this.estado = EstadoMesa.DISPONIBLE;
  }
}

export class Reserva {
  constructor({
    id,
    codigoReserva,
    usuarioId,
    nombreCliente = '',
    emailCliente = '',
    telefonoCliente = '',
    sectorId,
    mesaId,
    fechaReserva, // YYYY-MM-DD
    horaInicio,   // HH:MM
    horaFin,      // HH:MM
    cantidadPersonas,
    estado = EstadoReserva.CONFIRMADA,
    observaciones = '',
    opcionesEspeciales = [],
    origen = 'Web',
    comprobanteEnviado = false,
    horaLlegadaReal = null,
    atrasadoDesde = null,
    requiereNotificacionReubicacion = false
  }) {
    this.id = id;
    this.codigoReserva = codigoReserva;
    this.usuarioId = usuarioId;
    this.nombreCliente = nombreCliente;
    this.emailCliente = emailCliente;
    this.telefonoCliente = telefonoCliente;
    this.sectorId = Number(sectorId);
    this.mesaId = mesaId ? Number(mesaId) : null;
    this.fechaReserva = fechaReserva;
    this.horaInicio = horaInicio;
    this.horaFin = horaFin || Reserva.calcularHoraFinDefault(horaInicio);
    this.cantidadPersonas = Number(cantidadPersonas);
    this.estado = estado;
    this.observaciones = observaciones;
    this.opcionesEspeciales = Array.isArray(opcionesEspeciales) ? opcionesEspeciales : [];
    this.origen = origen;
    this.comprobanteEnviado = Boolean(comprobanteEnviado);
    this.horaLlegadaReal = horaLlegadaReal;
    this.atrasadoDesde = atrasadoDesde;
    this.requiereNotificacionReubicacion = Boolean(requiereNotificacionReubicacion);
  }

  static calcularHoraFinDefault(horaInicio) {
    if (!horaInicio) return '22:00';
    const [h, m] = horaInicio.split(':').map(Number);
    const endH = Math.min(23, h + 2);
    return `${String(endH).padStart(2, '0')}:${String(m || 0).padStart(2, '0')}`;
  }

  confirmar() {
    this.estado = EstadoReserva.CONFIRMADA;
  }

  marcarCheckIn(mesaId, horaActual = new Date().toISOString()) {
    this.estado = EstadoReserva.PRESENTE;
    if (mesaId) this.mesaId = Number(mesaId);
    this.horaLlegadaReal = horaActual;
  }

  marcarNoShow() {
    this.estado = EstadoReserva.NO_SHOW;
  }

  /**
   * Evalúa si la reserva puede cancelarse o reprogramarse según el plazo mínimo en horas
   * @param {Date|string} ahora Fecha/hora actual
   * @param {number} minHoras Plazo mínimo configurable (por defecto 2 horas)
   */
  puedeCancelar(ahora, minHoras = 2) {
    if (this.estado === EstadoReserva.CANCELADO || this.estado === EstadoReserva.COMPLETADO || this.estado === EstadoReserva.NO_SHOW) {
      return false;
    }
    const fechaHoraServicio = new Date(`${this.fechaReserva}T${this.horaInicio}:00`);
    const fechaAhora = ahora instanceof Date ? ahora : new Date(ahora);
    const diffHoras = (fechaHoraServicio.getTime() - fechaAhora.getTime()) / (1000 * 60 * 60);
    return diffHoras >= minHoras;
  }
}

export class BloqueoZona {
  constructor({ id, sectorId = null, mesaId = null, fechaInicio, fechaFin, motivo, creadoPorId, activo = true }) {
    this.id = id;
    this.sectorId = sectorId ? Number(sectorId) : null;
    this.mesaId = mesaId ? Number(mesaId) : null;
    this.fechaInicio = fechaInicio; // YYYY-MM-DD o ISO
    this.fechaFin = fechaFin;       // YYYY-MM-DD o ISO
    this.motivo = motivo;
    this.creadoPorId = creadoPorId;
    this.activo = activo;
  }

  estaActivo(fechaConsulta) {
    if (!this.activo) return false;
    const f = fechaConsulta.slice(0, 10);
    const ini = this.fechaInicio.slice(0, 10);
    const fin = this.fechaFin.slice(0, 10);
    return f >= ini && f <= fin;
  }
}

export class HistorialAuditoria {
  constructor({ id, reservaId = null, usuarioId = null, accion, detalle, fecha = new Date().toISOString() }) {
    this.id = id;
    this.reservaId = reservaId;
    this.usuarioId = usuarioId;
    this.accion = accion;
    this.detalle = detalle;
    this.fecha = fecha;
  }
}
