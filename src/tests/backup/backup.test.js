// Backup incremental cifrado: ciclo completo contra un mongod real en memoria.
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, ObjectId } from 'mongodb';
import {
  generateKey,
  encrypt,
  decrypt,
  packRecords,
  unpackRecords,
  snapshotDb,
  buildBackup,
  restoreBackups,
  planRetention,
  chooseMode,
} from '../../backup/backup.js';

let srv;
let client;
const key = generateKey();

beforeAll(async () => {
  srv = await MongoMemoryServer.create();
  client = await MongoClient.connect(srv.getUri());
});
afterAll(async () => {
  await client.close();
  await srv.stop();
});

describe('cifrado', () => {
  test('ida y vuelta', () => {
    const buf = encrypt(Buffer.from('hola TMBC'), key);
    expect(buf.includes(Buffer.from('hola TMBC'))).toBe(false);
    expect(decrypt(buf, key).toString()).toBe('hola TMBC');
  });
  test('clave equivocada o archivo alterado falla', () => {
    const buf = encrypt(Buffer.from('x'), key);
    expect(() => decrypt(buf, generateKey())).toThrow();
    buf[buf.length - 1] ^= 1;
    expect(() => decrypt(buf, key)).toThrow();
  });
  test('clave de largo inválido se rechaza', () => {
    expect(() => encrypt(Buffer.from('x'), 'corta')).toThrow(/clave/i);
  });
});

describe('ciclo full + diffs + restore', () => {
  const dbName = 'tenant_a';
  const src = () => client.db(dbName);
  let full;
  let diff1;
  let diff2;
  const idKeep = new ObjectId();
  const idEdit = new ObjectId();
  const idDel = new ObjectId();

  test('full captura todo, incluidos tipos BSON e índices', async () => {
    await src().collection('tires').insertMany([
      { _id: idKeep, serial: 'A1', at: new Date('2026-12-01T10:00:00Z'), km: 10 },
      { _id: idEdit, serial: 'A2', vehicle: new ObjectId(), km: 20 },
      { _id: idDel, serial: 'A3', km: 30 },
    ]);
    await src().collection('tires').createIndex({ serial: 1 }, { unique: true });
    await src().createCollection('vacia');

    full = await buildBackup({ dbs: [{ client, name: dbName }], prevState: null, mode: 'full', name: 'bk-1-full' });
    expect(full.records[0]).toMatchObject({ t: 'meta', kind: 'full' });
    expect(full.records.filter((r) => r.t === 'u')).toHaveLength(3);
    expect(full.state.dbs[dbName].tires).toBeDefined();
  });

  test('diff sin cambios no guarda documentos', async () => {
    const d = await buildBackup({ dbs: [{ client, name: dbName }], prevState: full.state, mode: 'diff', base: 'bk-1-full' });
    expect(d.records.filter((r) => r.t === 'u' || r.t === 'd')).toHaveLength(0);
  });

  test('diff guarda solo lo nuevo, lo editado y lo borrado', async () => {
    const idNew = new ObjectId();
    await src().collection('tires').insertOne({ _id: idNew, serial: 'A4', km: 1 });
    await src().collection('tires').updateOne({ _id: idEdit }, { $set: { km: 99 } });
    await src().collection('tires').deleteOne({ _id: idDel });
    diff1 = await buildBackup({ dbs: [{ client, name: dbName }], prevState: full.state, mode: 'diff', base: 'bk-1-full' });
    const ups = diff1.records.filter((r) => r.t === 'u');
    const dels = diff1.records.filter((r) => r.t === 'd');
    expect(ups).toHaveLength(2); // A4 nuevo + A2 editado, no A1
    expect(dels).toHaveLength(1);
    expect(diff1.records[0].base).toBe('bk-1-full');
  });

  test('diff encima de diff (el estado se encadena)', async () => {
    await src().collection('tires').updateOne({ _id: idKeep }, { $set: { km: 11 } });
    diff2 = await buildBackup({ dbs: [{ client, name: dbName }], prevState: diff1.state, mode: 'diff', base: 'bk-1-full' });
    expect(diff2.records.filter((r) => r.t === 'u')).toHaveLength(1);
  });

  test('empaquetar y desempaquetar conserva los registros', () => {
    const buf = packRecords(full.records, key);
    expect(unpackRecords(buf, key)).toEqual(JSON.parse(JSON.stringify(full.records)));
  });

  test('restaurar full + diffs en otra base deja una copia idéntica', async () => {
    const files = [full, diff1, diff2].map((b) => unpackRecords(packRecords(b.records, key), key));
    const res = await restoreBackups({ client, files, prefix: 'rt_' });
    expect(res.dbs).toContain('rt_tenant_a');
    const live = await snapshotDb(client, dbName);
    const rest = await snapshotDb(client, 'rt_tenant_a');
    expect(rest).toEqual(live);
    const doc = await client.db('rt_tenant_a').collection('tires').findOne({ _id: idKeep });
    expect(doc.at).toBeInstanceOf(Date);
    expect(doc._id).toBeInstanceOf(ObjectId);
    const idx = await client.db('rt_tenant_a').collection('tires').indexes();
    expect(idx.some((i) => i.unique && i.key.serial === 1)).toBe(true);
    const colls = (await client.db('rt_tenant_a').listCollections().toArray()).map((c) => c.name);
    expect(colls).toContain('vacia');
  });

  test('restaurar solo hasta el primer diff da el estado de ese día', async () => {
    await restoreBackups({ client, files: [full.records, diff1.records], prefix: 'rt2_' });
    const doc = await client.db('rt2_tenant_a').collection('tires').findOne({ _id: idKeep });
    expect(doc.km).toBe(10);
  });

  test('restaurar sin prefijo se rechaza', async () => {
    await expect(restoreBackups({ client, files: [full.records], prefix: '' })).rejects.toThrow(/prefijo/i);
  });

  test('restaurar sobre una base con datos se rechaza', async () => {
    await expect(restoreBackups({ client, files: [full.records], prefix: 'rt_' })).rejects.toThrow(/no está vacía/i);
  });

  test('una base que desaparece genera borrados en el diff', async () => {
    await client.db('tenant_b').collection('c').insertOne({ a: 1 });
    const f = await buildBackup({ dbs: [{ client, name: 'tenant_b' }], prevState: null, mode: 'full' });
    const d = await buildBackup({ dbs: [], prevState: f.state, mode: 'diff', base: 'b' });
    expect(d.records.filter((r) => r.t === 'd')).toHaveLength(1);
  });
});

describe('cadena, modo y retención', () => {
  test('el diff debe apuntar al full que lo precede', async () => {
    const files = [
      [{ t: 'meta', kind: 'full', name: 'bk-1-full' }],
      [{ t: 'meta', kind: 'diff', base: 'otro-full' }],
    ];
    await expect(restoreBackups({ client, files, prefix: 'zz_' })).rejects.toThrow(/cadena/i);
  });

  test('chooseMode: full si no hay estado o pasaron 7 días', () => {
    expect(chooseMode({ state: null, now: new Date('2026-12-18T06:00:00Z') })).toBe('full');
    const state = { lastFullAt: '2026-12-13T06:00:00Z' };
    expect(chooseMode({ state, now: new Date('2026-12-19T06:00:00Z') })).toBe('diff');
    expect(chooseMode({ state, now: new Date('2026-12-20T06:00:01Z') })).toBe('full');
  });

  test('retención: conserva el full anterior al corte y todo lo posterior', () => {
    const tags = [
      'bk-2026-11-01-full', 'bk-2026-11-02-diff',
      'bk-2026-11-15-full', 'bk-2026-11-16-diff',
      'bk-2026-11-22-full', 'bk-2026-11-23-diff',
      'bk-2026-12-06-full', 'bk-2026-12-07-diff',
      'bk-2026-12-13-full', 'bk-2026-12-14-diff',
    ];
    const del = planRetention(tags, '2026-12-14', 28);
    expect(del.sort()).toEqual(['bk-2026-11-01-full', 'bk-2026-11-02-diff']);
  });

  test('retención: si no hay full viejo, no borra nada', () => {
    expect(planRetention(['bk-2026-12-13-full', 'bk-2026-12-14-diff'], '2026-12-14', 28)).toEqual([]);
  });

  test('retención ignora tags ajenos (como el de estado)', () => {
    expect(planRetention(['state', 'bk-2026-10-01-full', 'bk-2026-11-15-full'], '2026-12-14', 28)).toEqual(['bk-2026-10-01-full']);
  });
});
