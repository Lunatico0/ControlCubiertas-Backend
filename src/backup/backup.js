// Backup incremental y cifrado de las bases de TireOps (control plane + una DB por tenant).
//
// Sin mongodump: lee con el driver, así corre en cualquier runner con solo Node.
// - FULL: todos los documentos + índices de cada colección.
// - DIFF: solo lo que cambió desde el estado anterior (upserts y borrados), detectado por
//   hash canónico de cada documento. El estado (id -> hash) viaja aparte, cifrado.
// - Todo archivo sale comprimido (gzip) y cifrado con AES-256-GCM. La clave NO vive acá.
// - Se asume una base de pocos MB (se arma en memoria). Si crece a cientos de MB, pasar a streaming.
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { EJSON } from 'bson';

const MAGIC = Buffer.from('TOB1');
const DAY = 86400000;
// Una semana menos medio día de margen: el cron nunca corre a la misma hora exacta.
const FULL_EVERY_MS = 6.5 * DAY;

// ---------- cifrado ----------

export function generateKey() {
  return crypto.randomBytes(32).toString('base64');
}

function keyBuffer(key) {
  const buf = Buffer.from(String(key || ''), 'base64');
  if (buf.length !== 32) throw new Error('La clave de backup debe ser de 32 bytes en base64.');
  return buf;
}

export function encrypt(plain, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuffer(key), iv);
  cipher.setAAD(MAGIC);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), ct]);
}

export function decrypt(buf, key) {
  if (buf.length < 32 || !buf.subarray(0, 4).equals(MAGIC)) throw new Error('Archivo de backup inválido.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuffer(key), buf.subarray(4, 16));
  decipher.setAAD(MAGIC);
  decipher.setAuthTag(buf.subarray(16, 32));
  return Buffer.concat([decipher.update(buf.subarray(32)), decipher.final()]);
}

export function packRecords(records, key) {
  const ndjson = records.map((r) => JSON.stringify(r)).join('\n');
  return encrypt(zlib.gzipSync(Buffer.from(ndjson)), key);
}

export function unpackRecords(buf, key) {
  const text = zlib.gunzipSync(decrypt(buf, key)).toString();
  return text ? text.split('\n').map((l) => JSON.parse(l)) : [];
}

export function packJson(obj, key) {
  return encrypt(zlib.gzipSync(Buffer.from(JSON.stringify(obj))), key);
}

export function unpackJson(buf, key) {
  return JSON.parse(zlib.gunzipSync(decrypt(buf, key)).toString());
}

// ---------- lectura ----------

const canon = (v) => EJSON.stringify(v, { relaxed: false });
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');

async function userCollections(client, dbName) {
  const list = await client.db(dbName).listCollections({}, { nameOnly: false }).toArray();
  return list.filter((c) => c.type !== 'view' && !c.name.startsWith('system.'));
}

// Recorre una DB y llama onDoc(coll, idKey, hash, doc) por documento.
async function walkDb(client, dbName, { onColl, onDoc }) {
  const db = client.db(dbName);
  for (const info of await userCollections(client, dbName)) {
    const coll = db.collection(info.name);
    await onColl?.(info.name, coll);
    for await (const doc of coll.find({})) {
      await onDoc(info.name, canon(doc._id), sha(canon(doc)), doc);
    }
  }
}

// Foto liviana de una DB: { coleccion: { idKey: hash } }. Sirve para comparar origen vs restaurado.
export async function snapshotDb(client, dbName) {
  const out = {};
  await walkDb(client, dbName, {
    onColl: (name) => { out[name] = {}; },
    onDoc: (name, idKey, hash) => { out[name][idKey] = hash; },
  });
  return out;
}

// ---------- armado ----------

export function chooseMode({ state, now = new Date() }) {
  if (!state?.lastFullAt) return 'full';
  return new Date(now) - new Date(state.lastFullAt) >= FULL_EVERY_MS ? 'full' : 'diff';
}

export async function buildBackup({ dbs, prevState, mode, base = null, name = null, now = new Date() }) {
  if (mode === 'diff' && !prevState) throw new Error('Un diff necesita el estado anterior.');
  const at = new Date(now).toISOString();
  const records = [{ t: 'meta', kind: mode, at, name, base: mode === 'diff' ? base : null }];
  const state = { version: 1, at, lastFullAt: mode === 'full' ? at : prevState.lastFullAt, dbs: {} };
  const prev = mode === 'diff' ? prevState.dbs : {};

  for (const { client, name: dbName } of dbs) {
    const prevDb = prev[dbName] || {};
    const cur = {};
    state.dbs[dbName] = cur;
    await walkDb(client, dbName, {
      onColl: async (cname, coll) => {
        cur[cname] = {};
        if (mode === 'full' || !prevDb[cname]) {
          const indexes = (await coll.indexes())
            .filter((i) => i.name !== '_id_')
            .map(({ v, ns, ...spec }) => spec);
          records.push({ t: 'coll', db: dbName, coll: cname, indexes });
        }
      },
      onDoc: (cname, idKey, hash, doc) => {
        cur[cname][idKey] = hash;
        if (mode === 'diff' && prevDb[cname]?.[idKey] === hash) return;
        records.push({ t: 'u', db: dbName, coll: cname, doc: EJSON.serialize(doc, { relaxed: false }) });
      },
    });
  }

  // Borrados: ids que estaban en el estado anterior y ya no están (incluye colecciones y DBs enteras).
  if (mode === 'diff') {
    for (const [dbName, colls] of Object.entries(prev)) {
      for (const [cname, ids] of Object.entries(colls)) {
        for (const idKey of Object.keys(ids)) {
          if (state.dbs[dbName]?.[cname]?.[idKey] === undefined) {
            records.push({ t: 'd', db: dbName, coll: cname, id: JSON.parse(idKey) });
          }
        }
      }
    }
  }
  return { records, state };
}

// ---------- restauración ----------

const BATCH = 500;

function targetName(prefix, db) {
  return `${prefix}${db}`;
}

export async function restoreBackups({ client, files, prefix }) {
  if (!prefix) throw new Error('Hace falta un prefijo para las bases restauradas (nunca se restaura sobre las originales).');
  if (!files.length || files[0][0]?.kind !== 'full') throw new Error('La cadena tiene que empezar con un backup full.');
  const fullName = files[0][0].name;
  for (const f of files.slice(1)) {
    if (f[0].kind !== 'diff' || f[0].base !== fullName) {
      throw new Error(`La cadena de backups no es consistente: un diff no pertenece al full ${fullName}.`);
    }
  }

  const dbNames = [...new Set(files.flatMap((f) => f.filter((r) => r.db).map((r) => r.db)))];
  for (const d of dbNames) {
    const existing = await client.db(targetName(prefix, d)).listCollections().toArray();
    if (existing.length) throw new Error(`La base ${targetName(prefix, d)} no está vacía: se rechaza para no pisar datos.`);
  }

  const indexes = [];
  for (const records of files) {
    let ops = [];
    let key = null;
    const flush = async () => {
      if (ops.length) await client.db(targetName(prefix, key.db)).collection(key.coll).bulkWrite(ops, { ordered: true });
      ops = [];
    };
    for (const r of records) {
      if (r.t === 'meta') continue;
      const k = `${r.db}\u0000${r.coll}`;
      if (key && (key.k !== k || (r.t === 'coll'))) await flush();
      if (!key || key.k !== k) key = { k, db: r.db, coll: r.coll };
      if (r.t === 'coll') {
        try { await client.db(targetName(prefix, r.db)).createCollection(r.coll); } catch (e) { if (e.codeName !== 'NamespaceExists') throw e; }
        if (r.indexes?.length) indexes.push(r);
      } else if (r.t === 'u') {
        const doc = EJSON.deserialize(r.doc, { relaxed: false });
        ops.push({ replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true } });
      } else if (r.t === 'd') {
        ops.push({ deleteOne: { filter: { _id: EJSON.deserialize({ _id: r.id }, { relaxed: false })._id } } });
      }
      if (ops.length >= BATCH) await flush();
    }
    await flush();
  }
  for (const r of indexes) {
    await client.db(targetName(prefix, r.db)).collection(r.coll).createIndexes(r.indexes);
  }
  return { dbs: dbNames.map((d) => targetName(prefix, d)) };
}

// ---------- retención ----------

const TAG = /^bk-(\d{4}-\d{2}-\d{2})-(full|diff)$/;

// Conserva todo lo posterior al corte y el full más nuevo anterior a él (para que la cadena
// del día de corte siga siendo restaurable). Devuelve los tags a borrar.
export function planRetention(tags, today, keepDays) {
  const cutoff = new Date(new Date(today) - keepDays * DAY).toISOString().slice(0, 10);
  const parsed = tags.map((t) => ({ t, m: TAG.exec(t) })).filter((x) => x.m).map((x) => ({ t: x.t, date: x.m[1], kind: x.m[2] }));
  const fulls = parsed.filter((p) => p.kind === 'full' && p.date <= cutoff).map((p) => p.date).sort();
  if (!fulls.length) return [];
  const keepFrom = fulls[fulls.length - 1];
  return parsed.filter((p) => p.date < keepFrom).map((p) => p.t);
}
