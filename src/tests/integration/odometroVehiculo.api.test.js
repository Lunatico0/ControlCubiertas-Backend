import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import app from '../../app.js';
import { connectControlPlane, getControlModels, closeControlPlane } from '../../db/controlPlane.js';
import { initBaseConnection, closeAll, getTenantDb } from '../../db/tenantConnections.js';
import { createTenantAndToken } from '../helpers/tenantAuth.js';

// Q4/D6 + A6: el odómetro que se carga al montar o desmontar no puede ser menor que el último
// registrado del vehículo, y los km del vehículo nunca bajan por estos caminos.

let mongod;
let auth;
let db;
let seq = 12000;
const DB_NAME = 'tenant_odometro_vehiculo';

const crearCubierta = async () => {
  const res = await request(app).post('/api/tires').set(auth).send({
    status: 'Nueva', code: ++seq, brand: 'B', pattern: 'P', size: '295/80', serialNumber: `SN${seq}`, orderNumber: '2026-000001' });
  return res.body._id;
};
const crearVehiculo = (kilometers = 0) =>
  db.Vehicle.create({ brand: 'Scania', mobile: `M${++seq}`, licensePlate: `OV${seq}`, axles: [{ type: 'simple' }], kilometers });
const numeroActual = async () => (await db.ReceiptCounter.findOne({ pointOfSale: 1 }))?.currentNumber ?? 0;

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'test-access-secret';
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  await connectControlPlane(uri);
  initBaseConnection(uri);
  await getControlModels().User.init();
  ({ auth } = await createTenantAndToken({ name: 'Odometro vehiculo', dbName: DB_NAME }));
  db = getTenantDb(DB_NAME).models;
});

afterAll(async () => {
  await closeControlPlane();
  await closeAll();
  await mongod.stop();
});

describe('asignar: kmAlta contra el odómetro del vehículo', () => {
  it('rechaza un kmAlta menor al del vehículo, con el mensaje y sin quemar número', async () => {
    const tireId = await crearCubierta();
    const v = await crearVehiculo(15300);
    const antes = await numeroActual();

    const res = await request(app).patch(`/api/tires/${tireId}/assign`).set(auth)
      .send({ vehicle: String(v._id), kmAlta: 12000, orderNumber: '2026-000002' });

    expect(res.status).toBe(400);
    expect(res.body.field).toBe('kmAlta');
    expect(res.body.message).toBe('El odómetro (12.000 km) no puede ser menor que el último registrado del vehículo (15.300 km).');
    expect(await numeroActual()).toBe(antes);
    expect((await db.Tire.findById(tireId)).vehicle ?? null).toBeNull();
    expect((await db.Vehicle.findById(v._id)).tires).toHaveLength(0);
  });

  it('un kmAlta mayor sube los km del vehículo; uno igual los deja', async () => {
    const tireId = await crearCubierta();
    const v = await crearVehiculo(15300);
    await request(app).patch(`/api/tires/${tireId}/assign`).set(auth)
      .send({ vehicle: String(v._id), kmAlta: 16000, orderNumber: '2026-000003' }).expect(200);
    expect((await db.Vehicle.findById(v._id)).kilometers).toBe(16000);

    const otra = await crearCubierta();
    await request(app).patch(`/api/tires/${otra}/assign`).set(auth)
      .send({ vehicle: String(v._id), kmAlta: 16000, orderNumber: '2026-000004' }).expect(200);
    expect((await db.Vehicle.findById(v._id)).kilometers).toBe(16000);
  });
});

describe('desasignar: kmBaja contra el odómetro del vehículo', () => {
  it('rechaza un kmBaja menor al del vehículo, con el mensaje y sin quemar número', async () => {
    const tireId = await crearCubierta();
    const v = await crearVehiculo(0);
    await request(app).patch(`/api/tires/${tireId}/assign`).set(auth)
      .send({ vehicle: String(v._id), kmAlta: 1000, orderNumber: '2026-000005' }).expect(200);
    await db.Vehicle.updateOne({ _id: v._id }, { $set: { kilometers: 15300 } });
    const antes = await numeroActual();

    const res = await request(app).patch(`/api/tires/${tireId}/unassign`).set(auth)
      .send({ kmBaja: 12000, orderNumber: '2026-000006' });

    expect(res.status).toBe(400);
    expect(res.body.field).toBe('kmBaja');
    expect(res.body.message).toBe('El odómetro (12.000 km) no puede ser menor que el último registrado del vehículo (15.300 km).');
    expect(await numeroActual()).toBe(antes);
    expect(await db.History.countDocuments({ tire: tireId, type: 'Desasignación' })).toBe(0);
    expect((await db.Tire.findById(tireId)).vehicle).toBeTruthy();
  });

  it('un kmBaja mayor sube los km del vehículo', async () => {
    const tireId = await crearCubierta();
    const v = await crearVehiculo(0);
    await request(app).patch(`/api/tires/${tireId}/assign`).set(auth)
      .send({ vehicle: String(v._id), kmAlta: 1000, orderNumber: '2026-000007' }).expect(200);
    await request(app).patch(`/api/tires/${tireId}/unassign`).set(auth)
      .send({ kmBaja: 4000, orderNumber: '2026-000008' }).expect(200);
    expect((await db.Vehicle.findById(v._id)).kilometers).toBe(4000);
  });
});
