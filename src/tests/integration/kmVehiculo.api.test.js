import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import app from '../../app.js';
import { connectControlPlane, getControlModels, closeControlPlane } from '../../db/controlPlane.js';
import { initBaseConnection, closeAll } from '../../db/tenantConnections.js';
import { hashPassword, signAccessToken } from '../../services/auth.service.js';
import { createTenantAndToken } from '../helpers/tenantAuth.js';

// Q4: km del vehículo. Subir lo puede cualquiera; bajar solo un admin, con motivo.

let mongod;
let admin;
let operador;

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'test-access-secret';
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  await connectControlPlane(uri);
  initBaseConnection(uri);
  await getControlModels().User.init();
  const t = await createTenantAndToken({ name: 'Km SA', dbName: 'tenant_kmveh' });
  admin = t.auth;
  // Operador del MISMO tenant.
  const { User } = getControlModels();
  const u = await User.create({ email: 'op@km.com', passwordHash: await hashPassword('x'), tenantId: t.tenant._id, role: 'operator' });
  const token = signAccessToken({ userId: String(u._id), tenantId: String(t.tenant._id), dbName: 'tenant_kmveh', role: 'operator' });
  operador = { Authorization: `Bearer ${token}` };
});

afterAll(async () => {
  await closeControlPlane();
  await closeAll();
  await mongod.stop();
});

const crear = async (mobile, plate, kilometers = 1000) =>
  (await request(app).post('/api/vehicles').set(admin)
    .send({ brand: 'Scania', mobile, licensePlate: plate, kilometers, axles: [{ type: 'simple' }] })).body;
const patchKm = (id, who, body) => request(app).patch(`/api/vehicles/${id}/kilometers`).set(who).send(body);
const historial = async (id) => (await request(app).get(`/api/vehicles/${id}/history`).set(admin)).body;

describe('PATCH /api/vehicles/:id/kilometers', () => {
  it('un operador puede subir los km y queda entrada Km', async () => {
    const v = await crear('K1', 'KMV101');
    const res = await patchKm(v._id, operador, { kilometers: 2500 });
    expect(res.status).toBe(200);
    expect(res.body.kilometers).toBe(2500);
    const e = (await historial(v._id)).find((x) => x.type === 'Km');
    expect(e.changes).toEqual([{ field: 'kilometers', antes: 1000, despues: 2500 }]);
  });

  it('el mismo valor responde 200 sin entrada', async () => {
    const v = await crear('K2', 'KMV102');
    const res = await patchKm(v._id, operador, { kilometers: 1000 });
    expect(res.status).toBe(200);
    expect((await historial(v._id)).filter((x) => x.type === 'Km')).toHaveLength(0);
  });

  it('un operador no puede bajar: 403 en kilometers', async () => {
    const v = await crear('K3', 'KMV103');
    const res = await patchKm(v._id, operador, { kilometers: 10 });
    expect(res.status).toBe(403);
    expect(res.body.field).toBe('kilometers');
    expect(res.body.code).toBe('FORBIDDEN');
    expect(res.body.message).toBe('No tenés permiso para bajar los km del vehículo.');
  });

  it('un admin sin motivo: 400 en reason', async () => {
    const v = await crear('K4', 'KMV104');
    const res = await patchKm(v._id, admin, { kilometers: 10 });
    expect(res.status).toBe(400);
    expect(res.body.field).toBe('reason');
    expect(res.body.message).toBe('Para bajar los km hay que indicar un motivo.');
  });

  it('un admin con motivo baja y queda el motivo en la entrada', async () => {
    const v = await crear('K5', 'KMV105');
    const res = await patchKm(v._id, admin, { kilometers: 400, reason: 'Odómetro mal cargado' });
    expect(res.status).toBe(200);
    expect(res.body.kilometers).toBe(400);
    const e = (await historial(v._id)).find((x) => x.type === 'Km');
    expect(e.reason).toBe('Odómetro mal cargado');
    expect(e.changes[0]).toEqual({ field: 'kilometers', antes: 1000, despues: 400 });
  });

  it('rechaza decimales, negativos y valores sobre el techo', async () => {
    const v = await crear('K6', 'KMV106');
    expect((await patchKm(v._id, admin, { kilometers: 1.5 })).status).toBe(400);
    expect((await patchKm(v._id, admin, { kilometers: -1 })).status).toBe(400);
    expect((await patchKm(v._id, admin, { kilometers: 2_000_000 })).status).toBe(400);
  });

  it('404 en un vehículo inexistente', async () => {
    const res = await patchKm('64b7f000000000000000a000', admin, { kilometers: 5 });
    expect(res.status).toBe(404);
  });
});

describe('km por la vía de configurar ejes', () => {
  it('bajar los km ahí sin ser admin con motivo se ignora', async () => {
    const v = await crear('K7', 'KMV107');
    const res = await request(app).patch(`/api/vehicles/${v._id}/axles`).set(operador)
      .send({ axles: [{ type: 'simple' }], kilometers: 5 });
    expect(res.status).toBe(200);
    expect(res.body.kilometers).toBe(1000);
  });

  it('subirlos ahí funciona y deja entrada Km', async () => {
    const v = await crear('K8', 'KMV108');
    const res = await request(app).patch(`/api/vehicles/${v._id}/axles`).set(operador)
      .send({ axles: [{ type: 'simple' }], kilometers: 3000 });
    expect(res.body.kilometers).toBe(3000);
    expect((await historial(v._id)).some((x) => x.type === 'Km')).toBe(true);
  });
});
