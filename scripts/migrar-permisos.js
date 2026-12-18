// Migra los usuarios ANTERIORES a los permisos por usuario: les persiste lo que su rol les daba
// ese día (tenant-admin => los 22 permisos, operator => el mapa LEGACY_ROLE_PERMISSIONS), así
// nadie gana ni pierde nada. Solo toca documentos SIN el campo permissions: quien ya tiene uno
// (aunque sea vacío) no se pisa nunca, y correrlo dos veces no cambia nada (idempotente).
// El campo role no se modifica.
//
// No es obligatorio correrlo para que la app ande: effectivePermissions resuelve por rol los
// documentos sin migrar. Sirve para dejar la verdad escrita y poder editar permisos después.
//
// Uso:
//   cd backend && node scripts/migrar-permisos.js            (dry-run: cuenta y no escribe)
//   cd backend && node scripts/migrar-permisos.js --apply
//
// ESCRIBE EN EL CONTROL PLANE REAL con --apply (todos los tenants). Probado solo contra
// mongodb-memory-server: antes de correrlo en Atlas, hacer el dry-run y leer el conteo.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ALL_PERMISSIONS, LEGACY_ROLE_PERMISSIONS } from '../src/utils/permissions.js';

const SIN_PERMISOS = { permissions: { $exists: false } };

// Cada grupo: a quién alcanza y qué permisos recibe. "operator" incluye a los documentos sin
// role (el schema los trata como operator).
const GRUPOS = [
  { rol: 'tenant-admin', filtro: { role: 'tenant-admin' }, permisos: ALL_PERMISSIONS },
  { rol: 'operator', filtro: { role: { $ne: 'tenant-admin' } }, permisos: LEGACY_ROLE_PERMISSIONS.operator },
];

export async function migrarPermisos(User, { apply = false } = {}) {
  const migrados = {};
  for (const g of GRUPOS) {
    const filtro = { ...SIN_PERMISOS, ...g.filtro };
    if (apply) {
      const r = await User.updateMany(filtro, { $set: { permissions: [...g.permisos] } });
      migrados[g.rol] = r.modifiedCount;
    } else {
      migrados[g.rol] = await User.countDocuments(filtro);
    }
  }
  const yaTenian = await User.countDocuments({ permissions: { $exists: true } });
  return { aplicado: apply, migrados, yaTenian };
}

async function main() {
  const { config } = await import('dotenv');
  const { connectControlPlane, getControlModels, closeControlPlane } = await import('../src/db/controlPlane.js');
  config();

  const APPLY = process.argv.slice(2).includes('--apply');
  if (!process.env.CONTROL_PLANE_URI) {
    console.error('Falta CONTROL_PLANE_URI en el .env');
    process.exit(1);
  }

  await connectControlPlane(process.env.CONTROL_PLANE_URI);
  try {
    const { User } = getControlModels();
    console.log(APPLY ? 'APLICANDO' : 'DRY-RUN (usá --apply para escribir)');
    const r = await migrarPermisos(User, { apply: APPLY });
    for (const [rol, n] of Object.entries(r.migrados)) {
      console.log(`  ${rol}: ${n} ${APPLY ? 'migrados' : 'por migrar'}`);
    }
    console.log(`  Ya tenían permisos: ${r.yaTenian}`);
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
