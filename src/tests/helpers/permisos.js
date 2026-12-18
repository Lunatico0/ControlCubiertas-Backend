import { getControlModels } from '../../db/controlPlane.js';
import { hashPassword, signAccessToken } from '../../services/auth.service.js';
import { ALL_PERMISSIONS, roleFromPermissions } from '../../utils/permissions.js';

let seq = 0;

// Crea un usuario con permisos EXPLICITOS en un tenant que ya existe y devuelve su token. Los
// permisos se guardan tal cual (no se validan): sirve para probar un solo tilde aislado.
// `permissions: undefined` crea un documento viejo, sin el campo (migracion perezosa).
export async function crearUsuarioConPermisos(tenant, { permissions, email, status = 'active', role, name } = {}) {
  const { User } = getControlModels();
  seq += 1;
  const rolFinal = role ?? roleFromPermissions(permissions ?? []);
  const user = await User.create({
    email: email ?? `perm${seq}_${tenant.dbName}@test.com`,
    passwordHash: await hashPassword('pass'),
    tenantId: tenant._id,
    role: rolFinal,
    status,
    ...(name ? { name } : {}),
    ...(permissions !== undefined ? { permissions } : {}),
  });
  const token = signAccessToken({
    userId: user._id.toString(),
    tenantId: tenant._id.toString(),
    dbName: tenant.dbName,
    role: rolFinal,
  });
  return { user, token, auth: { Authorization: `Bearer ${token}` } };
}

// Todos los permisos menos los indicados.
export const todosMenos = (...quitar) => ALL_PERMISSIONS.filter((k) => !quitar.includes(k));
