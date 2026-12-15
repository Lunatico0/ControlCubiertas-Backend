// M7 (Q1/D7): series duplicadas. La serie es única por marca + serie (sin distinguir mayúsculas
// ni espacios en los extremos) entre las cubiertas que NO están descartadas. Desde el pre-check
// del alta y de la corrección no entran duplicados nuevos, pero la base trae los históricos.
// Este script los lista por tenant para que alguien decida cuál corregir. NO toca nada.
//
// Uso:  cd backend && node scripts/detectar-series-duplicadas.js [dbName ...]
//   - sin dbName: recorre TODOS los tenants del control plane (CONTROL_PLANE_URI).
//   - con dbName(s): solo esas DBs de tenant.
import { config } from 'dotenv';
import { MongoClient } from 'mongodb';
import { pathToFileURL } from 'node:url';
import { normalizeStatuses } from '../src/utils/statuses.js';

const norm = (v) => String(v ?? '').trim().toLowerCase();

/**
 * Función pura de detección (sin I/O, es lo que se testea).
 * @param {Array<{_id, code, brand, serialNumber, status}>} cubiertas
 * @param {string[]} estadosDescartada  nombres de los estados con rol 'discard' del tenant
 * @returns {Array<{ marca: string, serie: string, cubiertas: Array }>} un grupo por cada duplicado
 */
export function detectarSeriesDuplicadas(cubiertas, estadosDescartada = []) {
  const descartados = new Set(estadosDescartada);
  const grupos = new Map();

  for (const t of cubiertas) {
    if (descartados.has(t.status)) continue;
    const serie = norm(t.serialNumber);
    if (!serie) continue;
    const clave = `${norm(t.brand)}\u0000${serie}`;
    if (!grupos.has(clave)) grupos.set(clave, []);
    grupos.get(clave).push(t);
  }

  return [...grupos.values()]
    .filter((g) => g.length > 1)
    .map((g) => ({
      marca: String(g[0].brand ?? '').trim(),
      serie: String(g[0].serialNumber ?? '').trim(),
      cubiertas: g
        .map((t) => ({ id: String(t._id), code: t.code, status: t.status }))
        .sort((a, b) => a.code - b.code),
    }));
}

async function tenantsDesdeControlPlane() {
  const uri = process.env.CONTROL_PLANE_URI;
  if (!uri) throw new Error('Falta CONTROL_PLANE_URI (o pasá los dbName como argumentos).');
  const cp = new MongoClient(uri);
  await cp.connect();
  const tenants = await cp.db().collection('tenants')
    .find({}, { projection: { dbName: 1, stockStatuses: 1 } }).toArray();
  await cp.close();
  return tenants.filter((t) => t.dbName);
}

async function main() {
  config();
  const explicitos = process.argv.slice(2).filter((a) => !a.startsWith('--'));

  // Con dbName explícito no se conocen los estados del tenant: se usa el set por defecto, que
  // trae 'Descartada' como baja. Para el cálculo exacto, correrlo sin argumentos.
  const tenants = explicitos.length
    ? explicitos.map((dbName) => ({ dbName, stockStatuses: undefined }))
    : await tenantsDesdeControlPlane();
  console.log(`SOLO LECTURA sobre ${tenants.length} base(s): ${tenants.map((t) => t.dbName).join(', ')}`);

  const client = new MongoClient(process.env.MONGO_URI);
  await client.connect();

  let total = 0;
  for (const tenant of tenants) {
    const descartados = normalizeStatuses(tenant.stockStatuses).filter((s) => s.role === 'discard').map((s) => s.name);
    const cubiertas = await client.db(tenant.dbName).collection('tires')
      .find({}, { projection: { code: 1, brand: 1, serialNumber: 1, status: 1 } }).toArray();

    const grupos = detectarSeriesDuplicadas(cubiertas, descartados);
    console.log(`  ${tenant.dbName}: ${grupos.length} serie(s) duplicada(s)`);
    for (const g of grupos) {
      console.log(`    ${g.marca} / ${g.serie}: cubiertas ${g.cubiertas.map((c) => `N° ${c.code} (${c.status})`).join(', ')}`);
    }
    total += grupos.length;
  }

  console.log(`Total: ${total} serie(s) duplicada(s)`);
  await client.close();
}

const esPrincipal = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (esPrincipal) await main();
