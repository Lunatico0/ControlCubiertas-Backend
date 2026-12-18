import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { initBaseConnection, getTenantDb, closeAll } from '../../db/tenantConnections.js';
import { planLimpiezaQa, inspeccionarResiduoQa, limpiarResiduoQa } from '../../../scripts/limpiar-residuo-qa-demo.js';

// La plantilla de la demo tenía 10 cubiertas de QA (marca "QA", serie QAV-...), dos de ellas
// montadas. Cada visitante las recibía en su copia. El script las saca dejando el grafo sano.

const PLANTILLA = { dbName: 'tenant_andes_cargo', isDemoTemplate: true, demoOf: null };

describe('planLimpiezaQa', () => {
  it('acepta solo la plantilla', () => {
    expect(planLimpiezaQa(PLANTILLA).ok).toBe(true);
    expect(planLimpiezaQa(null).ok).toBe(false);
    expect(planLimpiezaQa({ dbName: 'tenant_cliente' }).ok).toBe(false);
    expect(planLimpiezaQa({ ...PLANTILLA, demoOf: 'x' }).ok).toBe(false);
  });
});

describe('limpiarResiduoQa', () => {
  let mongod; let models;
  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    initBaseConnection(mongod.getUri());
    models = getTenantDb('tenant_qa_limpieza').models;
  });
  afterAll(async () => { await closeAll(); await mongod.stop(); });

  it('borra las QA (montadas o sueltas) con su historial y no toca las reales', async () => {
    const base = { brand: 'Fate', pattern: 'Liso', size: '295/80 R22.5', status: 'Nueva' };
    const real = await models.Tire.create({ ...base, serialNumber: 'AC-1001', code: 1001 });
    const qaSuelta = await models.Tire.create({ ...base, brand: 'QA', serialNumber: 'QAV-1-0-0', code: 1062 });
    const veh = await models.Vehicle.create({ brand: 'Scania', mobile: 'M1', licensePlate: 'AAA111', axles: [], tires: [] });
    const qaMontada = await models.Tire.create({ ...base, brand: 'QA', serialNumber: 'QAV-1-0-1', code: 1063, vehicle: veh._id, position: 'E1-I' });
    veh.tires = [real._id, qaMontada._id];
    await veh.save();
    await models.Tire.updateOne({ _id: real._id }, { vehicle: veh._id, position: 'E1-D' });
    await models.History.create({ tire: qaSuelta._id, type: 'Alta', date: new Date() });

    const info = await inspeccionarResiduoQa(models);
    expect(info.cubiertas).toHaveLength(2);
    expect(info.montadas).toBe(1);

    const r = await limpiarResiduoQa(models, info.cubiertas);
    expect(r.cubiertas).toBe(2);

    expect(await models.Tire.countDocuments({ serialNumber: /^QAV-/ })).toBe(0);
    expect(await models.Tire.countDocuments({ serialNumber: 'AC-1001' })).toBe(1);
    const v = await models.Vehicle.findById(veh._id).lean();
    expect(v.tires.map(String)).toEqual([String(real._id)]);
    expect(await models.History.countDocuments({ tire: { $in: [qaSuelta._id, qaMontada._id] } })).toBe(0);
  });

  it('es idempotente', async () => {
    const info = await inspeccionarResiduoQa(models);
    expect(info.cubiertas).toHaveLength(0);
    expect(await limpiarResiduoQa(models, [])).toMatchObject({ cubiertas: 0 });
  });
});
