import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import app from '../../app.js';
import { connectControlPlane, getControlModels, closeControlPlane } from '../../db/controlPlane.js';
import { initBaseConnection, closeAll, getTenantDb } from '../../db/tenantConnections.js';
import { createTenantAndToken } from '../helpers/tenantAuth.js';

// Q1/D7: la serie es única por marca + serie (sin distinguir mayúsculas ni espacios en los
// extremos) entre las cubiertas que NO están descartadas. Es un pre-check del controller, sin
// índice único: una cubierta descartada libera su serie.

let mongod;
let auth;
let db;
let seq = 13000;
const DB_NAME = 'tenant_serie_unica';
const ORDEN = '2026-000001';

const alta = (extra = {}) => request(app).post('/api/tires').set(auth).send({
  status: 'Nueva', code: ++seq, brand: 'Pirelli', pattern: 'P', size: '295/80', serialNumber: `SN${seq}`, orderNumber: ORDEN, ...extra });
const numeroActual = async () => (await db.ReceiptCounter.findOne({ pointOfSale: 1 }))?.currentNumber ?? 0;

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'test-access-secret';
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  await connectControlPlane(uri);
  initBaseConnection(uri);
  await getControlModels().User.init();
  ({ auth } = await createTenantAndToken({ name: 'Serie unica', dbName: DB_NAME }));
  db = getTenantDb(DB_NAME).models;
});

afterAll(async () => {
  await closeControlPlane();
  await closeAll();
  await mongod.stop();
});

describe('alta: serie única por marca', () => {
  it('rechaza la misma marca y serie, sin distinguir mayúsculas ni espacios, y no quema número', async () => {
    const primera = await alta({ serialNumber: 'AbC-100' });
    expect(primera.status).toBe(201);
    const antes = await numeroActual();

    const res = await alta({ brand: ' pirelli ', serialNumber: '  abc-100 ' });

    expect(res.status).toBe(400);
    expect(res.body.field).toBe('serialNumber');
    expect(res.body.message).toBe(`Ya existe una cubierta Pirelli con la serie abc-100 (N° ${primera.body.code}).`);
    expect(await numeroActual()).toBe(antes);
  });

  it('acepta la misma serie en otra marca', async () => {
    await alta({ serialNumber: 'COMUN-1' });
    const res = await alta({ brand: 'Michelin', serialNumber: 'COMUN-1' });
    expect(res.status).toBe(201);
  });

  it('una cubierta descartada libera su serie', async () => {
    const vieja = await alta({ serialNumber: 'LIBRE-1' });
    await request(app).patch(`/api/tires/${vieja.body._id}/status`).set(auth)
      .send({ status: 'Descartada', orderNumber: '2026-000002' }).expect(200);

    const res = await alta({ serialNumber: 'LIBRE-1' });
    expect(res.status).toBe(201);
  });
});

describe('corregir datos: serie única', () => {
  it('rechaza corregir la serie a la de otra cubierta de la misma marca', async () => {
    const a = await alta({ serialNumber: 'COR-1' });
    const b = await alta({ serialNumber: 'COR-2' });
    const antes = await numeroActual();

    const res = await request(app).patch(`/api/tires/${b.body._id}/correct`).set(auth)
      .send({ form: { serialNumber: 'cor-1', reason: 'tipeo', orderNumber: '2026-000003' } });

    expect(res.status).toBe(400);
    expect(res.body.field).toBe('serialNumber');
    expect(res.body.message).toBe(`Ya existe una cubierta Pirelli con la serie cor-1 (N° ${a.body.code}).`);
    expect(await numeroActual()).toBe(antes);
    expect(await db.History.countDocuments({ tire: b.body._id, type: 'Corrección-Alta' })).toBe(0);
  });

  it('rechaza corregir la marca si con ella choca con otra cubierta', async () => {
    await alta({ brand: 'Michelin', serialNumber: 'COR-3' });
    const b = await alta({ brand: 'Pirelli', serialNumber: 'COR-3' });
    const res = await request(app).patch(`/api/tires/${b.body._id}/correct`).set(auth)
      .send({ form: { brand: 'Michelin', reason: 'marca', orderNumber: '2026-000004' } });
    expect(res.status).toBe(400);
    expect(res.body.field).toBe('serialNumber');
  });

  it('no se choca con sí misma: reenviar su propia serie sin tocarla corrige lo demás', async () => {
    const a = await alta({ serialNumber: 'COR-4' });
    const res = await request(app).patch(`/api/tires/${a.body._id}/correct`).set(auth)
      .send({ form: { serialNumber: 'COR-4', size: '315/80', reason: 'medida', orderNumber: '2026-000005' } });
    expect(res.status).toBe(200);
  });
});
