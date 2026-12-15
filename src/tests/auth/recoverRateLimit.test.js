import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';

// El límite se lee de env al importar el middleware: se fija ANTES del import dinámico.
let mongod;
let app;
let closeControlPlane;

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'test-access-secret';
  process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
  process.env.LOGIN_RATE_LIMIT = '3';
  mongod = await MongoMemoryServer.create();
  const cp = await import('../../db/controlPlane.js');
  closeControlPlane = cp.closeControlPlane;
  await cp.connectControlPlane(mongod.getUri());
  app = (await import('../../app.js')).default;
});

afterAll(async () => {
  await closeControlPlane();
  await mongod.stop();
  delete process.env.LOGIN_RATE_LIMIT;
});

describe('rate limit de /api/auth/recover', () => {
  it('responde 429 tras N intentos fallidos', async () => {
    const intento = () => request(app).post('/api/auth/recover').send({ email: 'x@y.com', recoveryCode: 'MALO' });
    for (let i = 0; i < 3; i++) expect((await intento()).status).toBe(400);
    expect((await intento()).status).toBe(429);
  });
});
