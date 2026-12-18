import { MongoMemoryServer } from 'mongodb-memory-server';
import { connectControlPlane, getControlModels, closeControlPlane } from '../../db/controlPlane.js';
import { migrarPermisos } from '../../../scripts/migrar-permisos.js';
import { ALL_PERMISSIONS, LEGACY_ROLE_PERMISSIONS } from '../../utils/permissions.js';

// La migracion persiste a cada usuario viejo lo que su rol le daba (nadie gana ni pierde nada).
// Corre contra mongodb-memory-server: NUNCA contra Atlas.
describe('migrar-permisos', () => {
  let mongod;
  let tenant;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await connectControlPlane(mongod.getUri());
    const { User, Tenant } = getControlModels();
    await User.init();
    tenant = await Tenant.create({ name: 'Mig', dbName: 'tenant_migrar_permisos' });
  });

  afterAll(async () => {
    await closeControlPlane();
    await mongod.stop();
  });

  // Inserta por la coleccion cruda para crear documentos VIEJOS, sin el campo permissions.
  const viejo = (email, role, extra = {}) =>
    getControlModels().User.collection.insertOne({ email, passwordHash: 'x', tenantId: tenant._id, role, status: 'active', ...extra });
  const leer = (email) => getControlModels().User.findOne({ email }).lean();

  it('dry-run por defecto: cuenta pero no escribe', async () => {
    await viejo('a1@mig.com', 'tenant-admin');
    const r = await migrarPermisos(getControlModels().User);
    expect(r.aplicado).toBe(false);
    expect(r.migrados['tenant-admin']).toBeGreaterThanOrEqual(1);
    expect((await leer('a1@mig.com')).permissions).toBeUndefined();
  });

  it('--apply: admin => los 22, operator => los 12 del mapa legacy, y reporta por rol', async () => {
    await viejo('o1@mig.com', 'operator');
    await viejo('o2@mig.com', 'operator');
    const r = await migrarPermisos(getControlModels().User, { apply: true });
    expect(r.aplicado).toBe(true);
    expect(r.migrados).toEqual({ 'tenant-admin': 1, operator: 2 });
    expect((await leer('a1@mig.com')).permissions).toEqual(ALL_PERMISSIONS);
    expect((await leer('a1@mig.com')).permissions).toHaveLength(22);
    const op = await leer('o1@mig.com');
    expect(op.permissions).toHaveLength(12);
    expect([...op.permissions].sort()).toEqual([...LEGACY_ROLE_PERMISSIONS.operator].sort());
    expect(op.role).toBe('operator');
  });

  it('es idempotente: la segunda corrida no migra nada', async () => {
    const r = await migrarPermisos(getControlModels().User, { apply: true });
    expect(r.migrados).toEqual({ 'tenant-admin': 0, operator: 0 });
    expect(r.yaTenian).toBeGreaterThanOrEqual(3);
  });

  it('no pisa a quien ya tiene permissions (ni siquiera uno vacio)', async () => {
    await viejo('p1@mig.com', 'tenant-admin', { permissions: ['tires.view'] });
    await viejo('p2@mig.com', 'operator', { permissions: [] });
    const r = await migrarPermisos(getControlModels().User, { apply: true });
    expect(r.migrados).toEqual({ 'tenant-admin': 0, operator: 0 });
    expect((await leer('p1@mig.com')).permissions).toEqual(['tires.view']);
    expect((await leer('p2@mig.com')).permissions).toEqual([]);
  });
});
