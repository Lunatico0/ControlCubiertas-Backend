import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../app.js';
import { connectControlPlane, getControlModels, closeControlPlane } from '../../db/controlPlane.js';
import { initBaseConnection, closeAll, getTenantDb } from '../../db/tenantConnections.js';
import { signAccessToken } from '../../services/auth.service.js';
import { createTenantAndToken } from '../helpers/tenantAuth.js';

// Autoría del historial: cada movimiento guarda QUIÉN lo hizo, como snapshot { id, name } que
// sale de la sesión firmada (nunca del body). Las entradas viejas no lo tienen y siguen
// leyéndose sin romper nada.

let mongod;
let auth;
let db;
let tenant;
let userId;
let seq = 9800;

const DB_NAME = 'tenant_autoria_historial';
const AUTOR = { id: '', name: 'Ana Operaria' };

const crearVehiculo = () => db.Vehicle.create({
  brand: 'Scania', mobile: `M${++seq}`, licensePlate: `AU${seq}`, axles: [{ type: 'simple' }, { type: 'dual' }],
});

const crearCubierta = async () => {
  const res = await request(app).post('/api/tires').set(auth).send({
    status: 'Nueva', code: ++seq, brand: 'B', pattern: 'P', size: '295/80', serialNumber: `SN${seq}`, orderNumber: '2026-000199' });
  expect(res.status).toBe(201);
  return res.body;
};

const entradas = (tire, type) => db.History.find({ tire: tire._id, ...(type ? { type } : {}) }).sort({ date: 1 });

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'test-access-secret';
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  await connectControlPlane(uri);
  initBaseConnection(uri);
  await getControlModels().User.init();
  const base = await createTenantAndToken({ name: 'Autoria historial', dbName: DB_NAME });
  tenant = base.tenant;
  userId = base.user._id.toString();
  AUTOR.id = userId;
  const token = signAccessToken({
    userId, tenantId: tenant._id.toString(), dbName: DB_NAME, role: 'tenant-admin', name: AUTOR.name,
  });
  auth = { Authorization: `Bearer ${token}` };
  db = getTenantDb(DB_NAME).models;
});

afterAll(async () => {
  await closeControlPlane();
  await closeAll();
  await mongod.stop();
});

describe('cada movimiento guarda su autor', () => {
  it('el alta guarda quién la hizo', async () => {
    const tire = await crearCubierta();
    const [alta] = await entradas(tire, 'Alta');
    expect(alta.user.toObject()).toEqual(AUTOR);
  });

  it('asignar, desasignar y cambiar de estado guardan el autor', async () => {
    const tire = await crearCubierta();
    const veh = await crearVehiculo();
    await request(app).patch(`/api/tires/${tire._id}/assign`).set(auth)
      .send({ vehicle: String(veh._id), kmAlta: 1000, position: 'E1-I', orderNumber: '2026-000200' }).expect(200);
    await request(app).patch(`/api/tires/${tire._id}/unassign`).set(auth)
      .send({ kmBaja: 1500, orderNumber: '2026-000201' }).expect(200);
    await request(app).patch(`/api/tires/${tire._id}/status`).set(auth)
      .send({ status: 'Nueva', orderNumber: '2026-000202' });

    for (const type of ['Asignación', 'Desasignación']) {
      const [e] = await entradas(tire, type);
      expect(e.user.toObject()).toEqual(AUTOR);
    }
  });

  it('corregir datos de la cubierta guarda el autor de la corrección', async () => {
    const tire = await crearCubierta();
    await request(app).patch(`/api/tires/${tire._id}/correct`).set(auth)
      .send({ form: { brand: 'Otra', reason: 'marca mal cargada', orderNumber: '2026-000203' } }).expect(200);
    const [corr] = await entradas(tire, 'Corrección-Alta');
    expect(corr.user.toObject()).toEqual(AUTOR);
  });

  it('corregir y deshacer una entrada: la nueva lleva al autor actual, la original conserva el suyo', async () => {
    const tire = await crearCubierta();
    const veh = await crearVehiculo();
    await request(app).patch(`/api/tires/${tire._id}/assign`).set(auth)
      .send({ vehicle: String(veh._id), kmAlta: 1000, position: 'E1-I', orderNumber: '2026-000204' }).expect(200);
    const [asig] = await entradas(tire, 'Asignación');
    // Autor distinto en la original: simula otro operario.
    await db.History.updateOne({ _id: asig._id }, { $set: { user: { id: 'otro', name: 'Beto' } } });

    await request(app).patch(`/api/tires/${tire._id}/history/${asig._id}`).set(auth)
      .send({ form: { kmAlta: 1200, reason: 'odómetro', orderNumber: '2026-000205' } }).expect(200);
    const correccion = await db.History.findOne({ tire: tire._id, corrects: asig._id });
    expect(correccion.user.toObject()).toEqual(AUTOR);
    expect((await db.History.findById(asig._id)).user.toObject()).toEqual({ id: 'otro', name: 'Beto' });

    await request(app).post(`/api/tires/${tire._id}/history/${correccion._id}/undo`).set(auth)
      .send({ orderNumber: '2026-000206', reason: 'error' }).expect(200);
    const deshecha = await db.History.findOne({ tire: tire._id, corrects: correccion._id });
    expect(deshecha.user.toObject()).toEqual(AUTOR);
  });

  it('el autor no se toma del body: un `user` en el body se rechaza', async () => {
    const res = await request(app).post('/api/tires').set(auth).send({
      status: 'Nueva', code: ++seq, brand: 'B', pattern: 'P', size: '295/80', serialNumber: `SN${seq}`,
      user: { id: 'x', name: 'Impostor' } });
    expect(res.status).toBe(400);
  });

  it('guardar un vehículo con cubiertas entrantes y salientes registra al autor', async () => {
    const veh = await crearVehiculo();
    const t1 = await crearCubierta();
    await request(app).put(`/api/vehicles/${veh._id}`).set(auth).send({ tires: [String(t1._id)] });
    const [asig] = await entradas(t1, 'Asignación');
    expect(asig?.user?.toObject()).toEqual(AUTOR);
    await request(app).put(`/api/vehicles/${veh._id}`).set(auth).send({ tires: [] });
    const [desasig] = await entradas(t1, 'Desasignación');
    expect(desasig?.user?.toObject()).toEqual(AUTOR);
  });
});

describe('registros viejos sin autor', () => {
  it('el detalle de la cubierta los devuelve sin romper, con user ausente', async () => {
    const tire = await crearCubierta();
    await db.History.collection.updateOne({ tire: new mongoose.Types.ObjectId(tire._id), type: 'Alta' }, { $unset: { user: '' } });
    const res = await request(app).get(`/api/tires/${tire._id}`).set(auth);
    expect(res.status).toBe(200);
    const alta = res.body.history.find((h) => h.type === 'Alta');
    expect(alta.user).toBeUndefined();
  });

  it('el detalle expone el autor cuando existe', async () => {
    const tire = await crearCubierta();
    const res = await request(app).get(`/api/tires/${tire._id}`).set(auth);
    expect(res.body.history.find((h) => h.type === 'Alta').user).toEqual(AUTOR);
  });
});
