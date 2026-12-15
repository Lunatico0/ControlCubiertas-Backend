import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { registerModels } from '../../db/registerModels.js';
import tireService from '../../services/tire.service.js';

// Prueba en la tablet (2026-12-15): una cubierta cuyo historial no trae el Alta (dato cargado
// por fuera de la app) devolvía 500 al desasignar: el recálculo dejaba el estado en null y el
// save fallaba por `status` requerido. El estado tiene que sobrevivir, y los km de alta
// (cubierta usada que entra con km) no se pueden perder al recalcular.
describe('desasignar con historial incompleto o km iniciales', () => {
  let mongod; let conn; let db; let seq = 500;
  const mkVehicle = () => db.Vehicle.create({ brand: 'Volvo', mobile: `M${++seq}`, licensePlate: `P${seq}`, axles: [{ type: 'simple' }] });

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    conn = mongoose.createConnection(mongod.getUri());
    await conn.asPromise();
    db = registerModels(conn);
  });
  afterAll(async () => { await conn.close(); await mongod.stop(); });

  it('sin Alta en el historial, desasigna y conserva el estado', async () => {
    const v = await mkVehicle();
    const t = await db.Tire.create({ status: 'Nueva', code: ++seq, brand: 'B', pattern: 'P', size: 'S', serialNumber: `SN${seq}` });
    await tireService.assignVehicle(db, String(t._id), String(v._id), 1000, '1', null, 'E1-I');
    const { tire } = await tireService.unassignVehicle(db, String(t._id), 3000, '2', null);
    expect(tire.status).toBe('Nueva');
    expect(tire.vehicle).toBeNull();
  });

  it('sin Alta en el historial, suma lo recorrido a los km que ya tenía', async () => {
    const v = await mkVehicle();
    const t = await db.Tire.create({ status: 'Nueva', code: ++seq, brand: 'B', pattern: 'P', size: 'S', serialNumber: `SN${seq}`, kilometers: 6170 });
    await tireService.assignVehicle(db, String(t._id), String(v._id), 1000, '1', null, 'E1-I');
    const { tire } = await tireService.unassignVehicle(db, String(t._id), 3000, '2', null);
    expect(tire.kilometers).toBe(8170);
  });

  it('una cubierta dada de alta con km los conserva al desasignar', async () => {
    const v = await mkVehicle();
    const creada = await tireService.createTire(db, { status: 'Nueva', code: ++seq, brand: 'B', pattern: 'P', size: 'S', serialNumber: `SN${seq}`, kilometers: 5000 });
    await tireService.assignVehicle(db, String(creada._id), String(v._id), 1000, '1', null, 'E1-I');
    const { tire } = await tireService.unassignVehicle(db, String(creada._id), 3000, '2', null);
    expect(tire.kilometers).toBe(7000);
  });
});
