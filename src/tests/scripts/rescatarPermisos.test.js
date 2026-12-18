import { MongoMemoryServer } from 'mongodb-memory-server';
import { connectControlPlane, getControlModels, closeControlPlane } from '../../db/controlPlane.js';
import { rescatarPermisos } from '../../../scripts/rescatar-permisos.js';
import { validatePermissionSet } from '../../utils/permissions.js';

// Devuelve "la llave" a un usuario del tenant (users.view, users.manage, users.permissions).
// Corre contra mongodb-memory-server: NUNCA contra Atlas.
describe('rescatar-permisos', () => {
  let mongod;
  let tenant;
  let otro;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await connectControlPlane(mongod.getUri());
    const { User, Tenant } = getControlModels();
    await User.init();
    tenant = await Tenant.create({ name: 'Resc', dbName: 'tenant_rescate' });
    otro = await Tenant.create({ name: 'Resc Otro', dbName: 'tenant_rescate_otro' });
    await User.create({ email: 'sin@resc.com', passwordHash: 'x', tenantId: tenant._id, role: 'operator', permissions: ['tires.view'], status: 'inactive' });
    await User.create({ email: 'ajeno@resc.com', passwordHash: 'x', tenantId: otro._id, role: 'operator', permissions: ['tires.view'] });
  });

  afterAll(async () => {
    await closeControlPlane();
    await mongod.stop();
  });

  const modelos = () => getControlModels();
  const leer = (email) => modelos().User.findOne({ email }).lean();

  it('dry-run por defecto: informa pero no escribe', async () => {
    const r = await rescatarPermisos(modelos(), 'tenant_rescate', 'sin@resc.com');
    expect(r.ok).toBe(true);
    expect(r.aplicado).toBe(false);
    expect(r.despues).toEqual(expect.arrayContaining(['tires.view', 'users.view', 'users.manage', 'users.permissions']));
    const u = await leer('sin@resc.com');
    expect(u.permissions).toEqual(['tires.view']);
    expect(u.status).toBe('inactive');
  });

  it('--apply: agrega la llave con sus dependencias, reactiva y sincroniza el role', async () => {
    const r = await rescatarPermisos(modelos(), 'tenant_rescate', 'sin@resc.com', { apply: true });
    expect(r.aplicado).toBe(true);
    expect(r.reactivado).toBe(true);
    const u = await leer('sin@resc.com');
    expect(u.status).toBe('active');
    expect(u.role).toBe('tenant-admin');
    expect(u.permissions).toEqual(expect.arrayContaining(['tires.view', 'users.view', 'users.manage', 'users.permissions']));
    expect(validatePermissionSet(u.permissions).ok).toBe(true);
  });

  it('acepta el _id del tenant en vez del dbName y es idempotente', async () => {
    const r = await rescatarPermisos(modelos(), String(tenant._id), 'sin@resc.com', { apply: true });
    expect(r.ok).toBe(true);
    expect(r.reactivado).toBe(false);
    expect(r.agregados).toEqual([]);
  });

  it('un usuario viejo sin permissions parte de lo que le da su rol', async () => {
    await modelos().User.collection.insertOne({ email: 'viejo@resc.com', passwordHash: 'x', tenantId: tenant._id, role: 'operator', status: 'active' });
    const r = await rescatarPermisos(modelos(), 'tenant_rescate', 'viejo@resc.com', { apply: true });
    expect(r.ok).toBe(true);
    const u = await leer('viejo@resc.com');
    expect(u.permissions).toEqual(expect.arrayContaining(['tires.discard', 'vehicles.create', 'users.permissions']));
  });

  it('falla claro si el usuario no es del tenant, el tenant no existe o el usuario no existe', async () => {
    const ajeno = await rescatarPermisos(modelos(), 'tenant_rescate', 'ajeno@resc.com', { apply: true });
    expect(ajeno.ok).toBe(false);
    expect(ajeno.error).toMatch(/no es del tenant/i);
    expect((await leer('ajeno@resc.com')).permissions).toEqual(['tires.view']);

    expect((await rescatarPermisos(modelos(), 'tenant_que_no_existe', 'sin@resc.com')).error).toMatch(/tenant/i);
    expect((await rescatarPermisos(modelos(), 'tenant_rescate', 'nadie@resc.com')).error).toMatch(/usuario/i);
  });
});
