// Saca de la PLANTILLA de la demo (Andes Cargo) las cubiertas de residuo de QA: marca "QA" y
// serie "QAV-...". Cada visitante de la demo recibe una copia de esa plantilla, así que ese
// residuo se le mostraba a todos como si fueran datos de la empresa.
//
// A diferencia de borrar-cubierta-demo.js, este script también desmonta las que están puestas
// en un vehículo: como la cubierta se borra entera con su historial, no hace falta registrar un
// movimiento de desasignación, solo dejar los dos lados del grafo consistentes (Bug 3 de
// BUGS.md: no hay back-ref automática entre tire.vehicle y vehicle.tires[]).
//
// Uso:
//   cd backend && node scripts/limpiar-residuo-qa-demo.js --db tenant_andes_cargo            (dry-run)
//   cd backend && node scripts/limpiar-residuo-qa-demo.js --db tenant_andes_cargo --apply
//
// ESCRIBE EN UNA BASE REAL con --apply. Se niega con un tenant que no sea plantilla
// (isDemoTemplate) o que sea un clon (demoOf). Idempotente.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SERIE_QA = /^QAV-/;

// Función pura: ¿el tenant es la plantilla y se puede tocar?
export function planLimpiezaQa(tenant) {
  if (!tenant) return { ok: false, motivo: 'No existe el tenant.' };
  if (tenant.demoOf) return { ok: false, motivo: `"${tenant.dbName}" es un clon efímero, no la plantilla.` };
  if (!tenant.isDemoTemplate) return { ok: false, motivo: `"${tenant.dbName}" no es plantilla de demo: este script no toca clientes.` };
  return { ok: true };
}

export async function inspeccionarResiduoQa(models) {
  const cubiertas = await models.Tire.find({ serialNumber: SERIE_QA, brand: 'QA' })
    .select('_id code serialNumber vehicle').lean();
  return {
    cubiertas,
    montadas: cubiertas.filter((c) => c.vehicle).length,
  };
}

export async function limpiarResiduoQa(models, cubiertas) {
  const ids = cubiertas.map((c) => c._id);
  if (!ids.length) return { cubiertas: 0, historial: 0, desmontadas: 0 };

  // Primero los dos lados del vínculo, después el historial, al final la cubierta: si el proceso
  // muere en el medio no queda nada apuntando a una cubierta que no existe.
  const v = await models.Vehicle.updateMany({ tires: { $in: ids } }, { $pull: { tires: { $in: ids } } });
  const h = await models.History.deleteMany({ tire: { $in: ids } });
  const t = await models.Tire.deleteMany({ _id: { $in: ids }, serialNumber: SERIE_QA, brand: 'QA' });
  return { cubiertas: t.deletedCount, historial: h.deletedCount, desmontadas: v.modifiedCount };
}

async function main() {
  const { config } = await import('dotenv');
  const { connectControlPlane, getControlModels, closeControlPlane } = await import('../src/db/controlPlane.js');
  const { initBaseConnection, getTenantDb, closeAll } = await import('../src/db/tenantConnections.js');
  config();

  const args = process.argv.slice(2);
  const APPLY = args.includes('--apply');
  const i = args.indexOf('--db');
  const dbName = i !== -1 ? args[i + 1] : undefined;
  if (!dbName) { console.error('Uso: --db <dbName> [--apply]'); process.exit(1); }
  if (!process.env.CONTROL_PLANE_URI || !process.env.MONGO_URI) {
    console.error('Faltan CONTROL_PLANE_URI / MONGO_URI en el .env');
    process.exit(1);
  }

  await connectControlPlane(process.env.CONTROL_PLANE_URI);
  initBaseConnection(process.env.MONGO_URI);
  try {
    const { Tenant } = getControlModels();
    const tenant = await Tenant.findOne({ dbName }).lean();
    const plan = planLimpiezaQa(tenant);
    console.log(APPLY ? 'APLICANDO' : 'DRY-RUN (usá --apply para escribir)');
    if (!plan.ok) { console.error(`  Rechazado: ${plan.motivo}`); process.exitCode = 1; return; }

    const { models } = getTenantDb(dbName);
    const info = await inspeccionarResiduoQa(models);
    console.log(`  Tenant: "${tenant.name}" (${dbName}). Cubiertas QA: ${info.cubiertas.length} (${info.montadas} montadas).`);
    if (!APPLY || !info.cubiertas.length) return;

    const r = await limpiarResiduoQa(models, info.cubiertas);
    console.log(`  Borradas: ${r.cubiertas} cubierta(s), ${r.historial} entrada(s) de historial, ${r.desmontadas} vehículo(s) corregidos.`);
    const resto = await inspeccionarResiduoQa(models);
    console.log(`  Verificación: quedan ${resto.cubiertas.length} cubierta(s) QA.`);
  } finally {
    await closeControlPlane();
    await closeAll();
  }
}

const esScript = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (esScript) {
  main().catch((e) => { console.error('Error:', e.message); process.exitCode = 1; });
}
