import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { jest } from '@jest/globals';
import app from '../../app.js';
import { connectControlPlane, getControlModels, closeControlPlane } from '../../db/controlPlane.js';
import { initBaseConnection, closeAll, getTenantDb } from '../../db/tenantConnections.js';
import { createTenantAndToken } from '../helpers/tenantAuth.js';

// Desasignar no es transaccional: antes reservaba el número y escribía la Desasignación ANTES de
// guardar la cubierta. Si el save fallaba quedaba una entrada huérfana, un correlativo quemado y
// el vehículo sin la ref. Ahora se guarda primero y, si lo que sigue falla, se compensa.
//
// Además la Desasignación guarda de qué vehículo se bajó (`fromVehicle`) y la posición que
// ocupaba, sin cambiar que `vehicle` queda en null.

let mongod;
let auth;
let db;
let seq = 11000;
const DB_NAME = 'tenant_desasignar_transaccional';

const crearCubierta = async () => {
  const res = await request(app).post('/api/tires').set(auth).send({
    status: 'Nueva', code: ++seq, brand: 'B', pattern: 'P', size: '295/80', serialNumber: `SN${seq}`, orderNumber: '2026-000001' });
  expect(res.status).toBe(201);
  return res.body._id;
};
const crearVehiculo = () =>
  db.Vehicle.create({ brand: 'Scania', mobile: `M${++seq}`, licensePlate: `DT${seq}`, axles: [{ type: 'simple' }, { type: 'dual' }] });

const montada = async () => {
  const tireId = await crearCubierta();
  const v = await crearVehiculo();
  await request(app).patch(`/api/tires/${tireId}/assign`).set(auth)
    .send({ vehicle: String(v._id), kmAlta: 1000, position: 'E1-I', orderNumber: '2026-000002' }).expect(200);
  return { tireId, v };
};
const desasignaciones = (tireId) => db.History.find({ tire: tireId, type: 'Desasignación' });
const numeroActual = async () => (await db.ReceiptCounter.findOne({ pointOfSale: 1 }))?.currentNumber ?? 0;

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'test-access-secret';
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  await connectControlPlane(uri);
  initBaseConnection(uri);
  await getControlModels().User.init();
  ({ auth } = await createTenantAndToken({ name: 'Desasignar transaccional', dbName: DB_NAME }));
  db = getTenantDb(DB_NAME).models;
});

afterEach(() => jest.restoreAllMocks());

afterAll(async () => {
  await closeControlPlane();
  await closeAll();
  await mongod.stop();
});

describe('desasignar es todo o nada', () => {
  it('si falla el guardado de la cubierta no queda Desasignación huérfana ni vehículo sin ref', async () => {
    const { tireId, v } = await montada();
    jest.spyOn(db.Tire.prototype, 'save').mockRejectedValueOnce(new Error('falla simulada'));

    const res = await request(app).patch(`/api/tires/${tireId}/unassign`).set(auth)
      .send({ kmBaja: 2000, orderNumber: '2026-000003' });
    expect(res.status).toBe(500);

    expect(await desasignaciones(tireId)).toHaveLength(0);
    const tire = await db.Tire.findById(tireId);
    expect(String(tire.vehicle)).toBe(String(v._id));
    expect(tire.position).toBe('E1-I');
    const veh = await db.Vehicle.findById(v._id);
    expect(veh.tires.map(String)).toContain(tireId);
  });

  it('si falla la escritura del historial, restaura la cubierta y el vehículo', async () => {
    const { tireId, v } = await montada();
    const kmVehiculoAntes = (await db.Vehicle.findById(v._id)).kilometers;
    jest.spyOn(db.History, 'create').mockRejectedValueOnce(new Error('falla simulada'));

    const res = await request(app).patch(`/api/tires/${tireId}/unassign`).set(auth)
      .send({ kmBaja: 2000, orderNumber: '2026-000004' });
    expect(res.status).toBe(500);

    expect(await desasignaciones(tireId)).toHaveLength(0);
    const tire = await db.Tire.findById(tireId);
    expect(String(tire.vehicle)).toBe(String(v._id));
    expect(tire.position).toBe('E1-I');
    expect(tire.kilometers).toBe(0);
    const veh = await db.Vehicle.findById(v._id);
    expect(veh.tires.map(String)).toContain(tireId);
    expect(veh.kilometers).toBe(kmVehiculoAntes);
  });

  it('si falla reservar el número, también restaura', async () => {
    const { tireId, v } = await montada();
    jest.spyOn(db.ReceiptCounter, 'findOneAndUpdate').mockRejectedValueOnce(new Error('falla simulada'));

    const res = await request(app).patch(`/api/tires/${tireId}/unassign`).set(auth)
      .send({ kmBaja: 2000, orderNumber: '2026-000005' });
    expect(res.status).toBe(500);

    const tire = await db.Tire.findById(tireId);
    expect(String(tire.vehicle)).toBe(String(v._id));
    expect((await db.Vehicle.findById(v._id)).tires.map(String)).toContain(tireId);
  });
});

describe('la Desasignación guarda de dónde se bajó', () => {
  it('guarda fromVehicle y position, y deja vehicle en null', async () => {
    const { tireId, v } = await montada();
    await request(app).patch(`/api/tires/${tireId}/unassign`).set(auth)
      .send({ kmBaja: 2000, orderNumber: '2026-000006' }).expect(200);

    const [d] = await desasignaciones(tireId);
    expect(String(d.fromVehicle)).toBe(String(v._id));
    expect(d.position).toBe('E1-I');
    expect(d.vehicle ?? null).toBeNull();
  });

  it('un rechazo no quema número', async () => {
    const { tireId } = await montada();
    const antes = await numeroActual();
    await request(app).patch(`/api/tires/${tireId}/unassign`).set(auth)
      .send({ kmBaja: 10, orderNumber: '2026-000007' }).expect(400);
    expect(await numeroActual()).toBe(antes);
  });
});
