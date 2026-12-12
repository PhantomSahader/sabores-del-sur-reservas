/**
 * Capa de Persistencia Relacional con Almacenamiento en Disco e Índices en Memoria
 * Basado en el Capítulo 07 (Modelo Entidad-Relación DER) y Evaluación 4 (Persistencia de datos)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RoleName,
  EstadoMesa,
  EstadoReserva,
  Usuario,
  Sector,
  Mesa,
  Reserva,
  BloqueoZona,
  HistorialAuditoria,
  hashPassword
} from '../domain/models.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_DB_PATH = path.join(__dirname, '..', '..', 'data', 'sabores_del_sur.db.json');

export class RelationalDatabase {
  constructor({ storagePath = null } = {}) {
    this.storagePath = storagePath;
    this.reset(false);
  }

  reset(persist = true) {
    this.counters = {
      usuarios: 1,
      sectores: 1,
      mesas: 1,
      reservas: 1,
      bloqueos_zonas: 1,
      historial_auditoria: 1
    };

    // Tablas relacionales (DER Capítulo 07)
    this.roles = [
      { id: 1, nombre: RoleName.ADMINISTRADOR },
      { id: 2, nombre: RoleName.RECEPCIONISTA },
      { id: 3, nombre: RoleName.CLIENTE }
    ];
    this.usuarios = [];
    this.sectores = [];
    this.mesas = [];
    this.reservas = [];
    this.bloqueos_zonas = [];
    this.historial_auditoria = [];

    // Tokens de recuperación de contraseña (vigencia 30 min, un solo uso - RF01)
    this.recoveryTokens = new Map();

    // Retenciones temporales de mesas en curso (10 minutos - CP-RF04-06)
    this.temporaryHolds = new Map();

    // Cola de correos y bandeja de enviados (RF05)
    this.smtpOnline = true;
    this.sentEmails = [];
    this.emailRetryQueue = [];

    // Parámetros configurables sin redesplegar (Apartado 2.4, RF06, RF07)
    this.parametros = {
      plazoMinimoModificacionHoras: 2,
      toleranciaAtrasoMinutos: 15,
      retencionTemporalMinutos: 10,
      maxComensalesReservaWeb: 20
    };

    // Índices B-Tree / Hash para consultas de alta velocidad (RNF02 - 200.000 registros)
    this.indexReservaPorFecha = new Map();
    this.indexReservaPorCodigo = new Map();

    if (persist) this.save();
  }

  /**
   * Persiste de forma atómica el estado relacional completo en disco (JSON estructurado)
   */
  save() {
    if (!this.storagePath) return false;
    const dir = path.dirname(this.storagePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const snapshot = {
      version: '1.2.0',
      updatedAt: new Date().toISOString(),
      counters: this.counters,
      roles: this.roles,
      parametros: this.parametros,
      usuarios: this.usuarios,
      sectores: this.sectores,
      mesas: this.mesas,
      reservas: this.reservas,
      bloqueos_zonas: this.bloqueos_zonas,
      historial_auditoria: this.historial_auditoria
    };

    const tempPath = `${this.storagePath}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(snapshot, null, 2), 'utf8');
    fs.renameSync(tempPath, this.storagePath);
    return true;
  }

  /**
   * Hidrata las tablas relacionales y reconstruye los índices desde disco
   */
  loadFromDisk() {
    if (!this.storagePath || !fs.existsSync(this.storagePath)) return false;
    const raw = fs.readFileSync(this.storagePath, 'utf8');
    const data = JSON.parse(raw);

    this.reset(false);
    this.counters = { ...this.counters, ...(data.counters || {}) };
    if (data.parametros) this.parametros = { ...this.parametros, ...data.parametros };

    this.usuarios = (data.usuarios || []).map(u => new Usuario(u));
    this.sectores = (data.sectores || []).map(s => new Sector(s));
    this.mesas = (data.mesas || []).map(m => new Mesa(m));
    this.reservas = (data.reservas || []).map(r => {
      const res = new Reserva(r);
      this._indexReserva(res);
      return res;
    });
    this.bloqueos_zonas = (data.bloqueos_zonas || []).map(b => new BloqueoZona(b));
    this.historial_auditoria = (data.historial_auditoria || []).map(h => new HistorialAuditoria(h));

    return true;
  }

  /**
   * Inicializa desde disco si existe el archivo, o crea datos semilla y guarda en disco
   */
  initOrSeed() {
    if (this.loadFromDisk()) {
      return this;
    }
    this.seedDefaultData();
    this.save();
    return this;
  }

  seedDefaultData() {
    this.reset(false);

    const defaultPwdHash = hashPassword('Usuario@_123');

    // 1. Tres cuentas activas, una por cada rol (CP-RF01-06)
    this.insertUsuario({
      nombreCompleto: 'Administrador General',
      email: 'admin@qa.cl',
      passwordHash: defaultPwdHash,
      telefono: '+56 9 1000 0001',
      rol: RoleName.ADMINISTRADOR
    }, false);

    this.insertUsuario({
      nombreCompleto: 'Recepcionista Turno',
      email: 'recepcion@qa.cl',
      passwordHash: defaultPwdHash,
      telefono: '+56 9 1000 0002',
      rol: RoleName.RECEPCIONISTA
    }, false);

    this.insertUsuario({
      nombreCompleto: 'Cliente Prueba QA',
      email: 'cliente@qa.cl',
      passwordHash: defaultPwdHash,
      telefono: '+56 9 1000 0003',
      rol: RoleName.CLIENTE
    }, false);

    // 2. Cuatro sectores oficiales (RF02 / RF03)
    const salonGeneral = this.insertSector({ nombre: 'Salón general', capacidadMaxima: 40 }, false);
    const zonaFamiliar = this.insertSector({ nombre: 'Familiar', capacidadMaxima: 30 }, false);
    const terraza = this.insertSector({ nombre: 'Terraza', capacidadMaxima: 24 }, false);
    const eventos = this.insertSector({ nombre: 'Eventos', capacidadMaxima: 50 }, false);

    // 3. Catálogo de mesas inicial (14 mesas distribuidas en los 4 sectores)
    this.insertMesa({ sectorId: salonGeneral.id, numeroMesa: 'M-01', capacidadMin: 2, capacidadMax: 2 }, false);
    this.insertMesa({ sectorId: salonGeneral.id, numeroMesa: 'M-02', capacidadMin: 2, capacidadMax: 4 }, false);
    this.insertMesa({ sectorId: salonGeneral.id, numeroMesa: 'M-03', capacidadMin: 4, capacidadMax: 6 }, false);
    this.insertMesa({ sectorId: salonGeneral.id, numeroMesa: 'M-05', capacidadMin: 2, capacidadMax: 4 }, false);

    this.insertMesa({ sectorId: zonaFamiliar.id, numeroMesa: 'M-06', capacidadMin: 4, capacidadMax: 8 }, false);
    this.insertMesa({ sectorId: zonaFamiliar.id, numeroMesa: 'M-10', capacidadMin: 6, capacidadMax: 10 }, false);

    this.insertMesa({ sectorId: terraza.id, numeroMesa: 'M-07', capacidadMin: 2, capacidadMax: 4 }, false);
    this.insertMesa({ sectorId: terraza.id, numeroMesa: 'M-08', capacidadMin: 2, capacidadMax: 4 }, false);
    this.insertMesa({ sectorId: terraza.id, numeroMesa: 'M-09', capacidadMin: 4, capacidadMax: 6 }, false);
    this.insertMesa({ sectorId: terraza.id, numeroMesa: 'M-12', capacidadMin: 2, capacidadMax: 4 }, false);
    this.insertMesa({ sectorId: terraza.id, numeroMesa: 'M-14', capacidadMin: 4, capacidadMax: 8 }, false);
    this.insertMesa({ sectorId: terraza.id, numeroMesa: 'M-15', capacidadMin: 4, capacidadMax: 8 }, false);

    this.insertMesa({ sectorId: eventos.id, numeroMesa: 'M-16', capacidadMin: 8, capacidadMax: 16 }, false);
    this.insertMesa({ sectorId: eventos.id, numeroMesa: 'M-17', capacidadMin: 10, capacidadMax: 20 }, false);

    this.save();
    return this;
  }

  insertUsuario(data, persist = true) {
    const user = new Usuario({
      id: this.counters.usuarios++,
      ...data
    });
    this.usuarios.push(user);
    if (persist) this.save();
    return user;
  }

  insertSector(data, persist = true) {
    const sector = new Sector({
      id: this.counters.sectores++,
      ...data
    });
    this.sectores.push(sector);
    if (persist) this.save();
    return sector;
  }

  insertMesa(data, persist = true) {
    const mesa = new Mesa({
      id: this.counters.mesas++,
      ...data
    });
    this.mesas.push(mesa);
    if (persist) this.save();
    return mesa;
  }

  insertReserva(data, persist = true) {
    const reserva = new Reserva({
      id: this.counters.reservas++,
      ...data
    });
    this.reservas.push(reserva);
    this._indexReserva(reserva);
    if (persist) this.save();
    return reserva;
  }

  _indexReserva(reserva) {
    if (!this.indexReservaPorFecha.has(reserva.fechaReserva)) {
      this.indexReservaPorFecha.set(reserva.fechaReserva, new Set());
    }
    this.indexReservaPorFecha.get(reserva.fechaReserva).add(reserva);
    if (reserva.codigoReserva) {
      this.indexReservaPorCodigo.set(reserva.codigoReserva, reserva);
    }
  }

  reindexReservaFecha(reserva, oldFecha, newFecha) {
    if (oldFecha && this.indexReservaPorFecha.has(oldFecha)) {
      this.indexReservaPorFecha.get(oldFecha).delete(reserva);
    }
    if (!this.indexReservaPorFecha.has(newFecha)) {
      this.indexReservaPorFecha.set(newFecha, new Set());
    }
    this.indexReservaPorFecha.get(newFecha).add(reserva);
  }

  getReservasByFecha(fecha) {
    const set = this.indexReservaPorFecha.get(fecha);
    return set ? Array.from(set) : [];
  }

  getReservaByCodigo(codigo) {
    return this.indexReservaPorCodigo.get(codigo) || null;
  }

  insertBloqueo(data, persist = true) {
    const bloqueo = new BloqueoZona({
      id: this.counters.bloqueos_zonas++,
      ...data
    });
    this.bloqueos_zonas.push(bloqueo);
    if (persist) this.save();
    return bloqueo;
  }

  insertAuditoria({ reservaId = null, usuarioId = null, accion, detalle, fecha }, persist = true) {
    const log = new HistorialAuditoria({
      id: this.counters.historial_auditoria++,
      reservaId,
      usuarioId,
      accion,
      detalle,
      fecha
    });
    this.historial_auditoria.push(log);
    if (persist) this.save();
    return log;
  }

  findSectorByNombreOrId(sectorInput) {
    if (!sectorInput) return null;
    if (typeof sectorInput === 'number' || /^\d+$/.test(String(sectorInput))) {
      return this.sectores.find(s => s.id === Number(sectorInput)) || null;
    }
    const norm = String(sectorInput).toLowerCase().trim();
    return this.sectores.find(s => s.nombre.toLowerCase() === norm) || null;
  }

  findMesaByNumeroOrId(mesaInput) {
    if (!mesaInput) return null;
    if (typeof mesaInput === 'number' || /^\d+$/.test(String(mesaInput))) {
      return this.mesas.find(m => m.id === Number(mesaInput)) || null;
    }
    const norm = String(mesaInput).toUpperCase().trim();
    return this.mesas.find(m => m.numeroMesa.toUpperCase() === norm) || null;
  }
}

// Instancia por defecto del servidor con persistencia real en disco
export const db = new RelationalDatabase({ storagePath: DEFAULT_DB_PATH }).initOrSeed();
