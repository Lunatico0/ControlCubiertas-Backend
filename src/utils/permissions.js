// Permisos por usuario. Fuente de verdad del backend; el frontend lo espeja en
// frontend/src/constants/permissions.js (mismas claves, grupos, dependencias y plantillas).
// Si se toca uno, se toca el otro.
//
// Un usuario guarda `permissions: [String]` con estas claves. Las PLANTILLAS no son roles:
// solo sirven para pre-tildar al crear o editar un usuario, y no quedan ligadas a nadie.

export const PERMISSION_GROUPS = [
  {
    key: 'tires',
    label: 'Cubiertas',
    permissions: [
      { key: 'tires.view', label: 'Ver cubiertas y su historial' },
      { key: 'tires.create', label: 'Dar de alta cubiertas nuevas' },
      { key: 'tires.mount', label: 'Montar y desmontar cubiertas en vehículos' },
      { key: 'tires.recap', label: 'Mandar a recapar y recibir del recapado' },
      { key: 'tires.edit', label: 'Editar datos de una cubierta' },
      { key: 'tires.discard', label: 'Dar de baja (descartar)', sensitive: true },
      { key: 'tires.correct', label: 'Corregir o deshacer movimientos del historial', sensitive: true },
    ],
  },
  {
    key: 'vehicles',
    label: 'Vehículos',
    permissions: [
      { key: 'vehicles.view', label: 'Ver vehículos y su historial' },
      { key: 'vehicles.create', label: 'Crear vehículos y tipos de vehículo' },
      { key: 'vehicles.edit', label: 'Editar datos y ejes' },
      { key: 'vehicles.km', label: 'Cargar km y servicios' },
      { key: 'vehicles.kmDown', label: 'Bajar km (con motivo)', sensitive: true },
    ],
  },
  {
    key: 'receipts',
    label: 'Comprobantes',
    permissions: [
      { key: 'receipts.reprint', label: 'Reimprimir comprobantes de movimientos' },
      { key: 'receipts.list', label: 'Ver el histórico de comprobantes y exportarlo' },
      { key: 'receipts.design', label: 'Cambiar el diseño del comprobante' },
    ],
  },
  {
    key: 'reports',
    label: 'Reportes',
    permissions: [
      { key: 'reports.view', label: 'Ver resumen y reportes' },
      { key: 'reports.export', label: 'Exportar reportes a planilla (CSV)' },
    ],
  },
  {
    key: 'company',
    label: 'Empresa',
    permissions: [
      { key: 'company.view', label: 'Ver la configuración de la empresa' },
      { key: 'company.edit', label: 'Cambiar configuración: estados, patente, impresión automática', sensitive: true },
    ],
  },
  {
    key: 'users',
    label: 'Usuarios',
    permissions: [
      { key: 'users.view', label: 'Ver la lista de usuarios' },
      { key: 'users.manage', label: 'Crear, desactivar y resetear claves de usuarios' },
      { key: 'users.permissions', label: 'Gestionar usuarios y permisos (la llave)', sensitive: true },
    ],
  },
];

export const ALL_PERMISSIONS = PERMISSION_GROUPS.flatMap((g) => g.permissions.map((p) => p.key));

// La "llave": quien la tiene da y quita permisos. Siempre tiene que quedar al menos un usuario
// activo con ella.
export const KEY_PERMISSION = 'users.permissions';

// Reglas que evitan combinaciones raras: tildar la clave de la izquierda exige las de la derecha.
export const PERMISSION_REQUIRES = {
  'tires.create': ['tires.view'],
  'tires.mount': ['tires.view', 'vehicles.view'],
  'tires.recap': ['tires.view'],
  'tires.edit': ['tires.view'],
  'tires.discard': ['tires.view'],
  'tires.correct': ['tires.view'],
  'vehicles.create': ['vehicles.view'],
  'vehicles.edit': ['vehicles.view'],
  'vehicles.km': ['vehicles.view'],
  'vehicles.kmDown': ['vehicles.view', 'vehicles.km'],
  'reports.export': ['reports.view'],
  'company.edit': ['company.view'],
  'users.manage': ['users.view'],
  'users.permissions': ['users.view', 'users.manage'],
};

// Plantillas: lista fija en código. Solo pre-tildan; cambiar una nunca toca a usuarios existentes.
export const PERMISSION_TEMPLATES = [
  {
    key: 'operario',
    label: 'Operario de taller',
    permissions: [
      'tires.view', 'tires.create', 'tires.mount', 'tires.recap', 'tires.edit',
      'vehicles.view', 'vehicles.km',
      'receipts.reprint',
    ],
  },
  {
    key: 'encargado',
    label: 'Encargado',
    permissions: [
      'tires.view', 'tires.create', 'tires.mount', 'tires.recap', 'tires.edit', 'tires.discard', 'tires.correct',
      'vehicles.view', 'vehicles.create', 'vehicles.edit', 'vehicles.km', 'vehicles.kmDown',
      'receipts.reprint', 'receipts.list',
      'reports.view', 'reports.export',
    ],
  },
  { key: 'administracion', label: 'Administración', permissions: [...ALL_PERMISSIONS] },
  { key: 'ninguno', label: 'Sin nada', permissions: [] },
];

// Lo que cada rol viejo podía hacer el día del cambio. La migración copia esto, así nadie gana
// ni pierde nada. NO es la plantilla "Operario de taller": el operario de hoy también descarta,
// corrige y crea vehículos.
export const LEGACY_ROLE_PERMISSIONS = {
  'tenant-admin': [...ALL_PERMISSIONS],
  operator: [
    'tires.view', 'tires.create', 'tires.mount', 'tires.recap', 'tires.edit', 'tires.discard', 'tires.correct',
    'vehicles.view', 'vehicles.create', 'vehicles.edit', 'vehicles.km',
    'receipts.reprint',
  ],
};

const ORDEN = new Map(ALL_PERMISSIONS.map((k, i) => [k, i]));
const ordenar = (lista) => [...lista].sort((a, b) => ORDEN.get(a) - ORDEN.get(b));

export const isPermission = (key) => ORDEN.has(key);

// Permisos efectivos de un usuario. Un documento viejo sin `permissions` (todavía no migrado)
// se resuelve por su rol, igual que la migración: así nadie queda sin acceso entre el deploy y
// el script. Un array (aunque sea vacío) es la verdad.
export function effectivePermissions(user) {
  if (Array.isArray(user?.permissions)) return ordenar(user.permissions.filter(isPermission));
  return ordenar(LEGACY_ROLE_PERMISSIONS[user?.role] ?? LEGACY_ROLE_PERMISSIONS.operator);
}

// Rol "calculado" para los clientes viejos que todavía leen `role`: la llave decide.
export const roleFromPermissions = (permissions) => (permissions.includes(KEY_PERMISSION) ? 'tenant-admin' : 'operator');

// Valida un set de permisos. Devuelve { ok, error, permissions } con las claves sin duplicar y
// en el orden del catálogo. Falla con clave desconocida o dependencia faltante.
export function validatePermissionSet(list) {
  if (!Array.isArray(list)) return { ok: false, error: 'permissions debe ser una lista' };
  const unknown = list.filter((k) => !isPermission(k));
  if (unknown.length) return { ok: false, error: `Permiso desconocido: ${unknown[0]}` };
  const set = new Set(list);
  for (const key of set) {
    const missing = (PERMISSION_REQUIRES[key] ?? []).find((req) => !set.has(req));
    if (missing) {
      return { ok: false, error: `El permiso ${key} exige también ${missing}` };
    }
  }
  return { ok: true, permissions: ordenar(set) };
}

export const permissionLabel = (key) =>
  PERMISSION_GROUPS.flatMap((g) => g.permissions).find((p) => p.key === key)?.label ?? key;
