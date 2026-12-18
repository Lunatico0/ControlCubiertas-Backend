import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import app from '../../app.js';
import { connectControlPlane, getControlModels, closeControlPlane } from '../../db/controlPlane.js';
import { initBaseConnection, closeAll } from '../../db/tenantConnections.js';
import { createTenantAndToken } from '../helpers/tenantAuth.js';
import { crearUsuarioConPermisos } from '../helpers/permisos.js';
import { ALL_PERMISSIONS, PERMISSION_TEMPLATES, LEGACY_ROLE_PERMISSIONS } from '../../utils/permissions.js';

// Gestion de usuarios y permisos: las 4 reglas de "la llave" (users.permissions), el default
// de plantilla, la compatibilidad con el campo `role` y /api/auth/me.

let mongod;
let n = 0;

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'test-access-secret';
  process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  await connectControlPlane(uri);
  initBaseConnection(uri);
  await getControlModels().User.init();
});

afterAll(async () => {
  await closeControlPlane();
  await closeAll();
  await mongod.stop();
});

const plantilla = (k) => PERMISSION_TEMPLATES.find((t) => t.key === k).permissions;
const MENSAJE_ULTIMA = 'Tiene que quedar al menos una persona que pueda dar permisos';
const MENSAJE_AUTO = 'No podés quitarte a vos mismo la llave de gestionar usuarios y permisos';

// Tenant nuevo con un admin (los 22 por derivacion, como siempre en createTenantAndToken).
async function escenario() {
  n += 1;
  const t = await createTenantAndToken({ name: `Llave ${n}`, dbName: `tenant_llave_${n}` });
  const post = (body, auth = t.auth) => request(app).post('/api/admin/users').set(auth).send(body);
  const patch = (id, body, auth = t.auth) => request(app).patch(`/api/admin/users/${id}`).set(auth).send(body);
  const estado = (id, status, auth = t.auth) => request(app).patch(`/api/admin/users/${id}/status`).set(auth).send({ status });
  const mail = (p) => `${p}${n}@llave.com`;
  return { ...t, post, patch, estado, mail };
}

describe('POST /api/admin/users', () => {
  it('sin permissions ni role: plantilla operario, rol calculado operator', async () => {
    const s = await escenario();
    const r = await s.post({ email: s.mail('a') });
    expect(r.status).toBe(201);
    expect(r.body.tempPassword).toBeTruthy();
    expect(r.body.user.permissions).toEqual(plantilla('operario'));
    expect(r.body.user.role).toBe('operator');
    expect(r.body.user.passwordHash).toBeUndefined();
  });

  it('con permissions: los guarda en el orden del catalogo y calcula el rol', async () => {
    const s = await escenario();
    const r = await s.post({ email: s.mail('a'), permissions: ['vehicles.view', 'tires.view'] });
    expect(r.status).toBe(201);
    expect(r.body.user.permissions).toEqual(['tires.view', 'vehicles.view']);
    expect(r.body.user.role).toBe('operator');
    const conLlave = await s.post({ email: s.mail('b'), permissions: [...ALL_PERMISSIONS] });
    expect(conLlave.body.user.role).toBe('tenant-admin');
  });

  it('role legacy sin permissions: tenant-admin => todos, operator => lo que el operario hacía antes', async () => {
    const s = await escenario();
    const a = await s.post({ email: s.mail('a'), role: 'tenant-admin' });
    expect(a.body.user.permissions).toEqual(plantilla('administracion'));
    expect(a.body.user.role).toBe('tenant-admin');
    const o = await s.post({ email: s.mail('o'), role: 'operator' });
    expect(o.body.user.permissions).toEqual(LEGACY_ROLE_PERMISSIONS.operator);
  });

  it('si vienen permissions, el role legacy se ignora', async () => {
    const s = await escenario();
    const r = await s.post({ email: s.mail('a'), role: 'tenant-admin', permissions: ['tires.view'] });
    expect(r.body.user.permissions).toEqual(['tires.view']);
    expect(r.body.user.role).toBe('operator');
  });

  it('regla 4: clave desconocida o dependencia faltante: 400', async () => {
    const s = await escenario();
    const desconocida = await s.post({ email: s.mail('a'), permissions: ['tires.volar'] });
    expect(desconocida.status).toBe(400);
    expect(desconocida.body.message).toMatch(/desconocido/i);
    const dependencia = await s.post({ email: s.mail('b'), permissions: ['tires.create'] });
    expect(dependencia.status).toBe(400);
    expect(dependencia.body.message).toMatch(/exige/i);
  });

  it('permissions con alguien sin la llave: 403 FORBIDDEN', async () => {
    const s = await escenario();
    const gestor = await crearUsuarioConPermisos(s.tenant, { permissions: ['users.view', 'users.manage', 'tires.view'] });
    const r = await s.post({ email: s.mail('a'), permissions: ['tires.view'] }, gestor.auth);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('FORBIDDEN');
    const conRole = await s.post({ email: s.mail('b'), role: 'tenant-admin' }, gestor.auth);
    expect(conRole.status).toBe(403);
  });

  it('sin la llave y sin permissions: el default se recorta a lo que el actor tiene', async () => {
    const s = await escenario();
    const gestor = await crearUsuarioConPermisos(s.tenant, { permissions: ['users.view', 'users.manage', 'tires.view', 'tires.create'] });
    const r = await s.post({ email: s.mail('a') }, gestor.auth);
    expect(r.status).toBe(201);
    expect(r.body.user.permissions).toEqual(['tires.view', 'tires.create']);
  });

  it('regla 3: no se puede dar lo que no se tiene', async () => {
    const s = await escenario();
    const jefe = await crearUsuarioConPermisos(s.tenant, {
      permissions: ['users.view', 'users.manage', 'users.permissions', 'tires.view'],
    });
    const r = await s.post({ email: s.mail('a'), permissions: ['tires.view', 'vehicles.view'] }, jefe.auth);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('FORBIDDEN');
    expect(r.body.message).toMatch(/no tenés/i);
    const ok = await s.post({ email: s.mail('b'), permissions: ['tires.view'] }, jefe.auth);
    expect(ok.status).toBe(201);
  });

  it('el documento queda con permissions persistidos y role sincronizado', async () => {
    const s = await escenario();
    const r = await s.post({ email: s.mail('a'), permissions: ['tires.view'] });
    const doc = await getControlModels().User.findById(r.body.user._id).lean();
    expect(doc.permissions).toEqual(['tires.view']);
    expect(doc.role).toBe('operator');
  });
});

describe('PATCH /api/admin/users/:id', () => {
  it('name solo con users.manage (sin la llave): 200', async () => {
    const s = await escenario();
    const objetivo = await crearUsuarioConPermisos(s.tenant, { permissions: ['tires.view'] });
    const gestor = await crearUsuarioConPermisos(s.tenant, { permissions: ['users.view', 'users.manage'] });
    const r = await s.patch(objetivo.user._id, { name: 'Nuevo Nombre' }, gestor.auth);
    expect(r.status).toBe(200);
    expect(r.body.name).toBe('Nuevo Nombre');
    expect(r.body.permissions).toEqual(['tires.view']);
  });

  it('permissions sin la llave: 403 FORBIDDEN, y role legacy tambien', async () => {
    const s = await escenario();
    const objetivo = await crearUsuarioConPermisos(s.tenant, { permissions: ['tires.view'] });
    const gestor = await crearUsuarioConPermisos(s.tenant, { permissions: ['users.view', 'users.manage'] });
    const r = await s.patch(objetivo.user._id, { permissions: ['tires.view', 'vehicles.view'] }, gestor.auth);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('FORBIDDEN');
    expect((await s.patch(objetivo.user._id, { role: 'tenant-admin' }, gestor.auth)).status).toBe(403);
  });

  it('con la llave guarda permissions y sincroniza el role (con y sin la llave)', async () => {
    const s = await escenario();
    const objetivo = await crearUsuarioConPermisos(s.tenant, { permissions: ['tires.view'] });
    const sube = await s.patch(objetivo.user._id, { permissions: [...ALL_PERMISSIONS] });
    expect(sube.status).toBe(200);
    expect(sube.body.permissions).toEqual(ALL_PERMISSIONS);
    expect(sube.body.role).toBe('tenant-admin');
    const baja = await s.patch(objetivo.user._id, { permissions: ['tires.view'] });
    expect(baja.body.role).toBe('operator');
    const doc = await getControlModels().User.findById(objetivo.user._id).lean();
    expect(doc.role).toBe('operator');
    expect(doc.permissions).toEqual(['tires.view']);
  });

  it('regla 4: set inconsistente 400', async () => {
    const s = await escenario();
    const objetivo = await crearUsuarioConPermisos(s.tenant, { permissions: ['tires.view'] });
    const r = await s.patch(objetivo.user._id, { permissions: ['vehicles.kmDown'] });
    expect(r.status).toBe(400);
  });

  it('regla 3: solo se pueden AGREGAR permisos que el actor tiene; sacar esta permitido', async () => {
    const s = await escenario();
    const jefe = await crearUsuarioConPermisos(s.tenant, {
      permissions: ['users.view', 'users.manage', 'users.permissions', 'tires.view'],
    });
    const objetivo = await crearUsuarioConPermisos(s.tenant, { permissions: ['tires.view', 'vehicles.view', 'vehicles.km'] });
    const da = await s.patch(objetivo.user._id, { permissions: ['tires.view', 'vehicles.view', 'vehicles.km', 'tires.create'] }, jefe.auth);
    expect(da.status).toBe(403);
    expect(da.body.code).toBe('FORBIDDEN');
    // Quitar vehicles.km (que el jefe no tiene) si se puede.
    const quita = await s.patch(objetivo.user._id, { permissions: ['tires.view', 'vehicles.view'] }, jefe.auth);
    expect(quita.status).toBe(200);
    // Y dejar intacto lo que ya tenia, aunque el jefe no lo tenga, tampoco cuenta como "dar".
    const igual = await s.patch(objetivo.user._id, { permissions: ['tires.view', 'vehicles.view'], name: 'X' }, jefe.auth);
    expect(igual.status).toBe(200);
  });

  it('regla 2: nadie se saca la llave a si mismo (mensaje exacto)', async () => {
    const s = await escenario();
    const otro = await crearUsuarioConPermisos(s.tenant, { permissions: [...ALL_PERMISSIONS] });
    const r = await s.patch(s.user._id, { permissions: ['tires.view'] });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe(MENSAJE_AUTO);
    const conRole = await s.patch(s.user._id, { role: 'operator' });
    expect(conRole.status).toBe(400);
    expect(conRole.body.message).toBe(MENSAJE_AUTO);
    // Con otra persona con llave si puede sacarsela a OTRO.
    const alOtro = await s.patch(otro.user._id, { permissions: ['tires.view'] });
    expect(alOtro.status).toBe(200);
  });

  it('un usuario de otro tenant no se toca: 400 Usuario no encontrado', async () => {
    const s = await escenario();
    const otroTenant = await escenario();
    const r = await s.patch(otroTenant.user._id, { name: 'Hack' });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('Usuario no encontrado');
  });

  it('un cambio de permisos rige en la siguiente request, sin esperar al token', async () => {
    const s = await escenario();
    const op = await crearUsuarioConPermisos(s.tenant, { permissions: ['tires.view'] });
    expect((await request(app).get('/api/tires').set(op.auth)).status).toBe(200);
    await s.patch(op.user._id, { permissions: ['vehicles.view'] });
    expect((await request(app).get('/api/tires').set(op.auth)).status).toBe(403);
    expect((await request(app).get('/api/vehicles').set(op.auth)).status).toBe(200);
  });
});

describe('PATCH /api/admin/users/:id/status: regla 1 (siempre queda alguien con la llave)', () => {
  it('desactivar al unico con la llave: 400 con el mensaje exacto', async () => {
    const s = await escenario();
    const r = await s.estado(s.user._id, 'inactive');
    expect(r.status).toBe(400);
    expect(r.body.message).toBe(MENSAJE_ULTIMA);
    expect((await getControlModels().User.findById(s.user._id)).status).toBe('active');
  });

  it('si hay otro activo con la llave, se puede desactivar a uno', async () => {
    const s = await escenario();
    const otro = await crearUsuarioConPermisos(s.tenant, { permissions: [...ALL_PERMISSIONS] });
    const r = await s.estado(otro.user._id, 'inactive');
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('inactive');
    // Ahora el unico es el admin: no se puede desactivar.
    expect((await s.estado(s.user._id, 'inactive')).status).toBe(400);
  });

  it('un usuario con la llave pero INACTIVO no cuenta como respaldo', async () => {
    const s = await escenario();
    await crearUsuarioConPermisos(s.tenant, { permissions: [...ALL_PERMISSIONS], status: 'inactive' });
    expect((await s.estado(s.user._id, 'inactive')).status).toBe(400);
  });

  it('desactivar a alguien sin la llave siempre se puede', async () => {
    const s = await escenario();
    const op = await crearUsuarioConPermisos(s.tenant, { permissions: ['tires.view'] });
    expect((await s.estado(op.user._id, 'inactive')).status).toBe(200);
  });

  it('un documento viejo tenant-admin sin permissions cuenta como poseedor de la llave', async () => {
    const s = await escenario();
    const viejo = await crearUsuarioConPermisos(s.tenant, { permissions: undefined, role: 'tenant-admin' });
    expect((await s.estado(viejo.user._id, 'inactive')).status).toBe(200);
    expect((await s.estado(s.user._id, 'inactive')).status).toBe(400);
  });

  it('desactivar o reactivar requiere users.manage', async () => {
    const s = await escenario();
    const sinManage = await crearUsuarioConPermisos(s.tenant, { permissions: ['users.view'] });
    expect((await s.estado(s.user._id, 'inactive', sinManage.auth)).status).toBe(403);
  });
});

describe('GET /api/admin/users', () => {
  it('devuelve permissions efectivos (array) y role calculado, tambien para un doc viejo', async () => {
    const s = await escenario();
    await crearUsuarioConPermisos(s.tenant, { permissions: ['tires.view'] });
    await crearUsuarioConPermisos(s.tenant, { permissions: undefined, role: 'operator' });
    const r = await request(app).get('/api/admin/users').set(s.auth);
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(3);
    for (const u of r.body) {
      expect(Array.isArray(u.permissions)).toBe(true);
      expect(u.passwordHash).toBeUndefined();
    }
    const viejo = r.body.find((u) => u.permissions.length === LEGACY_ROLE_PERMISSIONS.operator.length);
    expect(viejo.role).toBe('operator');
    const admin = r.body.find((u) => String(u._id) === String(s.user._id));
    expect(admin.permissions).toEqual(ALL_PERMISSIONS);
    expect(admin.role).toBe('tenant-admin');
  });
});

describe('/api/auth: sesion con permisos', () => {
  it('GET /api/auth/me devuelve el usuario con permisos frescos de la base', async () => {
    const s = await escenario();
    const op = await crearUsuarioConPermisos(s.tenant, { permissions: ['tires.view'], name: 'Op Uno' });
    const r1 = await request(app).get('/api/auth/me').set(op.auth);
    expect(r1.status).toBe(200);
    expect(r1.body).toEqual({
      id: String(op.user._id),
      email: op.user.email,
      name: 'Op Uno',
      role: 'operator',
      permissions: ['tires.view'],
      tenantId: String(s.tenant._id),
      mustChangePassword: false,
    });
    await s.patch(op.user._id, { permissions: ['tires.view', 'vehicles.view'] });
    const r2 = await request(app).get('/api/auth/me').set(op.auth);
    expect(r2.body.permissions).toEqual(['tires.view', 'vehicles.view']);
  });

  it('GET /api/auth/me sin token 401; usuario inactivo 401 USER_INACTIVE', async () => {
    const s = await escenario();
    expect((await request(app).get('/api/auth/me')).status).toBe(401);
    const op = await crearUsuarioConPermisos(s.tenant, { permissions: ['tires.view'], status: 'inactive' });
    const r = await request(app).get('/api/auth/me').set(op.auth);
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('USER_INACTIVE');
  });

  it('GET /api/auth/me de un doc viejo resuelve por derivacion', async () => {
    const s = await escenario();
    const viejo = await crearUsuarioConPermisos(s.tenant, { permissions: undefined, role: 'operator' });
    const r = await request(app).get('/api/auth/me').set(viejo.auth);
    expect(r.body.permissions).toEqual(expect.arrayContaining(LEGACY_ROLE_PERMISSIONS.operator));
    expect(r.body.permissions).toHaveLength(LEGACY_ROLE_PERMISSIONS.operator.length);
  });

  it('login devuelve permissions y role calculado; el JWT lleva el role calculado', async () => {
    const s = await escenario();
    const op = await crearUsuarioConPermisos(s.tenant, { permissions: ['tires.view'], email: `login${n}@llave.com` });
    const r = await request(app).post('/api/auth/login').send({ email: op.user.email, password: 'pass' });
    expect(r.status).toBe(200);
    expect(r.body.user.permissions).toEqual(['tires.view']);
    expect(r.body.user.role).toBe('operator');
    expect(r.body.user.id).toBeTruthy();
    const refresh = await request(app).post('/api/auth/refresh').send({ refreshToken: r.body.refreshToken });
    expect(refresh.body.user.permissions).toEqual(['tires.view']);
  });
});

describe('users.manage sin la llave no puede tocar a quien la tiene', () => {
  const MANAGE_SIN_LLAVE = ['users.view', 'users.manage'];

  it('no resetea la clave de un usuario con la llave (403) pero si la de uno comun', async () => {
    const s = await escenario();
    const gestor = await crearUsuarioConPermisos(s.tenant, { permissions: MANAGE_SIN_LLAVE });
    const comun = await crearUsuarioConPermisos(s.tenant, { permissions: ['tires.view'] });

    const aLlave = await request(app).post(`/api/admin/users/${s.user._id}/reset-password`).set(gestor.auth);
    expect(aLlave.status).toBe(403);
    expect(aLlave.body.code).toBe('FORBIDDEN');
    const aComun = await request(app).post(`/api/admin/users/${comun.user._id}/reset-password`).set(gestor.auth);
    expect(aComun.status).toBe(200);
  });

  it('no desactiva a un usuario con la llave (403) aunque haya otro con llave', async () => {
    const s = await escenario();
    const gestor = await crearUsuarioConPermisos(s.tenant, { permissions: MANAGE_SIN_LLAVE });
    const otraLlave = await crearUsuarioConPermisos(s.tenant, { permissions: ALL_PERMISSIONS });
    const r = await s.estado(otraLlave.user._id, 'inactive', gestor.auth);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('FORBIDDEN');
  });

  it('con la llave si puede resetear a otro con llave', async () => {
    const s = await escenario();
    const otraLlave = await crearUsuarioConPermisos(s.tenant, { permissions: ALL_PERMISSIONS });
    const r = await request(app).post(`/api/admin/users/${otraLlave.user._id}/reset-password`).set(s.auth);
    expect(r.status).toBe(200);
  });
});
