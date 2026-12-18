import crypto from 'node:crypto';
import { getControlModels } from '../db/controlPlane.js';
import { hashPassword, bumpTokenVersion } from './auth.service.js';
import { httpError } from '../utils/httpError.js';
import {
  ALL_PERMISSIONS,
  KEY_PERMISSION,
  LEGACY_ROLE_PERMISSIONS,
  PERMISSION_TEMPLATES,
  effectivePermissions,
  roleFromPermissions,
  validatePermissionSet,
} from '../utils/permissions.js';

// Gestión de usuarios del tenant (control plane). Toda operación está scopeada al
// tenantId del usuario autenticado: NUNCA se puede leer ni tocar usuarios de otro tenant.
//
// Las 4 reglas de "la llave" (users.permissions):
//   1. Siempre queda al menos un usuario ACTIVO con la llave.
//   2. Nadie se quita la llave a sí mismo.
//   3. No se puede dar un permiso que uno no tiene (quitar sí se puede).
//   4. El set tiene que ser consistente (claves conocidas y dependencias completas).
// Dar o cambiar permisos (o el campo legacy role) exige tener la llave; el resto de la gestión
// (crear, desactivar, resetear clave, nombre) alcanza con users.manage, que valida la ruta.
const PUBLIC = '-passwordHash -recoveryCodeHash';

export const MENSAJE_ULTIMA_LLAVE = 'Tiene que quedar al menos una persona que pueda dar permisos';
export const MENSAJE_AUTO_LLAVE = 'No podés quitarte a vos mismo la llave de gestionar usuarios y permisos';

const PLANTILLA_OPERARIO = PERMISSION_TEMPLATES.find((t) => t.key === 'operario').permissions;

const forbidden = (message) => httpError(message, 403, undefined, 'FORBIDDEN');

// Documento público: permisos efectivos (un doc viejo sin el campo se resuelve por su rol) y
// role calculado, que es lo que siguen leyendo los clientes viejos.
function publico(doc) {
  const u = typeof doc.toObject === 'function' ? doc.toObject() : doc;
  const permissions = effectivePermissions(u);
  return { ...u, permissions, role: roleFromPermissions(permissions) };
}

// El campo legacy role se traduce a un set de permisos: tenant-admin => todos, operator => lo
// que el operador de siempre podía hacer.
const desdeRolLegacy = (role) => [...(role === 'tenant-admin' ? ALL_PERMISSIONS : LEGACY_ROLE_PERMISSIONS.operator)];

function exigirLlave(actor) {
  if (!actor?.permissions?.includes(KEY_PERMISSION)) {
    throw forbidden('Para dar o cambiar permisos necesitás la llave de gestionar usuarios y permisos');
  }
}

// Quien gestiona usuarios pero no tiene la llave no puede resetear ni desactivar a quien SI la
// tiene: resetearle la clave equivale a entrar como esa persona y quedarse con sus permisos.
function exigirLlaveSiEsPoseedor(actor, user) {
  if (effectivePermissions(user).includes(KEY_PERMISSION) && !actor?.permissions?.includes(KEY_PERMISSION)) {
    throw forbidden('Solo quien tiene la llave de gestionar usuarios y permisos puede hacer esto con esa persona');
  }
}

// Regla 3: cada permiso que se AGREGA tiene que estar entre los del actor.
function exigirQueLosTiene(actor, agregados) {
  const falta = agregados.find((k) => !actor.permissions.includes(k));
  if (falta) throw forbidden(`No tenés el permiso ${falta}, así que no podés dárselo a otra persona`);
}

// Resuelve el set pedido (permissions manda sobre role legacy) y aplica la regla 4.
function resolverSet({ permissions, role }) {
  const pedido = permissions ?? desdeRolLegacy(role);
  const v = validatePermissionSet(pedido);
  if (!v.ok) throw httpError(v.error, 400, 'permissions');
  return v.permissions;
}

// Usuarios ACTIVOS del tenant con la llave, contando los docs viejos por su rol.
async function poseedoresActivos(User, tenantId) {
  const activos = await User.find({ tenantId, status: 'active' }).select('role permissions').lean();
  return activos.filter((u) => effectivePermissions(u).includes(KEY_PERMISSION));
}

// En un tenant demo efímero los usuarios NO viven en el clon sino en la plantilla (el login clona
// config y datos, no usuarios): sin este caso la pantalla Usuarios salía vacía. El visitante
// ve solo su propia cuenta, nunca las de la plantilla.
export async function listUsers(tenantId, actorUserId) {
  const { User, Tenant } = getControlModels();
  const tenant = actorUserId ? await Tenant.findById(tenantId).select('demoOf').lean() : null;
  const filtro = tenant?.demoOf ? { _id: actorUserId } : { tenantId };
  const users = await User.find(filtro).select(PUBLIC).sort({ createdAt: 1 }).lean();
  return users.map(publico);
}

export async function createUser(tenantId, actor, { email, name, role, permissions } = {}) {
  const { User } = getControlModels();
  const normalized = email.toLowerCase().trim();
  if (await User.findOne({ email: normalized })) {
    throw httpError('El email ya está registrado', 400);
  }

  let set;
  if (permissions !== undefined || role !== undefined) {
    exigirLlave(actor);
    set = resolverSet({ permissions, role });
    exigirQueLosTiene(actor, set);
  } else {
    // Sin nada: plantilla operario, recortada a lo que el actor puede dar. El recorte de un
    // set válido sigue siendo válido (si una clave queda, sus dependencias también están).
    set = PLANTILLA_OPERARIO.filter((k) => actor.permissions.includes(k));
  }

  const tempPassword = crypto.randomBytes(6).toString('hex');
  const created = await User.create({
    email: normalized,
    name,
    role: roleFromPermissions(set),
    permissions: set,
    tenantId,
    passwordHash: await hashPassword(tempPassword),
    mustChangePassword: true,
  });
  const user = await User.findById(created._id).select(PUBLIC).lean();
  return { user: publico(user), tempPassword };
}

export async function setUserStatus(tenantId, userId, status, actor) {
  const { User } = getControlModels();
  const user = await User.findOne({ _id: userId, tenantId });
  if (!user) throw httpError('Usuario no encontrado', 400);
  exigirLlaveSiEsPoseedor(actor, user);

  // Regla 1: no dejar al tenant sin nadie activo con la llave.
  if (status === 'inactive' && user.status === 'active' && effectivePermissions(user).includes(KEY_PERMISSION)) {
    const otros = (await poseedoresActivos(User, tenantId)).filter((u) => String(u._id) !== String(user._id));
    if (otros.length === 0) throw httpError(MENSAJE_ULTIMA_LLAVE, 400);
  }

  user.status = status;
  await user.save();
  return publico(await User.findById(user._id).select(PUBLIC).lean());
}

// Edición por un usuario con users.manage: name solo necesita eso; permissions (o el role
// legacy) exigen además la llave. El email NO se edita (es el identificador). Scopeado al tenant.
export async function updateUser(tenantId, actor, userId, { name, role, permissions } = {}) {
  const { User } = getControlModels();
  const cambiaPermisos = permissions !== undefined || role !== undefined;
  // La llave se exige ANTES de buscar al usuario: quien no la tiene recibe 403 aunque el id no exista.
  if (cambiaPermisos) exigirLlave(actor);
  const user = await User.findOne({ _id: userId, tenantId });
  if (!user) throw httpError('Usuario no encontrado', 400);

  if (cambiaPermisos) {
    const antes = effectivePermissions(user);
    const nuevo = resolverSet({ permissions, role });
    const teniaLlave = antes.includes(KEY_PERMISSION);
    const pierdeLlave = teniaLlave && !nuevo.includes(KEY_PERMISSION);

    if (pierdeLlave && user.status === 'active') {
      const otros = (await poseedoresActivos(User, tenantId)).filter((u) => String(u._id) !== String(user._id));
      if (otros.length === 0) throw httpError(MENSAJE_ULTIMA_LLAVE, 400);
    }
    if (pierdeLlave && String(userId) === String(actor.userId)) throw httpError(MENSAJE_AUTO_LLAVE, 400);

    exigirQueLosTiene(actor, nuevo.filter((k) => !antes.includes(k)));

    user.permissions = nuevo;
    user.role = roleFromPermissions(nuevo);
  }

  if (name !== undefined) user.name = name;
  await user.save();
  return publico(await User.findById(user._id).select(PUBLIC).lean());
}

// Reset de contraseña por el admin: cuando un operario pierde su password, el admin le
// genera una temporal (misma mecánica que el alta) y fuerza el cambio en el próximo
// ingreso (mustChangePassword=true → RequireAuth manda a /cambiar-password). Scopeado al
// tenant: no se puede resetear un usuario de otra empresa.
export async function resetPassword(tenantId, userId, actor) {
  const { User } = getControlModels();
  const user = await User.findOne({ _id: userId, tenantId });
  if (!user) throw httpError('Usuario no encontrado', 400);
  exigirLlaveSiEsPoseedor(actor, user);

  const tempPassword = crypto.randomBytes(6).toString('hex');
  user.passwordHash = await hashPassword(tempPassword);
  user.mustChangePassword = true;
  bumpTokenVersion(user); // el reset existe para expulsar al que tenga la contraseña vieja
  await user.save();

  const safe = await User.findById(user._id).select(PUBLIC);
  return { user: safe, tempPassword };
}
