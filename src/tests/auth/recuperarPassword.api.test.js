import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import app from '../../app.js';
import { initBaseConnection, closeAll } from '../../db/tenantConnections.js';
import { connectControlPlane, getControlModels, closeControlPlane } from '../../db/controlPlane.js';
import { hashPassword, signAccessToken, signRefreshToken } from '../../services/auth.service.js';
import { generateRecoveryCode, normalizeRecoveryCode } from '../../utils/recoveryCode.js';
import { listUsers, resetPassword as adminResetPassword } from '../../services/userAdmin.service.js';

let mongod;
let tenant;
let tenantPlantilla;
let tenantInactivo;

const MSG_RECOVER = 'Email o código de recuperación incorrectos';
const MSG_RESET = 'El pedido de recuperación venció o ya se usó. Empezá de nuevo.';
const CODE_RE = /^[A-HJKMNP-Z2-9]{4}(-[A-HJKMNP-Z2-9]{4}){3}$/;

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'test-access-secret';
  process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
  mongod = await MongoMemoryServer.create();
  await connectControlPlane(mongod.getUri());
  initBaseConnection(mongod.getUri());
  const { User, Tenant } = getControlModels();
  await User.init();
  tenant = await Tenant.create({ name: 'Rec', dbName: 'tenant_rec' });
  tenantPlantilla = await Tenant.create({ name: 'Plantilla', dbName: 'tenant_rec_plantilla', isDemoTemplate: true });
  tenantInactivo = await Tenant.create({ name: 'Baja', dbName: 'tenant_rec_baja', status: 'suspended' });
});

afterAll(async () => {
  await closeAll();
  await closeControlPlane();
  await mongod.stop();
});

let n = 0;
// Crea un usuario con (opcionalmente) código de recuperación ya generado.
async function crearUsuario({ password = 'clave123', conCodigo = true, tenantId = tenant._id, ...extra } = {}) {
  const { User } = getControlModels();
  const email = `u${++n}@rec.com`;
  const code = generateRecoveryCode();
  const user = await User.create({
    email,
    passwordHash: await hashPassword(password),
    tenantId,
    role: 'operator',
    ...(conCodigo ? { recoveryCodeHash: await bcrypt.hash(normalizeRecoveryCode(code), 4), recoveryCodeCreatedAt: new Date() } : {}),
    ...extra,
  });
  return { user, email, code, password };
}

const recover = (email, recoveryCode) => request(app).post('/api/auth/recover').send({ email, recoveryCode });
const reset = (resetToken, newPassword) => request(app).post('/api/auth/reset-password').send({ resetToken, newPassword });
const login = (email, password) => request(app).post('/api/auth/login').send({ email, password });
const bearer = (t) => ({ Authorization: `Bearer ${t}` });

describe('POST /api/auth/recover', () => {
  it('con el código correcto devuelve un resetToken', async () => {
    const { email, code } = await crearUsuario();
    const res = await recover(email, code);
    expect(res.status).toBe(200);
    expect(typeof res.body.resetToken).toBe('string');
    const claims = jwt.verify(res.body.resetToken, `${process.env.JWT_ACCESS_SECRET}:password-reset`);
    expect(claims.purpose).toBe('password-reset');
    expect(claims.tv).toBe(0);
    expect(claims.exp - claims.iat).toBe(600);
  });

  it('acepta el código en minúsculas y sin guiones', async () => {
    const { email, code } = await crearUsuario();
    const res = await recover(email.toUpperCase(), code.toLowerCase().replace(/-/g, ''));
    expect(res.status).toBe(200);
  });

  it('responde igual (400, mismo mensaje) ante inexistente, inactivo, sin código, código malo, demo y tenant inactivo', async () => {
    const ok = await crearUsuario();
    const inactivo = await crearUsuario({ status: 'inactive' });
    const sinCodigo = await crearUsuario({ conCodigo: false });
    const demo = await crearUsuario({ tenantId: tenantPlantilla._id });
    const tenantBaja = await crearUsuario({ tenantId: tenantInactivo._id });

    const casos = [
      recover('nadie@rec.com', ok.code),
      recover(inactivo.email, inactivo.code),
      recover(sinCodigo.email, generateRecoveryCode()),
      recover(ok.email, generateRecoveryCode()),
      recover(demo.email, demo.code),
      recover(tenantBaja.email, tenantBaja.code),
    ];
    for (const res of await Promise.all(casos)) {
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(MSG_RECOVER);
    }
  });

  it('valida el body', async () => {
    const res = await request(app).post('/api/auth/recover').send({ email: 'a@b.com' });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/auth/reset-password', () => {
  it('cambia la contraseña, deja entrar con la nueva y no con la vieja, y rota el código', async () => {
    const { email, code, password } = await crearUsuario({ mustChangePassword: true });
    const { resetToken } = (await recover(email, code)).body;

    const res = await reset(resetToken, 'nueva-clave-1');
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Contraseña actualizada');
    expect(res.body.recoveryCode).toMatch(CODE_RE);
    expect(res.body.recoveryCode).not.toBe(code);
    expect(res.body.accessToken).toBeUndefined();
    expect(res.body.refreshToken).toBeUndefined();

    const nueva = await login(email, 'nueva-clave-1');
    expect(nueva.status).toBe(200);
    expect(nueva.body.user.mustChangePassword).toBe(false);
    expect((await login(email, password)).status).toBe(401);

    // el código viejo ya no sirve y el nuevo sí
    expect((await recover(email, code)).status).toBe(400);
    expect((await recover(email, res.body.recoveryCode)).status).toBe(200);
  });

  it('el resetToken es de un solo uso', async () => {
    const { email, code } = await crearUsuario();
    const { resetToken } = (await recover(email, code)).body;
    expect((await reset(resetToken, 'primera-clave')).status).toBe(200);
    const again = await reset(resetToken, 'segunda-clave');
    expect(again.status).toBe(400);
    expect(again.body.message).toBe(MSG_RESET);
  });

  it('un resetToken vencido → 400', async () => {
    const { user } = await crearUsuario();
    const vencido = jwt.sign(
      { userId: user._id.toString(), tv: 0, purpose: 'password-reset' },
      `${process.env.JWT_ACCESS_SECRET}:password-reset`,
      { expiresIn: -10 }
    );
    const res = await reset(vencido, 'otra-clave');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(MSG_RESET);
  });

  it('un access o refresh token NO sirve como resetToken', async () => {
    const { user } = await crearUsuario();
    const access = signAccessToken({ userId: user._id.toString(), tenantId: tenant._id.toString(), dbName: 'x', role: 'operator' });
    const refreshT = signRefreshToken({ userId: user._id.toString(), tv: 0 });
    // aun firmado con el secreto derivado, sin purpose no vale
    const sinPurpose = jwt.sign({ userId: user._id.toString(), tv: 0 }, `${process.env.JWT_ACCESS_SECRET}:password-reset`, { expiresIn: '5m' });
    for (const t of [access, refreshT, sinPurpose, 'basura']) {
      const res = await reset(t, 'otra-clave');
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(MSG_RESET);
    }
  });

  it('un resetToken NO sirve como Bearer de acceso ni como refresh token', async () => {
    const { email, code } = await crearUsuario();
    const { resetToken } = (await recover(email, code)).body;
    const acc = await request(app).get('/api/auth/recovery-code').set(bearer(resetToken));
    expect(acc.status).toBe(401);
    const ref = await request(app).post('/api/auth/refresh').send({ refreshToken: resetToken });
    expect(ref.status).toBe(401);
  });

  it('los refresh tokens previos quedan invalidados', async () => {
    const { email, code, password } = await crearUsuario();
    const { refreshToken } = (await login(email, password)).body;
    expect((await request(app).post('/api/auth/refresh').send({ refreshToken })).status).toBe(200);

    const { resetToken } = (await recover(email, code)).body;
    await reset(resetToken, 'clave-recuperada');
    expect((await request(app).post('/api/auth/refresh').send({ refreshToken })).status).toBe(401);
  });

  it('valida el body (password corto)', async () => {
    const res = await reset('x', '123');
    expect(res.status).toBe(400);
  });
});

describe('GET/POST /api/auth/recovery-code', () => {
  it('GET informa si hay código y desde cuándo, sin exponerlo', async () => {
    const con = await crearUsuario();
    const sin = await crearUsuario({ conCodigo: false });
    const tokenCon = (await login(con.email, con.password)).body.accessToken;
    const tokenSin = (await login(sin.email, sin.password)).body.accessToken;

    const a = await request(app).get('/api/auth/recovery-code').set(bearer(tokenCon));
    expect(a.status).toBe(200);
    expect(a.body.hasRecoveryCode).toBe(true);
    expect(a.body.createdAt).toBeTruthy();
    expect(a.body.recoveryCodeHash).toBeUndefined();

    const b = await request(app).get('/api/auth/recovery-code').set(bearer(tokenSin));
    expect(b.body).toEqual({ hasRecoveryCode: false, createdAt: null });
  });

  it('GET sin token → 401', async () => {
    expect((await request(app).get('/api/auth/recovery-code')).status).toBe(401);
  });

  it('POST con la contraseña correcta genera un código nuevo y el anterior deja de valer', async () => {
    const u = await crearUsuario();
    const token = (await login(u.email, u.password)).body.accessToken;
    const res = await request(app).post('/api/auth/recovery-code').set(bearer(token)).send({ currentPassword: u.password });
    expect(res.status).toBe(200);
    expect(res.body.recoveryCode).toMatch(CODE_RE);
    expect((await recover(u.email, u.code)).status).toBe(400);
    expect((await recover(u.email, res.body.recoveryCode)).status).toBe(200);
  });

  it('POST con la contraseña incorrecta → 400', async () => {
    const u = await crearUsuario();
    const token = (await login(u.email, u.password)).body.accessToken;
    const res = await request(app).post('/api/auth/recovery-code').set(bearer(token)).send({ currentPassword: 'mala' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('La contraseña actual es incorrecta');
  });

  it('POST en sesión demo (tenant efímero o plantilla) → 403', async () => {
    const { Tenant } = getControlModels();
    const efimero = await Tenant.create({
      name: 'Demo',
      dbName: 'tenant_demo_aaaaaaaaaaaa',
      demoOf: tenantPlantilla._id,
      demoExpiresAt: new Date(Date.now() + 3600000),
    });
    const u = await crearUsuario({ tenantId: tenantPlantilla._id });
    for (const t of [efimero, tenantPlantilla]) {
      const token = signAccessToken({ userId: u.user._id.toString(), tenantId: t._id.toString(), dbName: t.dbName, role: 'operator' });
      const res = await request(app).post('/api/auth/recovery-code').set(bearer(token)).send({ currentPassword: u.password });
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('No disponible en la demo');
    }
  });
});

describe('change-password y recoveryCode', () => {
  it('el primer ingreso sin código devuelve uno, y queda guardado', async () => {
    const u = await crearUsuario({ conCodigo: false, mustChangePassword: true });
    const token = (await login(u.email, u.password)).body.accessToken;
    const res = await request(app).post('/api/auth/change-password').set(bearer(token)).send({ newPassword: 'definitiva1' });
    expect(res.status).toBe(200);
    expect(res.body.recoveryCode).toMatch(CODE_RE);
    expect((await recover(u.email, res.body.recoveryCode)).status).toBe(200);
  });

  it('un cambio voluntario con código ya existente NO trae ni toca el código', async () => {
    const u = await crearUsuario();
    const token = (await login(u.email, u.password)).body.accessToken;
    const res = await request(app).post('/api/auth/change-password').set(bearer(token)).send({ currentPassword: u.password, newPassword: 'otra-clave' });
    expect(res.status).toBe(200);
    expect(res.body.recoveryCode).toBeUndefined();
    expect((await recover(u.email, u.code)).status).toBe(200);
  });

  it('en sesión demo no genera código', async () => {
    const u = await crearUsuario({ conCodigo: false, tenantId: tenantPlantilla._id });
    const token = (await login(u.email, u.password)).body.accessToken; // clona un tenant demo
    const res = await request(app).post('/api/auth/change-password').set(bearer(token)).send({ currentPassword: u.password, newPassword: 'otra-clave' });
    expect(res.status).toBe(200);
    expect(res.body.recoveryCode).toBeUndefined();
    const { User } = getControlModels();
    expect((await User.findById(u.user._id)).recoveryCodeHash).toBeUndefined();
  });
});

describe('el hash del código no se expone', () => {
  it('listUsers no devuelve recoveryCodeHash ni passwordHash', async () => {
    await crearUsuario();
    const users = await listUsers(tenant._id);
    expect(users.length).toBeGreaterThan(0);
    for (const u of users) {
      expect(u.toObject().recoveryCodeHash).toBeUndefined();
      expect(u.toObject().passwordHash).toBeUndefined();
    }
  });

  it('el reset por admin no toca el código', async () => {
    const u = await crearUsuario();
    await adminResetPassword(tenant._id, u.user._id);
    expect((await recover(u.email, u.code)).status).toBe(200);
  });
});
