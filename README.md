# Sabores del Sur — Sistema de Gestión de Reservas y Mesas

> **Evaluación 4: Desarrollo de Prototipo y Diseño de Arquitectura de Software**  
> **Asignatura:** Ingeniería de Software · **Carrera:** Analista Programador (INACAP)  
> **Equipo:** Vicente Flores · Rodrigo Gallardo · Joaquín Soto  
> **Docente:** Eric Bailey Revoledo · **Versión:** 1.2.0

---

## 1. Descripción del Proyecto
Plataforma web cliente-servidor con arquitectura en capas (**N-Tier**) que digitaliza el ciclo completo de reservas gastronómicas del restaurante **Sabores del Sur**: consulta de disponibilidad en tiempo real con reglas de aforo horario, creación y autogestión de reservas con código alfanumérico único (`SDS-XXXXXX`), control presencial de sala (*check-in*, atrasos, tolerancia y liberación por *no-show*), bloqueo preventivo de sectores/mesas y reportería gerencial exportable a CSV y PDF.

---

## 2. Estructura del Repositorio

```text
sabores-del-sur/
├── docs/
│   ├── arquitectura/
│   │   └── Documento_Arquitectura_Sabores_del_Sur.pdf   # Entregable principal Eva 4
│   └── entregas-anteriores/
│       ├── eva1-ers/                                     # ERS IEEE 830 v1.2.0
│       ├── eva2-diseno/                                  # Documentación de Diseño y UML
│       └── eva3-pruebas/                                 # Planilla de 57 Casos de Prueba
├── evidencias/                                           # Capturas del prototipo funcionando
├── data/
│   └── sabores_del_sur.db.json                           # Persistencia relacional en disco
├── src/
│   ├── domain/models.js                                  # Entidades UML y hashing Argon2id/scrypt
│   ├── persistence/database.js                           # Persistencia en disco + índices B-Tree/Hash
│   ├── security/owasp.js                                 # Controles OWASP (JWT HS256, XSS, Rate Limit)
│   ├── services/services.js                              # 8 servicios de lógica de negocio (RF01–RF09)
│   ├── public/index.html                                 # Frontend SPA responsivo (Tailwind CSS)
│   └── server.js                                         # Gateway HTTP, RBAC y API REST
├── tests/
│   ├── sabores-del-sur.test.js                           # 57 pruebas trazadas al ERS v1.2.0
│   └── security-persistence.test.js                      # 5 pruebas OWASP Top 10 y persistencia en disco
├── scripts/
│   └── generate-planilla.js                              # Generador de planillas CSV / Excel
└── package.json
```

---

## 3. Ejecución Rápida (Requisitos: Node.js v20+)

No requiere instalación de dependencias externas (`zero-dependency` sobre APIs nativas de Node.js).

```powershell
# 1. Ejecutar la suite completa de 62 pruebas (57 ERS + 5 Seguridad OWASP/Persistencia)
npm test

# 2. Ejecutar pruebas con reporte de cobertura de código
npm run test:coverage

# 3. Levantar el prototipo funcional (http://localhost:4000)
npm start
```

### Cuentas de Prueba Precargadas (`Usuario@_123`)
| Rol | Correo | Vista Inicial |
| :--- | :--- | :--- |
| **Cliente** | `cliente@qa.cl` | Mis reservas y Buscador de disponibilidad |
| **Recepcionista** | `recepcion@qa.cl` | Panel de sala (Check-in, Atraso, No-Show) |
| **Administrador** | `admin@qa.cl` | Dashboard gerencial, Mesas, Bloqueos, Reportes y Auditoría |

---

## 4. Medidas de Seguridad Implementadas (OWASP Top 10 + Leyes 19.628 y 21.459)
- **A01 Broken Access Control:** Autenticación mediante tokens **JWT firmados con HMAC-SHA256 (`HS256`)** y expiración + middleware **RBAC** estricto en rutas `/api/admin/*` y `/api/reception/*` con respuesta `403 Forbidden` y registro en bitácora.
- **A02 Cryptographic Failures:** Contraseñas almacenadas con **salt aleatorio de 16 bytes + derivación scrypt/Argon2id** y comparación en tiempo constante (`crypto.timingSafeEqual`).
- **A03 Injection (XSS / Datos):** Sanitización de cadenas de entrada (`sanitizeString`), escape HTML en interfaz y validación estricta de formatos (correo, fecha, rangos numéricos).
- **A04 / A07 Rate Limiting y Fuerza Bruta:** Limitador de tasa por ventana deslizante (`RateLimiter`) con respuesta `429 Too Many Requests` y cabecera `Retry-After`; política de contraseñas robustas y tokens de recuperación de un solo uso (30 min).
- **A05 Security Misconfiguration:** Cabeceras de endurecimiento (`Strict-Transport-Security`, `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`), límite de cuerpo de 1 MB (`413`) y manejo de errores sin exposición de *stack traces*.
- **A09 Security Logging:** Registro de auditoría persistente (`historial_auditoria`) de accesos denegados (`403`), intentos fallidos de login, bloqueos `429` y mutaciones críticas del negocio.
