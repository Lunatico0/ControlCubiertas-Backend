// Restaura un backup en bases NUEVAS con prefijo (nunca sobre las originales).
// Uso: node scripts/restore-backup.js --dir <carpeta con los .tobk> --uri <mongo destino> --prefix restore_
//        [--until AAAA-MM-DD] [--compare-with <uri de origen, solo lectura>]
// Env: BACKUP_KEY. La URI destino también puede venir por RESTORE_URI.
// Se rechaza si el destino es el mismo cluster que MONGO_URI / CONTROL_PLANE_URI (salvo --allow-same-cluster)
// y si alguna base destino ya tiene colecciones.
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
const sorted = (o) => (o && typeof o === 'object' ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, sorted(o[k])])) : o);
import { restoreBackups, unpackRecords, snapshotDb } from '../src/backup/backup.js';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const flag = (n) => process.argv.includes(`--${n}`);
const key = process.env.BACKUP_KEY;
const dir = arg('dir');
const uri = arg('uri', process.env.RESTORE_URI);
const prefix = arg('prefix');
const until = arg('until', '9999-12-31');
if (!key || !dir || !uri || !prefix) {
  console.error('Faltan --dir, --uri (o RESTORE_URI), --prefix o BACKUP_KEY.');
  process.exit(2);
}

const host = (u) => { try { return new URL(u.replace(/^mongodb(\+srv)?:/, 'http:')).host.split('@').pop(); } catch { return u; } };
if (!flag('allow-same-cluster')) {
  for (const v of ['MONGO_URI', 'CONTROL_PLANE_URI']) {
    if (process.env[v] && host(process.env[v]) === host(uri)) {
      console.error(`Rechazado: el destino es el mismo cluster que ${v} (producción). Usá otro destino.`);
      process.exit(3);
    }
  }
}

const files = fs.readdirSync(dir)
  .map((f) => ({ f, m: /^bk-(\d{4}-\d{2}-\d{2})-(full|diff)\.tobk$/.exec(f) }))
  .filter((x) => x.m && x.m[1] <= until)
  .map((x) => ({ f: x.f, date: x.m[1], kind: x.m[2], records: unpackRecords(fs.readFileSync(path.join(dir, x.f)), key) }))
  .sort((a, b) => a.date.localeCompare(b.date));
const fulls = files.filter((x) => x.kind === 'full');
if (!fulls.length) { console.error('No hay ningún backup full en la carpeta.'); process.exit(4); }
const full = fulls[fulls.length - 1];
const fullName = full.records[0].name;
const chain = [full, ...files.filter((x) => x.kind === 'diff' && x.date >= full.date && x.records[0].base === fullName)];
console.log(`Cadena: ${chain.map((c) => c.f).join(' -> ')}`);

const client = await MongoClient.connect(uri);
try {
  const { dbs } = await restoreBackups({ client, files: chain.map((c) => c.records), prefix });
  console.log(`Restauradas ${dbs.length} bases con prefijo ${prefix}`);
  const srcUri = arg('compare-with');
  if (srcUri) {
    const src = await MongoClient.connect(srcUri);
    let bad = 0;
    for (const d of dbs) {
      const orig = d.slice(prefix.length);
      const a = JSON.stringify(sorted(await snapshotDb(src, orig)));
      const b = JSON.stringify(sorted(await snapshotDb(client, d)));
      const same = a === b;
      if (!same) bad += 1;
      console.log(`${same ? 'IGUAL    ' : 'DIFIERE  '} ${orig}`);
    }
    await src.close();
    if (bad) { console.error(`${bad} bases difieren.`); process.exitCode = 5; }
  }
} finally {
  await client.close();
}
