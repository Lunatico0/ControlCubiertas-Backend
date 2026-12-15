import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import app from '../../app.js';
import { connectControlPlane, getControlModels, closeControlPlane } from '../../db/controlPlane.js';
import { initBaseConnection, closeAll, getTenantDb } from '../../db/tenantConnections.js';
import { createTenantAndToken } from '../helpers/tenantAuth.js';

// Bug 2 latente: corregir los datos de alta aceptaba `form.date` sin anclar, y un día suelto
// ("2026-03-15") se leía como medianoche UTC: en GMT-3 aparecía el 14. Se ancla al mediodía UTC
// igual que el alta.
//
// N° de orden: el alta, asignar, desasignar, estado y corregir ya tienen su test de 400 en
// contratoNumeroOrden.api.test.js. Acá se cubren los dos que faltaban: corregir una entrada del
// historial y deshacer.

let mongod;
let auth;
let db;
let seq = 16000;
const DB_NAME = 'tenant_correcciones_contrato';

const crearCubierta = async () => {
  const res = await request(app).post('/api/tires').set(auth).send({
    status: 'Nueva', code: ++seq, brand: 'B', pattern: 'P', size: '295/80', serialNumber: `SN${seq}`, orderNumber: '2026-000001' });
  return res.body._id;
};

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'test-access-secret';
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  await connectControlPlane(uri);
  initBaseConnection(uri);
  await getControlModels().User.init();
  ({ auth } = await createTenantAndToken({ name: 'Correcciones contrato', dbName: DB_NAME }));
  db = getTenantDb(DB_NAME).models;
});

afterAll(async () => {
  await closeControlPlane();
  await closeAll();
  await mongod.stop();
});

describe('corregir datos: la fecha se ancla al mediodía UTC', () => {
  it('un día suelto queda a las 12:00 UTC', async () => {
    const id = await crearCubierta();
    const res = await request(app).patch(`/api/tires/${id}/correct`).set(auth)
      .send({ form: { brand: 'Otra', date: '2026-03-15', reason: 'marca', orderNumber: '2026-000002' } });
    expect(res.status).toBe(200);
    const corr = await db.History.findOne({ tire: id, type: 'Corrección-Alta' });
    expect(corr.date.toISOString()).toBe('2026-03-15T12:00:00.000Z');
  });

  it('una fecha que ya trae hora pasa intacta', async () => {
    const id = await crearCubierta();
    await request(app).patch(`/api/tires/${id}/correct`).set(auth)
      .send({ form: { brand: 'Otra', date: '2026-03-15T08:30:00.000Z', reason: 'marca', orderNumber: '2026-000003' } }).expect(200);
    const corr = await db.History.findOne({ tire: id, type: 'Corrección-Alta' });
    expect(corr.date.toISOString()).toBe('2026-03-15T08:30:00.000Z');
  });
});

describe('el número de orden es obligatorio también al corregir el historial y al deshacer', () => {
  it('PATCH /api/tires/:id/history/:historyId lo exige', async () => {
    const id = await crearCubierta();
    const alta = await db.History.findOne({ tire: id, type: 'Alta' });
    const res = await request(app).patch(`/api/tires/${id}/history/${alta._id}`).set(auth)
      .send({ form: { kmAlta: 10 } });
    expect(res.status).toBe(400);
    expect(res.body.field).toBe('orderNumber');
  });

  it('POST /api/tires/:id/history/:historyId/undo lo exige', async () => {
    const id = await crearCubierta();
    const alta = await db.History.findOne({ tire: id, type: 'Alta' });
    const res = await request(app).post(`/api/tires/${id}/history/${alta._id}/undo`).set(auth)
      .send({ reason: 'error' });
    expect(res.status).toBe(400);
    expect(res.body.field).toBe('orderNumber');
  });
});
