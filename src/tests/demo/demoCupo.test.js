import { MongoMemoryServer } from 'mongodb-memory-server';
import { connectControlPlane, getControlModels, closeControlPlane } from '../../db/controlPlane.js';
import { initBaseConnection, closeAll, getTenantDb } from '../../db/tenantConnections.js';
import { crearTenantDemo, cupoDemoMaximo } from '../../services/demo.service.js';

// Cupo de demos simultáneas. Cada visitante que entra a la demo clona una base entera en el
// cluster; sin tope, un script que haga login en loop llena Atlas de bases. Con el cupo lleno el
// login de la demo responde 503 (con un mensaje que el login muestra tal cual) y los clientes
// reales no se ven afectados porque no pasan por crearTenantDemo.

let mongod;
let plantilla;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  await connectControlPlane(uri);
  initBaseConnection(uri);
  const { Tenant } = getControlModels();
  plantilla = await Tenant.create({ name: 'Andes Cargo', dbName: 'tenant_andes_cupo', isDemoTemplate: true });
  getTenantDb('tenant_andes_cupo');
});

afterAll(async () => {
  await closeControlPlane();
  await closeAll();
  await mongod.stop();
});

afterEach(() => { delete process.env.DEMO_MAX_ACTIVAS; });

describe('cupo de demos activas', () => {
  it('por default el cupo es 60 y se puede cambiar por env', () => {
    expect(cupoDemoMaximo()).toBe(60);
    process.env.DEMO_MAX_ACTIVAS = '2';
    expect(cupoDemoMaximo()).toBe(2);
    process.env.DEMO_MAX_ACTIVAS = 'basura';
    expect(cupoDemoMaximo()).toBe(60);
  });

  it('con el cupo lleno, crearTenantDemo rechaza con 503 y no crea nada', async () => {
    process.env.DEMO_MAX_ACTIVAS = '2';
    await crearTenantDemo(plantilla);
    await crearTenantDemo(plantilla);

    await expect(crearTenantDemo(plantilla)).rejects.toMatchObject({ status: 503 });

    const { Tenant } = getControlModels();
    expect(await Tenant.countDocuments({ demoOf: plantilla._id })).toBe(2);
  });

  it('un demo vencido no ocupa cupo', async () => {
    const { Tenant } = getControlModels();
    await Tenant.updateMany({ demoOf: plantilla._id }, { demoExpiresAt: new Date(Date.now() - 1000) });
    process.env.DEMO_MAX_ACTIVAS = '2';

    await expect(crearTenantDemo(plantilla)).resolves.toBeTruthy();
  });
});
