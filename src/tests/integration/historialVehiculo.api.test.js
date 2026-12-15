import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import app from '../../app.js';
import { connectControlPlane, getControlModels, closeControlPlane } from '../../db/controlPlane.js';
import { initBaseConnection, closeAll } from '../../db/tenantConnections.js';
import { createTenantAndToken } from '../helpers/tenantAuth.js';

// Q5: historial propio del vehículo (alta, edición, ejes, servicio). Sin comprobante.

let mongod;
let auth;
let userId;

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'test-access-secret';
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  await connectControlPlane(uri);
  initBaseConnection(uri);
  await getControlModels().User.init();
  const t = await createTenantAndToken({ name: 'Hist SA', dbName: 'tenant_histveh' });
  auth = t.auth;
  userId = String(t.user._id);
});

afterAll(async () => {
  await closeControlPlane();
  await closeAll();
  await mongod.stop();
});

const crear = async (mobile, plate, extra = {}) => {
  const res = await request(app).post('/api/vehicles').set(auth)
    .send({ brand: 'Scania', mobile, licensePlate: plate, axles: [{ type: 'simple' }], ...extra });
  return res.body;
};
const historial = async (id) => (await request(app).get(`/api/vehicles/${id}/history`).set(auth)).body;

describe('GET /api/vehicles/:id/history', () => {
  it('el alta deja una entrada Alta con el autor', async () => {
    const v = await crear('H1', 'HIS101');
    const h = await historial(v._id);
    expect(h).toHaveLength(1);
    expect(h[0].type).toBe('Alta');
    expect(h[0].user.id).toBe(userId);
    expect(h[0].receiptNumber).toBeUndefined();
  });

  it('editar datos deja Edición solo con los campos que cambiaron', async () => {
    const v = await crear('H2', 'HIS102');
    const res = await request(app).put(`/api/vehicles/details/${v._id}`).set(auth)
      .send({ mobile: 'H2', licensePlate: 'HIS102', brand: 'Volvo' });
    expect(res.status).toBe(200);
    const h = await historial(v._id);
    const e = h.find((x) => x.type === 'Edición');
    expect(e.changes).toEqual([{ field: 'brand', antes: 'Scania', despues: 'Volvo' }]);
  });

  it('editar sin cambiar nada no deja entrada', async () => {
    const v = await crear('H3', 'HIS103');
    await request(app).put(`/api/vehicles/details/${v._id}`).set(auth)
      .send({ mobile: 'H3', licensePlate: 'HIS103', brand: 'Scania' });
    const h = await historial(v._id);
    expect(h.filter((x) => x.type === 'Edición')).toHaveLength(0);
  });

  it('configurar ejes deja Ejes con antes y después resumidos', async () => {
    const v = await crear('H4', 'HIS104');
    const res = await request(app).patch(`/api/vehicles/${v._id}/axles`).set(auth)
      .send({ axles: [{ type: 'simple' }, { type: 'dual' }] });
    expect(res.status).toBe(200);
    const e = (await historial(v._id)).find((x) => x.type === 'Ejes');
    const ch = e.changes.find((c) => c.field === 'axles');
    expect(ch.antes).toBe('simple');
    expect(ch.despues).toBe('simple, dual');
  });

  it('marcar fuera de servicio deja Servicio', async () => {
    const v = await crear('H5', 'HIS105');
    await request(app).patch(`/api/vehicles/${v._id}/service`).set(auth).send({ outOfService: true });
    const e = (await historial(v._id)).find((x) => x.type === 'Servicio');
    expect(e.changes).toEqual([{ field: 'outOfService', antes: false, despues: true }]);
  });

  it('viene ordenado del más nuevo al más viejo', async () => {
    const v = await crear('H6', 'HIS106');
    await request(app).patch(`/api/vehicles/${v._id}/service`).set(auth).send({ outOfService: true });
    await request(app).patch(`/api/vehicles/${v._id}/service`).set(auth).send({ outOfService: false });
    const h = await historial(v._id);
    expect(h.map((x) => x.type)).toEqual(['Servicio', 'Servicio', 'Alta']);
    expect(h[0].changes[0].despues).toBe(false);
  });

  it('404 en un vehículo inexistente', async () => {
    const res = await request(app).get('/api/vehicles/64b7f000000000000000a000/history').set(auth);
    expect(res.status).toBe(404);
  });
});
