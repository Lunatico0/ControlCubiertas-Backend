# TireOps: backend

API de TireOps (Node ESM, Express 4, Mongoose 8, Zod 4, JWT, Swagger, Sentry). Corre como función
serverless en Vercel (`api/index.js`). La documentación general vive en el repo raíz:
[controlCubiertas](https://github.com/Lunatico0/controlCubiertas).

## Comandos

| Comando | Qué hace |
|---------|----------|
| `npm run dev` | API con `node --watch` en `:3001` |
| `npm start` | API sin watch |
| `npm test` | Suite de jest sobre ESM. Es hermético: usa `mongodb-memory-server` y no lee ninguna base real |

## Estructura de `src/`

| Carpeta | Contenido |
|---------|-----------|
| `db/` | `controlPlane.js` (empresas y usuarios) y `tenantConnections.js` (una base por empresa sobre el mismo pool) |
| `models/` | Modelos del data plane; `models/control/` tiene `Tenant` y `User` |
| `routes/`, `controller/`, `services/` | Capas de la API (`/api/auth`, `/api/tires`, `/api/vehicles`, `/api/orders`, `/api/admin`, `/api/company`) |
| `middleware/` | Autenticación, roles, resolución del tenant, validación con Zod |
| `validators/`, `utils/` | Schemas, estados configurables, patente, `httpError`, `asyncHandler` |
| `tests/` | Suite de jest |

La conexión del tenant viaja por request (`req.db`), nunca se guarda en un singleton de servicio.

## Variables de entorno

Obligatorias: `CONTROL_PLANE_URI`, `MONGO_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`.
Opcionales (`CORS_ORIGINS`, `LOGIN_RATE_LIMIT`, `LOGIN_RATE_WINDOW_MS`, `BODY_LIMIT`, `CRON_SECRET`,
`DEMO_PURGE_SECRET`): ver la tabla del README del repo raíz. Verificar la conectividad con
`node scripts/check-env.js`.

## Scripts

`scripts/` tiene utilidades de mantenimiento (`seed-*`, `migrate-*`, `repair-*`, `sanitize-*`,
`detectar-*`, `provision-tenant.js`). **Escriben en bases reales**: leer el script entero y confirmar
contra qué tenant apunta antes de correrlo.
