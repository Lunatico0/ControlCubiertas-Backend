// Q7: anula las entradas fantasma del historial. NO las borra: las marca `anulada` con motivo y
// fecha, y desde ahí no aparecen en el historial de la cubierta ni cuentan para su estado.
//
// Qué considera fantasma:
//   1. Las "Corrección-Alta" de código que nunca ocurrieron (la detección de M2, ver
//      detectar-correcciones-fantasma.js).
//   2. Las "Desasignación" huérfanas del desasignar viejo, que escribía la entrada ANTES de
//      guardar la cubierta: la cubierta sigue montada en un vehículo y la Desasignación es su
//      ÚLTIMO movimiento, escrito después de la última vez que se guardó la cubierta. Si hay un
//      movimiento posterior no se puede asegurar nada y no se toca.
//
// Por default es DRY-RUN: lista qué marcaría y los números de comprobante que quedaron quemados.
// Con --apply escribe. Exige --tenant <dbName> explícito (nunca recorre todos los tenants).
//
// Uso:  cd backend && node scripts/anular-entradas-fantasma.js --tenant <dbName> [--apply]
import { config } from 'dotenv';
import { MongoClient, ObjectId } from 'mongodb';
import { pathToFileURL } from 'node:url';
import { detectarCorreccionesFantasma, TOLERANCIA_MS } from './detectar-correcciones-fantasma.js';

export const MOTIVO_CORRECCION = 'Corrección de datos que nunca se aplicó (código duplicado, fix S3)';
export const MOTIVO_DESASIGNACION = 'Desasignación huérfana: la cubierta nunca se guardó desmontada';

export function parsearArgs(argv) {
  const i = argv.indexOf('--tenant');
  const tenant = i >= 0 ? argv[i + 1] : undefined;
  if (!tenant || tenant.startsWith('--')) {
    throw new Error('Falta --tenant <dbName>: este script nunca recorre todos los tenants.');
  }
  return { tenant, apply: argv.includes('--apply') };
}

/**
 * Desasignaciones huérfanas (pura). Solo las detecta cuando es seguro: cubierta con vehículo, la
 * Desasignación es el último movimiento y se escribió después del último guardado de la cubierta.
 * @param {Map<string, Array>} historiaPorCubierta  entradas por cubierta
 * @param {Map<string, {_id, code, updatedAt, vehicle}>} cubiertasPorId
 */
export function detectarDesasignacionesHuerfanas(historiaPorCubierta, cubiertasPorId) {
  const huerfanas = [];
  for (const [tireId, entradas] of historiaPorCubierta) {
    const tire = cubiertasPorId.get(tireId);
    if (!tire || !tire.vehicle) continue;

    const vigentes = entradas.filter((e) => !e.anulada);
    if (!vigentes.length) continue;
    const ultima = [...vigentes].sort((a, b) => new Date(a.date) - new Date(b.date)).at(-1);
    if (ultima.type !== 'Desasignación' || ultima.corrects) continue;

    const creada = new Date(ultima.createdAt ?? ultima.date).getTime();
    if (creada - new Date(tire.updatedAt).getTime() > TOLERANCIA_MS) {
      huerfanas.push({
        entrada: String(ultima._id),
        tire: tireId,
        code: tire.code,
        receiptNumber: ultima.receiptNumber,
        createdAt: ultima.createdAt ?? ultima.date,
      });
    }
  }
  return huerfanas;
}

/** Plan completo (puro): qué se marcaría y qué números de comprobante quedaron quemados. */
export function armarPlanAnulacion(correccionesCandidatas, cubiertasPorId, historiaPorCubierta) {
  const { fantasmas, sinCubierta } = detectarCorreccionesFantasma(correccionesCandidatas, cubiertasPorId);
  const huerfanas = detectarDesasignacionesHuerfanas(historiaPorCubierta, cubiertasPorId);
  const numerosQuemados = [...new Set([...fantasmas, ...huerfanas].map((e) => e.receiptNumber).filter(Boolean))].sort();
  return { fantasmas, sinCubierta, huerfanas, numerosQuemados };
}

async function main() {
  config();
  const { tenant, apply } = parsearArgs(process.argv.slice(2));
  console.log(`${apply ? 'APLICANDO' : 'DRY-RUN (no se escribe nada)'} sobre la base ${tenant}`);

  const client = new MongoClient(process.env.MONGO_URI);
  await client.connect();
  const db = client.db(tenant);

  const correcciones = await db.collection('histories')
    .find({ type: 'Corrección-Alta', editedFields: 'code', corrects: { $exists: false }, anulada: { $ne: true } })
    .project({ tire: 1, type: 1, editedFields: 1, corrects: 1, receiptNumber: 1, createdAt: 1 })
    .toArray();

  const montadas = await db.collection('tires')
    .find({ vehicle: { $ne: null } }, { projection: { code: 1, updatedAt: 1, vehicle: 1 } }).toArray();
  const idsCorrecciones = correcciones.map((e) => e.tire);
  const otras = await db.collection('tires')
    .find({ _id: { $in: idsCorrecciones } }, { projection: { code: 1, updatedAt: 1, vehicle: 1 } }).toArray();
  const cubiertasPorId = new Map([...montadas, ...otras].map((t) => [String(t._id), t]));

  const historiaPorCubierta = new Map();
  const entradas = await db.collection('histories')
    .find({ tire: { $in: montadas.map((t) => t._id) }, anulada: { $ne: true } })
    .project({ tire: 1, type: 1, date: 1, corrects: 1, receiptNumber: 1, createdAt: 1 })
    .toArray();
  for (const e of entradas) {
    const k = String(e.tire);
    if (!historiaPorCubierta.has(k)) historiaPorCubierta.set(k, []);
    historiaPorCubierta.get(k).push(e);
  }

  const plan = armarPlanAnulacion(correcciones, cubiertasPorId, historiaPorCubierta);

  console.log(`  ${plan.fantasmas.length} corrección(es) de datos fantasma`);
  for (const f of plan.fantasmas) console.log(`    comprobante ${f.receiptNumber}: cubierta ${f.code}, entrada ${f.entrada}`);
  console.log(`  ${plan.huerfanas.length} desasignación(es) huérfana(s)`);
  for (const h of plan.huerfanas) console.log(`    comprobante ${h.receiptNumber}: cubierta ${h.code}, entrada ${h.entrada}`);
  for (const s of plan.sinCubierta) console.log(`  [revisar] comprobante ${s.receiptNumber}: entrada ${s.entrada} de una cubierta que ya no existe (no se toca)`);
  console.log(`  Números de comprobante quemados: ${plan.numerosQuemados.join(', ') || 'ninguno'}`);

  if (apply) {
    const ahora = new Date();
    const marcar = async (lista, motivo) => {
      if (!lista.length) return 0;
      const r = await db.collection('histories').updateMany(
        { _id: { $in: lista.map((e) => new ObjectId(e.entrada)) }, anulada: { $ne: true } },
        { $set: { anulada: true, anuladaMotivo: motivo, anuladaEl: ahora } },
      );
      return r.modifiedCount;
    };
    const n = (await marcar(plan.fantasmas, MOTIVO_CORRECCION)) + (await marcar(plan.huerfanas, MOTIVO_DESASIGNACION));
    console.log(`Anuladas: ${n} entrada(s)`);
  } else {
    console.log('Dry-run: para escribir, volvé a correr con --apply.');
  }

  await client.close();
}

const esPrincipal = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (esPrincipal) await main();
