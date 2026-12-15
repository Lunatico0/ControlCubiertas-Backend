import { MongoMemoryServer } from 'mongodb-memory-server';
import { initBaseConnection, getTenantDb, closeAll } from '../../db/tenantConnections.js';
import { getTenantReports, getVehicleReports, getVehicleWear } from '../../services/reports.service.js';
import { checkOrderExists } from '../../controller/order.controller.js';
import TireService from '../../services/tire.service.js';

// Las entradas anuladas (Q7) no cuentan en reportes ni en el chequeo de órdenes.
// Además, deshacer una asignación guarda de qué vehículo se bajó (fromVehicle + position).
describe('anuladas fuera de reportes y órdenes + undo con fromVehicle', () => {
  let mongod;
  let db;
  const statuses = [
    { name: 'Nueva', role: 'initial' },
    { name: '1er Recapado', role: 'stock' },
    { name: 'Descartada', role: 'discard' },
  ];

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    initBaseConnection(mongod.getUri());
    db = getTenantDb('tenant_lote_anuladas').models;
  });
  afterAll(async () => {
    await closeAll();
    await mongod.stop();
  });

  const mkTire = (code, extra = {}) =>
    db.Tire.create({ status: 'Nueva', code, brand: 'B', pattern: 'P', size: 'S', serialNumber: `SN${code}`, ...extra });

  it('getVehicleReports no cuenta movimientos anulados', async () => {
    const v = await db.Vehicle.create({ brand: 'S', mobile: 'MA', licensePlate: 'AN1', axles: [{ type: 'simple' }] });
    const t = await mkTire(7001);
    await db.History.create({ tire: t._id, type: 'Asignación', vehicle: v._id, position: 'E1-I', kmAlta: 0, date: new Date(2026, 0, 1) });
    await db.History.create({ tire: t._id, type: 'Desasignación', vehicle: null, km: 5000, kmAlta: 0, kmBaja: 5000, date: new Date(2026, 0, 2), anulada: true });
    const { vehicles } = await getVehicleReports('tenant_lote_anuladas', statuses);
    const row = vehicles.find((x) => x.mobile === 'MA');
    expect(row.kmTotal).toBe(0);
    expect(row.stints).toBe(0);
  });

  it('getVehicleWear no cuenta movimientos anulados', async () => {
    const v = await db.Vehicle.create({ brand: 'S', mobile: 'MW', licensePlate: 'AN2', axles: [{ type: 'simple' }] });
    const t = await mkTire(7002);
    await db.History.create({ tire: t._id, type: 'Asignación', vehicle: v._id, position: 'E1-I', kmAlta: 0, date: new Date(2026, 0, 1) });
    await db.History.create({ tire: t._id, type: 'Desasignación', vehicle: null, km: 5000, kmAlta: 0, kmBaja: 5000, date: new Date(2026, 0, 2), anulada: true });
    const wear = await getVehicleWear('tenant_lote_anuladas', v._id, statuses);
    expect(wear.positions.find((p) => p.code === 'E1-I').km).toBe(0);
  });

  it('getTenantReports: recaps y etapas ignoran anuladas', async () => {
    const t = await mkTire(7003, { kilometers: 1000 });
    await db.History.create({ tire: t._id, type: 'Estado', status: '1er Recapado', date: new Date(2026, 0, 3), anulada: true });
    await db.History.create({ tire: t._id, type: 'Desasignación', status: 'Nueva', km: 9999, vehicle: null, date: new Date(2026, 0, 4), anulada: true });
    const r = await getTenantReports('tenant_lote_anuladas', statuses);
    const b = r.brands.find((x) => x.name === 'B');
    expect(b.recaps).toBe(0);
    expect(r.stages.find((s) => s.label === 'Nueva').km).toBe(0);
  });

  it('checkOrderExists ignora órdenes de entradas anuladas', async () => {
    const t = await mkTire(7004);
    await db.History.create({ tire: t._id, type: 'Alta', orderNumber: '2026-777', date: new Date(), anulada: true });
    await db.History.create({ tire: t._id, type: 'Alta', orderNumber: '2026-888', date: new Date() });
    const call = async (n) => {
      let out;
      await checkOrderExists({ db, params: { formattedOrder: n } }, { json: (b) => { out = b; }, status: () => ({ json: (b) => { out = b; } }) });
      return out;
    };
    expect(await call('2026-777')).toEqual({ exists: false });
    expect(await call('2026-888')).toEqual({ exists: true });
  });

  it('handleUndoAssignment guarda fromVehicle y position', async () => {
    const v = await db.Vehicle.create({ brand: 'S', mobile: 'MU', licensePlate: 'AN3', tires: [] });
    const t = await mkTire(7005, { vehicle: v._id, position: 'E1-D' });
    const original = await db.History.create({ tire: t._id, type: 'Asignación', vehicle: v._id, position: 'E1-D', kmAlta: 0, date: new Date(2026, 0, 1) });
    const { newEntry } = TireService.handleUndoAssignment(t, original, '30', 'motivo');
    expect(String(newEntry.fromVehicle)).toBe(String(v._id));
    expect(newEntry.position).toBe('E1-D');
    expect(newEntry.vehicle).toBeNull();
  });
});
