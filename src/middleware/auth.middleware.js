import { verifyAccessToken } from '../services/auth.service.js';
import { getControlModels } from '../db/controlPlane.js';
import { effectivePermissions } from '../utils/permissions.js';

// Verifica el Bearer token y deja req.auth = { userId, tenantId, dbName, role, name, mcp? }.
// En fase 03, attachDb usará req.auth.dbName para resolver la conexión del tenant.
export function authenticate(req, res, next) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');

  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ message: 'Token de acceso requerido' });
  }

  try {
    req.auth = verifyAccessToken(token);
    next();
  } catch {
    return res.status(401).json({ message: 'Token inválido o expirado' });
  }
}

// Valida que el TENANT del JWT siga existiendo y activo en el control plane. Sin esto, un
// usuario cuyo tenant fue eliminado seguiría "navegando" con todo en cero (el JWT lleva el
// dbName, y Mongo recrea la DB vacía al conectar). Devuelve 403 + code TENANT_INACTIVE para que
// el front distinga este caso, avise y cierre sesión (no tiene sentido refrescar el token).
// Usar DESPUÉS de authenticate. Es 1 query por _id (indexado) por request.
export async function requireActiveTenant(req, res, next) {
  try {
    const { Tenant } = getControlModels();
    const tenant = await Tenant.findById(req.auth.tenantId).select('status dbName');
    if (!tenant) {
      return res.status(403).json({ message: 'Tu empresa ya no está disponible. Contactá al administrador.', code: 'TENANT_INACTIVE' });
    }
    if (tenant.status === 'suspended') {
      return res.status(403).json({ message: 'Tu empresa está suspendida. Contactá al administrador.', code: 'TENANT_INACTIVE' });
    }
    // attachDb usa el dbName FIRMADO en el JWT. Si el tenant migró de base (cutover, o un
    // dbName corregido a mano), los tokens vivos seguirían escribiendo en la base vieja hasta
    // que expiren. Contrastarlo acá cuesta cero: es la misma query que ya se hizo.
    if (req.auth.dbName && tenant.dbName && req.auth.dbName !== tenant.dbName) {
      return res.status(403).json({ message: 'Tu sesión ya no es válida. Volvé a iniciar sesión.', code: 'TENANT_INACTIVE' });
    }
    // Permisos: SIEMPRE de la base, nunca del token (un permiso quitado rige en la siguiente
    // request, y un token viejo no resucita lo que ya no se tiene). Un usuario desactivado o
    // borrado con el token todavía vivo se corta acá con 401 USER_INACTIVE.
    const { User } = getControlModels();
    // No se compara user.tenantId con el del token a propósito: en una sesión demo el token lleva
    // el tenant EFÍMERO pero el usuario es el de la plantilla (ver auth.service).
    const user = await User.findById(req.auth.userId).select('status role permissions').lean();
    if (!user || user.status !== 'active') {
      return res.status(401).json({ message: 'Tu usuario ya no está activo. Volvé a iniciar sesión.', code: 'USER_INACTIVE' });
    }
    const permissions = effectivePermissions(user);
    req.auth.permissions = permissions;
    const set = new Set(permissions);
    req.can = (key) => set.has(key);
    // Clave temporal sin cambiar (claim `mcp`, ver buildClaims). Va DESPUÉS de los chequeos
    // del tenant: una empresa caída cierra la sesión, y eso pesa más que el cambio pendiente.
    // /api/auth/change-password no pasa por acá, así que el cambio sigue disponible. El
    // `message` se explica solo para los desktop viejos que no conocen el code.
    if (req.auth.mcp) {
      return res.status(403).json({
        message: 'Tenés que cambiar tu contraseña temporal antes de seguir. Volvé a iniciar sesión para cambiarla.',
        code: 'PASSWORD_CHANGE_REQUIRED',
      });
    }
    next();
  } catch (err) {
    next(err);
  }
}

const FORBIDDEN = { message: 'No tenés permiso para esta acción', code: 'FORBIDDEN' };

// Exige UN permiso. Usar después de requireActiveTenant (que arma req.can desde la base).
export function requirePermission(key) {
  return (req, res, next) => {
    if (typeof req.can !== 'function' || !req.can(key)) return res.status(403).json(FORBIDDEN);
    next();
  };
}

// Exige al menos UNO de los permisos de la lista.
export function requireAnyPermission(...keys) {
  return (req, res, next) => {
    if (typeof req.can !== 'function' || !keys.some((k) => req.can(k))) return res.status(403).json(FORBIDDEN);
    next();
  };
}
