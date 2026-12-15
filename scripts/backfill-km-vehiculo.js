// M6: sube vehicle.kilometers hasta el mayor odómetro visto en el historial de cubiertas de ese
// vehículo (kmAlta / kmBaja de History con vehicle o fromVehicle = el vehículo). Antes de Q4 el
// km del vehículo no se actualizaba al montar o desmontar, así que puede estar por detrás.
// Solo SUBE: nunca baja un km.
//
// Uso:  cd backend && node scripts/backfill-km-vehiculo.js --tenant <dbName> [--apply]
//   - --tenant es obligatorio (una sola base por corrida, DB-per-tenant).
//   - DRY-RUN por defecto: lista lo que haría. Con --apply escribe.
// Es un script que ESCRIBE en bases reales: confirmar contra qué tenant apunta antes de correrlo.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { MongoClient } from 'mongodb';

// Mayor odómetro visto entre las entradas de historial dadas (kmAlta y kmBaja). null si no hay.
export function maxOdometro(entradas = []) {
  let max = null;
  for (const e of entradas) {
    for (const v of [e?.kmAlta, e?.kmBaja]) {
      if (typeof v === 'number' && Number.isFinite(v) && (max === null || v > max)) max = v;
    }
  }
  return max;
}

// { desde, hasta } si hay que subir el km del vehículo; null si ya está al día o sin datos.
export function proponerKm(vehicle, entradas) {
  const visto = maxOdometro(entradas);
  const actual = vehicle?.kilometers ?? 0;
  if (visto === null || visto <= actual) return null;
  return { desde: actual, hasta: visto };
}

async function main() {
  config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env') });
  const args = process.argv.slice(2);
  const APPLY = args.includes('--apply');
  const i = args.indexOf('--tenant');
  const dbName = i >= 0 ? args[i + 1] : null;
  if (!dbName || dbName.startsWith('--')) throw new Error('Falta --tenant <dbName>.');
  if (!process.env.MONGO_URI) throw new Error('Falta MONGO_URI en el entorno.');

  const client = new MongoClient(process.env.MONGO_URI);
  await client.connect();
  try {
    const db = client.db(dbName);
    const vehicles = await db.collection('vehicles').find({}).toArray();
    console.log(`=== ${dbName}: ${vehicles.length} vehículo(s) · ${APPLY ? 'APLICANDO' : 'DRY-RUN'} ===`);
    let propuestos = 0;
    let aplicados = 0;
    for (const v of vehicles) {
      const entradas = await db.collection('histories')
        .find({ $or: [{ vehicle: v._id }, { fromVehicle: v._id }] }, { projection: { kmAlta: 1, kmBaja: 1 } })
        .toArray();
      const p = proponerKm(v, entradas);
      if (!p) continue;
      propuestos += 1;
      let nota = '';
      if (APPLY) {
        // El filtro por km menor evita pisar un valor que cambió mientras corría el script.
        const res = await db.collection('vehicles').updateOne({ _id: v._id, kilometers: { $lt: p.hasta } }, { $set: { kilometers: p.hasta } });
        if (res.modifiedCount) aplicados += 1;
        else nota = ' (no se tocó: ya cambió)';
      }
      console.log(`  ${v.mobile} (${v.licensePlate}): ${p.desde} -> ${p.hasta}${nota}`);
    }
    console.log(`\nPropuestos: ${propuestos}${APPLY ? ` (aplicados: ${aplicados})` : ' (se aplicarían con --apply)'}`);
  } finally {
    await client.close();
  }
}

// Solo corre como script: importarlo (tests de las funciones puras) no se conecta a nada.
const esPrincipal = (() => {
  if (!process.argv[1]) return false;
  const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  return norm(fileURLToPath(import.meta.url)) === norm(process.argv[1]);
})();

if (esPrincipal) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
