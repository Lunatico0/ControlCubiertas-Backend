import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import app from '../../app.js';
import { connectControlPlane, getControlModels, closeControlPlane } from '../../db/controlPlane.js';
import { initBaseConnection, closeAll } from '../../db/tenantConnections.js';
import { createTenantAndToken } from '../helpers/tenantAuth.js';
import { crearUsuarioConPermisos, todosMenos } from '../helpers/permisos.js';
import { ALL_PERMISSIONS } from '../../utils/permissions.js';

// Cada endpoint de tires, vehicles, orders y del panel exige SU permiso. Para cada fila:
//  - con TODOS los permisos menos el exigido => 403 FORBIDDEN;
//  - con SOLO el exigido => el middleware deja pasar (cualquier status que no sea FORBIDDEN:
//    el body de la fila es mínimo a propósito, el negocio puede responder 400/404).

let mongod;
let tenant;
let vehicleId;
let tireId;
const FAKE = '64b000000000000000000001';

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'test-access-secret';
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  await connectControlPlane(uri);
  initBaseConnection(uri);
  await getControlModels().User.init();
  const t = await createTenantAndToken({ name: 'Perm SA', dbName: 'tenant_permisos_ep' });
  tenant = t.tenant;
  const v = await request(app).post('/api/vehicles').set(t.auth)
    .send({ brand: 'Scania', mobile: 'P1', licensePlate: 'PER101', kilometers: 1000, axles: [{ type: 'simple' }] });
  vehicleId = v.body._id;
  const ti = await request(app).post('/api/tires').set(t.auth)
    .send({ status: 'Nueva', code: 1, brand: 'Pirelli', pattern: 'X', serialNumber: 'S1', size: '295', orderNumber: '2026-000199' });
  tireId = ti.body._id;
});

afterAll(async () => {
  await closeControlPlane();
  await closeAll();
  await mongod.stop();
});

const filas = () => [
  // tires.view
  ['tires.view', 'GET', '/api/tires'],
  ['tires.view', 'GET', '/api/tires/$T'],
  ['tires.view', 'GET', '/api/tires/next-number'],
  ['tires.view', 'GET', '/api/orders/check/2025-000123'],
  // tires.create
  ['tires.create', 'POST', '/api/tires', {}],
  // tires.mount
  ['tires.mount', 'PATCH', '/api/tires/$T/assign', {}],
  ['tires.mount', 'PATCH', '/api/tires/$T/unassign', {}],
  ['tires.mount', 'PUT', '/api/vehicles/$V', { tires: [] }],
  // tires.edit (estado destino con rol stock, y correccion de datos)
  ['tires.edit', 'PATCH', '/api/tires/$T/status', { status: '1er Recapado', orderNumber: '2026-000199' }],
  ['tires.edit', 'PATCH', '/api/tires/$T/correct', {}],
  // tires.recap (destino con rol recap)
  ['tires.recap', 'PATCH', '/api/tires/$T/status', { status: 'A recapar', orderNumber: '2026-000199' }],
  // tires.discard (destino con rol discard)
  ['tires.discard', 'PATCH', '/api/tires/$T/status', { status: 'Descartada', orderNumber: '2026-000199' }],
  // tires.correct
  ['tires.correct', 'PATCH', `/api/tires/$T/history/${FAKE}`, {}],
  ['tires.correct', 'POST', `/api/tires/$T/history/${FAKE}/undo`, {}],
  // vehicles.view
  ['vehicles.view', 'GET', '/api/vehicles'],
  ['vehicles.view', 'GET', '/api/vehicles/types'],
  ['vehicles.view', 'GET', '/api/vehicles/$V'],
  ['vehicles.view', 'GET', '/api/vehicles/$V/positions'],
  ['vehicles.view', 'GET', '/api/vehicles/$V/history'],
  // vehicles.create
  ['vehicles.create', 'POST', '/api/vehicles', {}],
  ['vehicles.create', 'POST', '/api/vehicles/types', {}],
  // vehicles.edit
  ['vehicles.edit', 'PUT', '/api/vehicles/details/$V', {}],
  ['vehicles.edit', 'PATCH', '/api/vehicles/$V/axles', {}],
  // vehicles.km
  ['vehicles.km', 'PATCH', '/api/vehicles/$V/kilometers', { kilometers: 1000 }],
  ['vehicles.km', 'PATCH', '/api/vehicles/$V/service', { outOfService: false }],
  // receipts / reports / company del panel
  ['receipts.list', 'GET', '/api/admin/receipts'],
  ['receipts.design', 'PATCH', '/api/admin/company', { receiptDesign: { accent: '#111111' } }],
  ['reports.view', 'GET', '/api/admin/summary'],
  ['reports.view', 'GET', '/api/admin/reports'],
  ['reports.view', 'GET', '/api/admin/reports/vehicles'],
  ['reports.view', 'GET', `/api/admin/reports/vehicles/${FAKE}/wear`],
  ['company.view', 'GET', '/api/admin/company'],
  ['company.edit', 'PATCH', '/api/admin/company', { name: 'Perm SA' }],
  // usuarios
  ['users.view', 'GET', '/api/admin/users'],
  ['users.manage', 'POST', '/api/admin/users', { email: 'no-es-email' }],
  ['users.manage', 'PATCH', `/api/admin/users/${FAKE}/status`, { status: 'active' }],
  ['users.manage', 'POST', `/api/admin/users/${FAKE}/reset-password`, {}],
  ['users.permissions', 'PATCH', `/api/admin/users/${FAKE}`, { permissions: [] }],
];

const resolver = (ruta) => ruta.replace(/\$T/g, tireId).replace(/\$V/g, vehicleId);

const llamar = (metodo, ruta, auth, body) => {
  const r = request(app)[metodo.toLowerCase()](resolver(ruta)).set(auth);
  return body === undefined || body === null ? r : r.send(body);
};

describe('cada endpoint exige su permiso', () => {
  it.each(filas().map((f) => [`${f[0]} ${f[1]} ${f[2].replace(/[0-9a-f]{24}/g, ':id').replace(/\$[TV]/g, ':id')}`, f[0], f[1], f[2], f[3] ?? null]))(
    '%s',
    async (_t, permiso, metodo, ruta, body) => {
      const sin = await crearUsuarioConPermisos(tenant, { permissions: todosMenos(permiso) });
      const no = await llamar(metodo, ruta, sin.auth, body);
      expect(no.status).toBe(403);
      expect(no.body.code).toBe('FORBIDDEN');
      // La fila de la llave responde con el mensaje propio de la regla, no el genérico.
      if (permiso !== 'users.permissions') expect(no.body.message).toBe('No tenés permiso para esta acción');

      // La llave exige users.view y users.manage (dependencias): sola no es un set válido.
      const conjunto = permiso === 'users.permissions' ? ['users.view', 'users.manage', permiso] : [permiso];
      const solo = await crearUsuarioConPermisos(tenant, { permissions: conjunto });
      const si = await llamar(metodo, ruta, solo.auth, body);
      expect(si.body.code).not.toBe('FORBIDDEN');
    }
  );

  it('las claves sin endpoint propio son las que se resuelven en el front o dentro del controller', () => {
    const cubiertas = new Set(filas().map((f) => f[0]));
    const sinEndpoint = ALL_PERMISSIONS.filter((k) => !cubiertas.has(k));
    expect(sinEndpoint.sort()).toEqual(['receipts.reprint', 'reports.export', 'vehicles.kmDown']);
  });
});

describe('PATCH /api/tires/:id/status resuelve el permiso por el ROL del estado destino', () => {
  it('un estado de rol stock con tires.discard pero sin tires.edit: 403', async () => {
    const u = await crearUsuarioConPermisos(tenant, { permissions: ['tires.view', 'tires.discard', 'tires.recap'] });
    const r = await llamar('PATCH', `/api/tires/${tireId}/status`, u.auth, { status: '2do Recapado', orderNumber: '2026-000199' });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('FORBIDDEN');
  });

  it('recibir del recapado (origen recap, destino stock) lo cubre tires.recap', async () => {
    const t2 = await createTenantAndToken({ name: 'Perm Recap', dbName: 'tenant_permisos_recap' });
    const ti = await request(app).post('/api/tires').set(t2.auth)
      .send({ status: 'Nueva', code: 7, brand: 'Pirelli', pattern: 'X', serialNumber: 'R7', size: '295', orderNumber: '2026-000199' });
    const id = ti.body._id;
    const op = await crearUsuarioConPermisos(t2.tenant, { permissions: ['tires.view', 'tires.recap'] });
    const manda = await llamar('PATCH', `/api/tires/${id}/status`, op.auth, { status: 'A recapar', orderNumber: '2026-000199' });
    expect(manda.status).toBe(200);
    const recibe = await llamar('PATCH', `/api/tires/${id}/status`, op.auth, { status: '1er Recapado', orderNumber: '2026-000199' });
    expect(recibe.status).toBe(200);
  });

  it('un estado inexistente cae en tires.edit (y el negocio responde 400)', async () => {
    const u = await crearUsuarioConPermisos(tenant, { permissions: ['tires.view', 'tires.edit'] });
    const r = await llamar('PATCH', `/api/tires/${tireId}/status`, u.auth, { status: 'Inventado', orderNumber: '2026-000199' });
    expect(r.status).toBe(400);
  });
});

describe('PATCH /api/vehicles/:id/kilometers: bajar km exige vehicles.kmDown ademas de vehicles.km', () => {
  let t;
  beforeAll(async () => {
    t = await createTenantAndToken({ name: 'Perm Km', dbName: 'tenant_permisos_km' });
  });
  const nuevo = async (mobile, plate) =>
    (await request(app).post('/api/vehicles').set(t.auth)
      .send({ brand: 'Scania', mobile, licensePlate: plate, kilometers: 1000, axles: [{ type: 'simple' }] })).body._id;

  it('con vehicles.km sin kmDown: sube bien y bajar da 403 FORBIDDEN', async () => {
    const id = await nuevo('KM1', 'PKM101');
    const u = await crearUsuarioConPermisos(t.tenant, { permissions: ['vehicles.view', 'vehicles.km'] });
    expect((await llamar('PATCH', `/api/vehicles/${id}/kilometers`, u.auth, { kilometers: 2000 })).status).toBe(200);
    const baja = await llamar('PATCH', `/api/vehicles/${id}/kilometers`, u.auth, { kilometers: 10, reason: 'x' });
    expect(baja.status).toBe(403);
    expect(baja.body.code).toBe('FORBIDDEN');
  });

  it('con kmDown pero sin motivo: 400 en reason; con motivo: baja', async () => {
    const id = await nuevo('KM2', 'PKM102');
    const u = await crearUsuarioConPermisos(t.tenant, { permissions: ['vehicles.view', 'vehicles.km', 'vehicles.kmDown'] });
    const sinMotivo = await llamar('PATCH', `/api/vehicles/${id}/kilometers`, u.auth, { kilometers: 10 });
    expect(sinMotivo.status).toBe(400);
    expect(sinMotivo.body.field).toBe('reason');
    const ok = await llamar('PATCH', `/api/vehicles/${id}/kilometers`, u.auth, { kilometers: 10, reason: 'Odometro mal cargado' });
    expect(ok.status).toBe(200);
  });
});

describe('PATCH /api/admin/company segun lo que trae el body', () => {
  it('solo receiptDesign: alcanza con receipts.design (sin company.edit)', async () => {
    const u = await crearUsuarioConPermisos(tenant, { permissions: ['receipts.design'] });
    const r = await llamar('PATCH', '/api/admin/company', u.auth, { receiptDesign: { accent: '#222222' } });
    expect(r.status).toBe(200);
  });

  it('receiptDesign mas otro campo: exige las dos', async () => {
    const soloDiseno = await crearUsuarioConPermisos(tenant, { permissions: ['receipts.design'] });
    const r1 = await llamar('PATCH', '/api/admin/company', soloDiseno.auth, { name: 'X', receiptDesign: { accent: '#222222' } });
    expect(r1.status).toBe(403);
    const soloEdit = await crearUsuarioConPermisos(tenant, { permissions: ['company.view', 'company.edit'] });
    const r2 = await llamar('PATCH', '/api/admin/company', soloEdit.auth, { name: 'X', receiptDesign: { accent: '#222222' } });
    expect(r2.status).toBe(403);
  });

  it('company.edit sin receiptDesign cambia datos', async () => {
    const u = await crearUsuarioConPermisos(tenant, { permissions: ['company.view', 'company.edit'] });
    const r = await llamar('PATCH', '/api/admin/company', u.auth, { phone: '123' });
    expect(r.status).toBe(200);
  });
});

describe('/api/company (lectura de la operativa) sigue abierto a cualquier usuario autenticado', () => {
  it('un usuario sin ningun permiso lo lee', async () => {
    const u = await crearUsuarioConPermisos(tenant, { permissions: [] });
    expect((await request(app).get('/api/company').set(u.auth)).status).toBe(200);
  });
});

describe('el permiso se lee de la base en cada request, no del token', () => {
  it('sacarle un permiso rige en la siguiente request con el mismo token', async () => {
    const u = await crearUsuarioConPermisos(tenant, { permissions: ['tires.view'] });
    expect((await request(app).get('/api/tires').set(u.auth)).status).toBe(200);
    await getControlModels().User.updateOne({ _id: u.user._id }, { $set: { permissions: [] } });
    const r = await request(app).get('/api/tires').set(u.auth);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('FORBIDDEN');
  });

  it('un token que dice tenant-admin no da permisos si la base dice otra cosa', async () => {
    const u = await crearUsuarioConPermisos(tenant, { permissions: [], role: 'tenant-admin' });
    expect((await request(app).get('/api/admin/users').set(u.auth)).status).toBe(403);
  });

  it('usuario inactivo con el token vivo: 401 USER_INACTIVE', async () => {
    const u = await crearUsuarioConPermisos(tenant, { permissions: ['tires.view'] });
    await getControlModels().User.updateOne({ _id: u.user._id }, { $set: { status: 'inactive' } });
    const r = await request(app).get('/api/tires').set(u.auth);
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('USER_INACTIVE');
  });

  it('usuario borrado con el token vivo: 401 USER_INACTIVE', async () => {
    const u = await crearUsuarioConPermisos(tenant, { permissions: ['tires.view'] });
    await getControlModels().User.deleteOne({ _id: u.user._id });
    const r = await request(app).get('/api/tires').set(u.auth);
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('USER_INACTIVE');
  });

  it('un documento viejo sin permissions funciona por derivacion de su rol', async () => {
    const op = await crearUsuarioConPermisos(tenant, { permissions: undefined, role: 'operator' });
    expect((await request(app).get('/api/tires').set(op.auth)).status).toBe(200);
    expect((await request(app).get('/api/admin/users').set(op.auth)).status).toBe(403);
    const admin = await crearUsuarioConPermisos(tenant, { permissions: undefined, role: 'tenant-admin' });
    expect((await request(app).get('/api/admin/users').set(admin.auth)).status).toBe(200);
  });
});
