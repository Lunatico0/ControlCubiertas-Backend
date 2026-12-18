import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { httpError } from '../utils/httpError.js';
import { generateRecoveryCode, normalizeRecoveryCode } from '../utils/recoveryCode.js';
import { effectivePermissions, roleFromPermissions } from '../utils/permissions.js';
import { esPlantillaDemo, demoVencido, crearTenantDemo, purgarDemosVencidos } from './demo.service.js';

const ACCESS_TTL = '15m';
const REFRESH_TTL = '7d';
const SALT_ROUNDS = 10;

export const hashPassword = (plain) => bcrypt.hash(plain, SALT_ROUNDS);
export const verifyPassword = (plain, hash) => bcrypt.compare(plain, hash);

// El access token lleva tenantId + dbName + role firmados, así el middleware resuelve el
// tenant SIN tocar el control plane en cada request. El refresh lleva el userId y el
// tokenVersion con el que se emitió (ver bumpTokenVersion).
export const signAccessToken = (payload) =>
  jwt.sign(payload, process.env.JWT_ACCESS_SECRET, { expiresIn: ACCESS_TTL });

export const signRefreshToken = (payload) =>
  jwt.sign(payload, process.env.JWT_REFRESH_SECRET, { expiresIn: REFRESH_TTL });

export const verifyAccessToken = (token) =>
  jwt.verify(token, process.env.JWT_ACCESS_SECRET);

export const verifyRefreshToken = (token) =>
  jwt.verify(token, process.env.JWT_REFRESH_SECRET);

// Token de recuperación de contraseña: secreto DERIVADO y distinto de los de acceso y refresh,
// así un resetToken nunca pasa por access ni refresh token, y viceversa. Vive 10 minutos y es
// de un solo uso (lleva el tokenVersion, que el reset incrementa).
const RESET_TTL = '10m';
const RESET_PURPOSE = 'password-reset';
const resetSecret = () => `${process.env.JWT_ACCESS_SECRET}:password-reset`;

export const signResetToken = (payload) =>
  jwt.sign({ ...payload, purpose: RESET_PURPOSE }, resetSecret(), { expiresIn: RESET_TTL });

export const verifyResetToken = (token) => {
  const claims = jwt.verify(token, resetSecret());
  if (claims.purpose !== RESET_PURPOSE) throw new Error('purpose inválido');
  return claims;
};

const INVALID = 'Credenciales inválidas';
const RECOVER_INVALID = 'Email o código de recuperación incorrectos';
const RESET_INVALID = 'El pedido de recuperación venció o ya se usó. Empezá de nuevo.';
const RECOVERY_COST = 10;

// Hash de relleno: cuando no hay usuario o no tiene código se compara igual contra esto, para
// que la respuesta no tarde distinto y no delate si el email existe.
let dummyHash;
const getDummyHash = () => (dummyHash ??= bcrypt.hash(generateRecoveryCode(), RECOVERY_COST));

// Genera un código nuevo, deja su hash en el user (sin save) y devuelve el claro.
// Reemplaza al anterior: el viejo deja de valer.
const asignarCodigoRecuperacion = async (user) => {
  const code = generateRecoveryCode();
  user.recoveryCodeHash = await bcrypt.hash(normalizeRecoveryCode(code), RECOVERY_COST);
  user.recoveryCodeCreatedAt = new Date();
  return code;
};

// Una sesión es DEMO si su tenant es la plantilla o un clon efímero. En sesiones demo el userId
// es el de la plantilla (compartido por todos los visitantes): no se genera ni se muestra un
// código sobre esa cuenta.
const esTenantDemo = (tenant) => esPlantillaDemo(tenant) || !!tenant?.demoOf;

// tokenVersion de un usuario ya guardado. Los documentos creados antes de que el campo
// existiera no lo traen: cuentan como 0, igual que los refresh tokens emitidos sin `tv`.
const versionOf = (user) => user.tokenVersion ?? 0;

// Invalida TODOS los refresh tokens vivos del usuario. Se llama en cada cambio de contraseña.
// El access token en curso sobrevive hasta su expiración (15m): es la ventana aceptada a
// cambio de no consultar el control plane en cada request.
export const bumpTokenVersion = (user) => {
  user.tokenVersion = versionOf(user) + 1;
};

// Claims firmados en el access token: tenantId + dbName + role, así el middleware resuelve
// el tenant sin tocar el control plane en cada request. Compartido por login, refresh y
// cambio de contraseña.
//  - `role`: valor CALCULADO desde los permisos (la llave decide), para los clientes viejos. Los
//    permisos NO viajan en el token: se leen de la base en cada request (requireActiveTenant).
//  - `name`: autor de los movimientos (utils/actor.js). Sin nombre cargado cae al email, que
//    siempre existe. Un cambio de nombre se ve al próximo refresh.
//  - `mcp`: el usuario tiene que cambiar la contraseña antes de operar. requireActiveTenant
//    lo rechaza con 403 PASSWORD_CHANGE_REQUIRED. Solo viaja cuando es true: ausente = no
//    exigido, que es lo que traen los tokens emitidos antes de este claim.
const buildClaims = (user, tenant) => ({
  userId: user._id.toString(),
  tenantId: tenant._id.toString(),
  dbName: tenant.dbName,
  role: roleFromPermissions(effectivePermissions(user)),
  name: user.name?.trim() || user.email,
  ...(user.mustChangePassword ? { mcp: true } : {}),
});

// Usuario que ven los clientes: permisos efectivos (un doc viejo se resuelve por su rol) y el
// role calculado. Lo comparten login, refresh, cambio de contraseña y GET /api/auth/me.
const userPublico = (user, tenantId) => {
  const permissions = effectivePermissions(user);
  return {
    id: user._id,
    email: user.email,
    name: user.name,
    role: roleFromPermissions(permissions),
    permissions,
    tenantId,
    mustChangePassword: user.mustChangePassword,
  };
};

// Tenant contra el que se firma la sesión.
//
// Para casi todos es el suyo, sin vueltas. Para las credenciales de la DEMO el tenant es la
// PLANTILLA: dejar entrar al visitante ahí significa que lo que carga se queda en la base
// compartida para siempre y ensucia la demo del próximo. Así que se le clona un tenant
// descartable y la sesión va contra ese. Ver services/demo.service.js.
//
// La purga de vencidos va acá de yapa (barata y acotada: un find indexado + los que venzan):
// hace que la promesa de las 48 hs no dependa de que el cron esté sano.
async function resolverTenantDeSesion(Tenant, user) {
  const tenant = await Tenant.findById(user.tenantId);
  if (!tenant || tenant.status !== 'active') throw httpError('Tenant inactivo o inexistente', 401);
  if (!esPlantillaDemo(tenant)) return tenant;

  await purgarDemosVencidos().catch(() => {}); // la limpieza no puede tumbar un login
  return crearTenantDemo(tenant);
}

// El refresh de una sesión DEMO no puede re-derivar el tenant desde user.tenantId: eso
// devolvería al visitante a la plantilla en cuanto se le venza el access token de 15 minutos,
// perdiendo sus datos a mitad de la prueba y, peor, escribiendo en la base compartida. Por eso
// el tenant efímero viaja en el refresh token.
async function tenantDeRefresh(Tenant, user, demoTenantId) {
  if (!demoTenantId) return resolverTenantDeSesionSinClonar(Tenant, user);

  const demo = await Tenant.findById(demoTenantId);
  if (!demo || demo.status !== 'active') throw httpError('Tenant inactivo o inexistente', 401);
  // Un demo vencido no sigue operando aunque el token sea criptográficamente válido: su base
  // puede haber sido borrada ya por la purga.
  if (demoVencido(demo)) throw httpError('La sesión de prueba expiró', 401);
  return demo;
}

// El camino de siempre, sin clonar: lo usan el refresh de un cliente real y el cambio de
// contraseña, donde no corresponde crear un tenant nuevo.
async function resolverTenantDeSesionSinClonar(Tenant, user) {
  const tenant = await Tenant.findById(user.tenantId);
  if (!tenant || tenant.status !== 'active') throw httpError('Tenant inactivo o inexistente', 401);
  return tenant;
}

export async function login({ User, Tenant }, email, password) {
  const user = await User.findOne({ email: email?.toLowerCase().trim() });
  if (!user || user.status !== 'active') throw httpError(INVALID, 401);

  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) throw httpError(INVALID, 401);

  const tenant = await resolverTenantDeSesion(Tenant, user);

  const claims = buildClaims(user, tenant);
  // El tenant efímero viaja en el REFRESH token: sin esto, el primer refresh devolvería al
  // visitante a la plantilla. Para un usuario normal el campo no existe y nada cambia.
  const demoTenantId = tenant.demoOf ? claims.tenantId : undefined;

  return {
    accessToken: signAccessToken(claims),
    refreshToken: signRefreshToken({ userId: claims.userId, tv: versionOf(user), ...(demoTenantId ? { demoTenantId } : {}) }),
    user: userPublico(user, tenant._id),
  };
}

// Cambio de contraseña. Dos flujos:
//  - PRIMER INGRESO (mustChangePassword): el usuario ya se autenticó con la temporal → no
//    se le re-pide la actual; solo define la nueva.
//  - VOLUNTARIO: exige la contraseña actual y la verifica (seguridad).
// Devuelve tokens NUEVOS para la sesión que hizo el cambio: el bump de tokenVersion mata
// todos los refresh vivos, incluido el de quien está cambiando su propia contraseña, y sin
// esto la app lo desloguearía sola al vencer su access token.
export async function changePassword({ User, Tenant }, userId, currentPassword, newPassword) {
  const user = await User.findById(userId);
  if (!user) throw httpError('Usuario no encontrado', 400);

  if (!user.mustChangePassword) {
    if (!currentPassword) throw httpError('Ingresá tu contraseña actual', 400);
    const ok = await verifyPassword(currentPassword, user.passwordHash);
    if (!ok) throw httpError('La contraseña actual es incorrecta', 400);
  }

  // Repetir la clave vigente no es cambiarla: en el primer ingreso dejaría la temporal (que
  // conoce quien la entregó) como definitiva y bajaría el flag igual.
  if (await verifyPassword(newPassword, user.passwordHash)) {
    throw httpError('La nueva contraseña tiene que ser distinta de la actual', 400);
  }

  user.passwordHash = await hashPassword(newPassword);
  user.mustChangePassword = false;
  bumpTokenVersion(user); // corta las sesiones abiertas con la contraseña anterior
  // Primer ingreso (o usuario viejo) sin código de recuperación: se genera uno y se devuelve.
  // Si ya tenía no se toca. Las sesiones demo no generan (la cuenta es la de la plantilla).
  let recoveryCode;
  if (!user.recoveryCodeHash && !esTenantDemo(await Tenant.findById(user.tenantId))) {
    recoveryCode = await asignarCodigoRecuperacion(user);
  }
  await user.save();

  // El tenant se relee DESPUÉS de guardar: si quedó inactivo entremedio, la contraseña ya
  // cambió (es lo que el usuario pidió) y el 401 termina la sesión, que es lo correcto.
  // Sin clonar: cambiar la contraseña no es empezar una sesión de demo nueva.
  const tenant = await resolverTenantDeSesionSinClonar(Tenant, user);

  const claims = buildClaims(user, tenant);
  return {
    accessToken: signAccessToken(claims),
    refreshToken: signRefreshToken({ userId: claims.userId, tv: versionOf(user) }),
    user: userPublico(user, tenant._id),
    ...(recoveryCode ? { recoveryCode } : {}),
  };
}

// Recuperación por código personal (sin mail). Cualquier falla responde 400 con el MISMO mensaje
// y sin revelar si el usuario existe; cuando no hay usuario o código se compara igual contra un
// hash de relleno para no filtrar por tiempo.
export async function recover({ User, Tenant }, email, recoveryCode) {
  const user = await User.findOne({ email: String(email ?? '').toLowerCase().trim() });
  const hash = user?.recoveryCodeHash || (await getDummyHash());
  const coincide = await bcrypt.compare(normalizeRecoveryCode(recoveryCode), hash);

  if (!user || !user.recoveryCodeHash || !coincide || user.status !== 'active') {
    throw httpError(RECOVER_INVALID, 400);
  }
  const tenant = await Tenant.findById(user.tenantId);
  if (!tenant || tenant.status !== 'active' || esPlantillaDemo(tenant)) {
    throw httpError(RECOVER_INVALID, 400);
  }

  return { resetToken: signResetToken({ userId: user._id.toString(), tv: versionOf(user) }) };
}

// Canjea el resetToken por una contraseña nueva. El bump de tokenVersion hace al token de un
// solo uso y corta las sesiones abiertas. El código usado se consume y se entrega uno nuevo.
// No loguea: el usuario entra después con su contraseña nueva.
export async function resetPassword({ User }, resetToken, newPassword) {
  let claims;
  try {
    claims = verifyResetToken(resetToken);
  } catch {
    throw httpError(RESET_INVALID, 400);
  }
  const user = await User.findById(claims.userId);
  if (!user || user.status !== 'active' || (claims.tv ?? 0) !== versionOf(user)) {
    throw httpError(RESET_INVALID, 400);
  }

  user.passwordHash = await hashPassword(newPassword);
  user.mustChangePassword = false;
  bumpTokenVersion(user);
  const recoveryCode = await asignarCodigoRecuperacion(user);
  await user.save();

  return { message: 'Contraseña actualizada', recoveryCode };
}

export async function recoveryStatus({ User }, userId) {
  const user = await User.findById(userId);
  if (!user) throw httpError('Usuario no encontrado', 400);
  return { hasRecoveryCode: !!user.recoveryCodeHash, createdAt: user.recoveryCodeCreatedAt ?? null };
}

// Regenera el código desde la cuenta (pide la contraseña actual). El anterior deja de valer.
export async function regenerateRecoveryCode({ User, Tenant }, auth, currentPassword) {
  const tenant = await Tenant.findById(auth.tenantId);
  if (esTenantDemo(tenant)) throw httpError('No disponible en la demo', 403);

  const user = await User.findById(auth.userId);
  if (!user) throw httpError('Usuario no encontrado', 400);
  if (!(await verifyPassword(currentPassword, user.passwordHash))) {
    throw httpError('La contraseña actual es incorrecta', 400);
  }

  const recoveryCode = await asignarCodigoRecuperacion(user);
  await user.save();
  return { recoveryCode };
}

// Refresh: valida el refresh token, recarga user + tenant y emite un nuevo access token
// (los datos del tenant pueden haber cambiado, así que se releen del control plane).
export async function refresh({ User, Tenant }, refreshToken) {
  const { userId, tv, demoTenantId } = verifyRefreshToken(refreshToken);
  const user = await User.findById(userId);
  if (!user || user.status !== 'active') throw httpError(INVALID, 401);
  // Un token emitido antes del último cambio de contraseña ya no vale.
  if ((tv ?? 0) !== versionOf(user)) throw httpError(INVALID, 401);

  const tenant = await tenantDeRefresh(Tenant, user, demoTenantId);

  const claims = buildClaims(user, tenant);
  return { accessToken: signAccessToken(claims), user: userPublico(user, tenant._id) };
}

// GET /api/auth/me: el usuario con sus permisos FRESCOS de la base (el front lo pide al abrir la
// app y al volver a la pestaña para enterarse de un cambio sin reloguear). El tenantId es el de
// la sesión (en la demo es el clon efímero, no el de la plantilla).
export async function me({ User }, auth) {
  const user = await User.findById(auth.userId);
  if (!user || user.status !== 'active') throw httpError('Tu usuario ya no está activo.', 401, undefined, 'USER_INACTIVE');
  return userPublico(user, auth.tenantId);
}
