import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import app from '../../app.js';
import { connectControlPlane, getControlModels, closeControlPlane } from '../../db/controlPlane.js';
import { initBaseConnection, closeAll, getTenantDb } from '../../db/tenantConnections.js';
import { recalculateTireState } from '../../utils/utils.js';
import { createTenantAndToken } from '../helpers/tenantAuth.js';

// Q7: las entradas fantasma no se borran, se ANULAN (anulada + motivo + cuándo). Una anulada no
// aparece en el historial de la cubierta, no cuenta para el recálculo del estado y no suma en
// ningún conteo del service.

let mongod;
let auth;
let db;
let seq = 15000;
const DB_NAME = 'tenant_entradas_anuladas';

const crearCubierta = async () => {
  const res = await request(app).post('/api/tires').set(auth).send({
    status: 'Nueva', code: ++seq, brand: 'B', pattern: 'P', size: '295/80', serialNumber: `SN${seq}`, orderNumber: '2026-000001' });
  return res.body._id;
};
const anular = (filtro) => db.History.updateOne(filtro, { $set: { anulada: true, anuladaMotivo: 'fantasma', anuladaEl: new Date() } });

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'test-access-secret';
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  await connectControlPlane(uri);
  initBaseConnection(uri);
  await getControlModels().User.init();
  ({ auth } = await createTenantAndToken({ name: 'Entradas anuladas', dbName: DB_NAME }));
  db = getTenantDb(DB_NAME).models;
});

afterAll(async () => {
  await closeControlPlane();
  await closeAll();
  await mongod.stop();
});

describe('entradas anuladas', () => {
  it('el schema las persiste y la API de la cubierta no las devuelve', async () => {
    const id = await crearCubierta();
    await request(app).patch(`/api/tires/${id}/status`).set(auth)
      .send({ status: 'A recapar', orderNumber: '2026-000002' }).expect(200);
    await anular({ tire: id, type: 'Estado' });

    const guardada = await db.History.findOne({ tire: id, type: 'Estado' });
    expect(guardada.anulada).toBe(true);
    expect(guardada.anuladaMotivo).toBe('fantasma');
    expect(guardada.anuladaEl).toBeInstanceOf(Date);

    const res = await request(app).get(`/api/tires/${id}`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.history.map((h) => h.type)).toEqual(['Alta']);
  });

  it('recalculateTireState las ignora', () => {
    const base = [
      { _id: 'a', type: 'Alta', date: '2026-01-01', status: 'Nueva', km: 0 },
      { _id: 'b', type: 'Asignación', date: '2026-01-02', vehicle: 'v1', kmAlta: 100 },
      { _id: 'c', type: 'Desasignación', date: '2026-01-03', kmAlta: 100, kmBaja: 900, vehicle: null, anulada: true },
    ];
    const estado = recalculateTireState(base);
    expect(estado.currentVehicle).toBe('v1');
    expect(estado.totalKilometers).toBe(0);
  });

  it('el nivel de recapado del listado no cuenta entradas anuladas', async () => {
    const id = await crearCubierta();
    await request(app).patch(`/api/tires/${id}/status`).set(auth)
      .send({ status: '1er Recapado', orderNumber: '2026-000003' }).expect(200);
    await request(app).patch(`/api/tires/${id}/status`).set(auth)
      .send({ status: 'A recapar', orderNumber: '2026-000004' }).expect(200);
    await anular({ tire: id, type: 'Estado', status: '1er Recapado' });

    const lista = await request(app).get('/api/tires').set(auth);
    const t = lista.body.find((x) => x._id === id);
    expect(t.recapLevel).toBe(0);
  });

  it('desasignar no cuenta una Asignación anulada al calcular el km de alta', async () => {
    const id = await crearCubierta();
    const v = await db.Vehicle.create({ brand: 'Scania', mobile: 'MAN1', licensePlate: 'AN001', axles: [{ type: 'simple' }] });
    await request(app).patch(`/api/tires/${id}/assign`).set(auth)
      .send({ vehicle: String(v._id), kmAlta: 1000, orderNumber: '2026-000005' }).expect(200);
    await anular({ tire: id, type: 'Asignación' });

    // Sin la asignación efectiva el km de alta calculado es 0: 5000 - 0 = 5000 recorridos.
    const res = await request(app).patch(`/api/tires/${id}/unassign`).set(auth)
      .send({ kmBaja: 5000, orderNumber: '2026-000006' });
    expect(res.status).toBe(200);
    expect(res.body.kmAlta).toBe(0);
  });
});
