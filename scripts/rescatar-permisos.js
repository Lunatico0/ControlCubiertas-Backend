// Rescate de "la llave": le devuelve a UN usuario del tenant los permisos de gestionar usuarios
// (users.view, users.manage, users.permissions, con sus dependencias), lo reactiva si estaba
// inactivo y sincroniza su role calculado. Es la salida cuando un tenant se quedó sin nadie que
// pueda dar permisos (las reglas de la llave lo evitan desde la app, pero una edición a mano en
// la base o un usuario borrado puede dejarlo así). Conserva los permisos que ya tenía.
//
// Uso:
//   cd backend && node scripts/rescatar-permisos.js --tenant <dbName|_id> --email <email>          (dry-run)
//   cd backend && node scripts/rescatar-permisos.js --tenant <dbName|_id> --email <email> --apply
//
// ESCRIBE EN EL CONTROL PLANE REAL con --apply. Se niega si el usuario no es del tenant dado.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  KEY_PERMISSION,
  PERMISSION_REQUIRES,
  effectivePermissions,
  roleFromPermissions,
  validatePermissionSet,
} from '../src/utils/permissions.js';

// Suma las claves pedidas y, en cadena, todo lo que exigen (users.permissions exige users.view y
// users.manage; users.manage exige users.view).
function conDependencias(base, pedidas) {
  const set = new Set(base);
  const cola = [...pedidas];
  while (cola.length) {
    const k = cola.pop();
    if (set.has(k)) continue;
    set.add(k);
    cola.push(...(PERMISSION_REQUIRES[k] ?? []));
  }
  return [...set];
}

const esId = (v) => /^[0-9a-f]{24}$/i.test(String(v));

export async function rescatarPermisos({ User, Tenant }, tenantRef, email, { apply = false } = {}) {
  const no = (error) => ({ ok: false, aplicado: false, error });

  const tenant = esId(tenantRef) ? await Tenant.findById(tenantRef).lean() : await Tenant.findOne({ dbName: tenantRef }).lean();
  if (!tenant) return no(`No existe el tenant "${tenantRef}".`);

  const user = await User.findOne({ email: String(email ?? '').toLowerCase().trim() });
  if (!user) return no(`No existe el usuario "${email}".`);
  if (String(user.tenantId) !== String(tenant._id)) {
    return no(`El usuario ${user.email} no es del tenant ${tenant.dbName}: no se toca.`);
  }

  const antes = effectivePermissions(user);
  const llave = conDependencias(antes, ['users.view', 'users.manage', KEY_PERMISSION]);
  const v = validatePermissionSet(llave);
  if (!v.ok) return no(v.error);

  const despues = v.permissions;
  const agregados = despues.filter((k) => !antes.includes(k));
  const reactivado = user.status !== 'active';

  if (apply) {
    user.permissions = despues;
    user.role = roleFromPermissions(despues);
    user.status = 'active';
    await user.save();
  }
  return { ok: true, aplicado: apply, tenant: tenant.dbName, email: user.email, antes, despues, agregados, reactivado };
}

async function main() {
  const { config } = await import('dotenv');
  const { connectControlPlane, getControlModels, closeControlPlane } = await import('../src/db/controlPlane.js');
  config();

  const args = process.argv.slice(2);
  const APPLY = args.includes('--apply');
  const valor = (flag) => {
    const i = args.indexOf(flag);
    return i !== -1 ? args[i + 1] : undefined;
  };
  const tenantRef = valor('--tenant');
  const email = valor('--email');
  if (!tenantRef || !email) {
    console.error('Uso: --tenant <dbName|_id> --email <email> [--apply]');
    process.exit(1);
  }
  if (!process.env.CONTROL_PLANE_URI) {
    console.error('Falta CONTROL_PLANE_URI en el .env');
    process.exit(1);
  }

  await connectControlPlane(process.env.CONTROL_PLANE_URI);
  try {
    console.log(APPLY ? 'APLICANDO' : 'DRY-RUN (usá --apply para escribir)');
    const r = await rescatarPermisos(getControlModels(), tenantRef, email, { apply: APPLY });
    if (!r.ok) {
      console.error(`  Rechazado: ${r.error}`);
      process.exitCode = 1;
      return;
    }
    console.log(`  Tenant: ${r.tenant}, usuario: ${r.email}`);
    console.log(`  Permisos agregados: ${r.agregados.length ? r.agregados.join(', ') : 'ninguno (ya tenía la llave)'}`);
    console.log(`  Reactivado: ${r.reactivado ? 'sí' : 'no'}`);
  } finally {
    await closeControlPlane();
  }
}

// Solo corre al invocarlo como script: importarlo (el test) no conecta a nada.
const esScript = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (esScript) {
  main().catch((e) => {
    console.error('Error:', e.message);
    process.exitCode = 1;
  });
}
