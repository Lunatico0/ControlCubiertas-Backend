// Backup incremental cifrado (control plane + una DB por tenant). SOLO LEE de las bases.
// Uso: node scripts/backup.js --out <dir> [--state <archivo>] [--mode auto|full|diff]
// Env: MONGO_URI, CONTROL_PLANE_URI, BACKUP_KEY (base64 de 32 bytes).
// Escribe <out>/bk-AAAA-MM-DD-<full|diff>.tobk y <out>/state.tobk, e imprime TAG=<tag> y MODE=<modo>.
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { buildBackup, chooseMode, packRecords, packJson, unpackJson } from '../src/backup/backup.js';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const need = (n) => { if (!process.env[n]) { console.error(`Falta ${n}.`); process.exit(2); } return process.env[n]; };

const key = need('BACKUP_KEY');
const out = arg('out', 'out');
const statePath = arg('state', path.join(out, 'state.tobk'));
fs.mkdirSync(out, { recursive: true });

const now = new Date();
const day = now.toISOString().slice(0, 10);
const prevState = fs.existsSync(statePath) ? unpackJson(fs.readFileSync(statePath), key) : null;
let mode = arg('mode', 'auto');
if (mode === 'auto') mode = chooseMode({ state: prevState, now });
if (mode === 'diff' && !prevState) mode = 'full';

const control = await MongoClient.connect(need('CONTROL_PLANE_URI'));
const data = await MongoClient.connect(need('MONGO_URI'));
try {
  const controlDb = control.db().databaseName;
  const tenants = await control.db(controlDb).collection('tenants').find({}, { projection: { dbName: 1, demoOf: 1 } }).toArray();
  // Los tenants demo efímeros se borran solos a las 48 hs: no se respaldan (la plantilla sí).
  const names = [...new Set(tenants.filter((t) => t.dbName && !t.demoOf).map((t) => t.dbName))];
  const dbs = [{ client: control, name: controlDb }, ...names.map((n) => ({ client: data, name: n }))];

  const name = `bk-${day}-${mode}`;
  const base = mode === 'diff' ? prevState.lastFullName : null;
  const { records, state } = await buildBackup({ dbs, prevState, mode, base, name, now });
  state.lastFullName = mode === 'full' ? name : prevState.lastFullName;

  const file = path.join(out, `${name}.tobk`);
  fs.writeFileSync(file, packRecords(records, key));
  fs.writeFileSync(statePath, packJson(state, key));
  const docs = records.filter((r) => r.t === 'u').length;
  const dels = records.filter((r) => r.t === 'd').length;
  console.log(`DBS=${dbs.length} DOCS=${docs} BORRADOS=${dels} BYTES=${fs.statSync(file).size}`);
  console.log(`MODE=${mode}`);
  console.log(`TAG=${name}`);
} finally {
  await control.close();
  await data.close();
}
