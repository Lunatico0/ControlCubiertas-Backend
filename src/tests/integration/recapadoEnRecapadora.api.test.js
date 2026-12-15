import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import app from '../../app.js';
import { connectControlPlane, getControlModels, closeControlPlane } from '../../db/controlPlane.js';
import { initBaseConnection, closeAll, getTenantDb } from '../../db/tenantConnections.js';
import { createTenantAndToken } from '../helpers/tenantAuth.js';

// Q2: datos de "en recapadora" en la cubierta, sin estado nuevo (viajan con el rol 'recap').
// Q3/D5: los niveles de recapado son los estados 'stock' en el orden del tenant. Al volver de
// recapar, el destino sin más es el SIGUIENTE al más alto alcanzado; saltear exige un motivo y
// volver a uno ya alcanzado se rechaza.
// Estados por defecto del tenant: Nueva, 1er / 2do / 3er Recapado, A recapar, Descartada.

let mongod;
let auth;
let db;
let seq = 14000;
let orden = 0;
const DB_NAME = 'tenant_recapado';
const nuevaOrden = () => `2026-${String(++orden).padStart(6, '0')}`;

const crearCubierta = async () => {
  const res = await request(app).post('/api/tires').set(auth).send({
    status: 'Nueva', code: ++seq, brand: 'B', pattern: 'P', size: '295/80', serialNumber: `SN${seq}`, orderNumber: nuevaOrden() });
  return res.body._id;
};
const estado = (id, status, extra = {}) =>
  request(app).patch(`/api/tires/${id}/status`).set(auth).send({ status, orderNumber: nuevaOrden(), ...extra });
const numeroActual = async () => (await db.ReceiptCounter.findOne({ pointOfSale: 1 }))?.currentNumber ?? 0;

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'test-access-secret';
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  await connectControlPlane(uri);
  initBaseConnection(uri);
  await getControlModels().User.init();
  ({ auth } = await createTenantAndToken({ name: 'Recapado', dbName: DB_NAME }));
  db = getTenantDb(DB_NAME).models;
});

afterAll(async () => {
  await closeControlPlane();
  await closeAll();
  await mongod.stop();
});

describe('Q2: en recapadora', () => {
  it('al enviar a recapar guarda proveedor, fecha anclada y costo estimado, y copia en el historial', async () => {
    const id = await crearCubierta();
    const res = await estado(id, 'A recapar', { recapado: { proveedor: 'Recapadora Sur', enviadaEl: '2026-03-10', costoEstimado: 50000 } });
    expect(res.status).toBe(200);

    const tire = await db.Tire.findById(id);
    expect(tire.recapado.proveedor).toBe('Recapadora Sur');
    expect(tire.recapado.enviadaEl.toISOString()).toBe('2026-03-10T12:00:00.000Z');
    expect(tire.recapado.costoEstimado).toBe(50000);

    const entrada = await db.History.findOne({ tire: id, type: 'Estado', status: 'A recapar' });
    expect(entrada.recapado.proveedor).toBe('Recapadora Sur');
    expect(entrada.recapado.costoEstimado).toBe(50000);
  });

  it('sin enviadaEl usa hoy, y sin bloque recapado solo queda la fecha de envío', async () => {
    const id = await crearCubierta();
    await estado(id, 'A recapar', { recapado: { proveedor: 'X' } }).expect(200);
    const tire = await db.Tire.findById(id);
    expect(tire.recapado.enviadaEl).toBeInstanceOf(Date);
    expect(tire.recapado.enviadaEl.toISOString().endsWith('T12:00:00.000Z')).toBe(true);

    const otra = await crearCubierta();
    await estado(otra, 'A recapar').expect(200);
    const sola = (await db.Tire.findById(otra)).recapado;
    expect(sola.enviadaEl).toBeInstanceOf(Date);
    expect(sola.proveedor).toBeUndefined();
    expect(sola.costoEstimado).toBeUndefined();
  });

  it('un costo estimado negativo o una fecha inválida rebotan con 400', async () => {
    const id = await crearCubierta();
    expect((await estado(id, 'A recapar', { recapado: { costoEstimado: -1 } })).status).toBe(400);
    expect((await estado(id, 'A recapar', { recapado: { enviadaEl: 'no-es-fecha' } })).status).toBe(400);
  });

  it('al salir de recapar completa costoReal y terminadaEl, y los copia al historial', async () => {
    const id = await crearCubierta();
    await estado(id, 'A recapar', { recapado: { proveedor: 'Recapadora Sur', costoEstimado: 40000 } }).expect(200);
    const res = await estado(id, '1er Recapado', { costoReal: 42500 });
    expect(res.status).toBe(200);

    const tire = await db.Tire.findById(id);
    expect(tire.recapado.proveedor).toBe('Recapadora Sur');
    expect(tire.recapado.costoReal).toBe(42500);
    expect(tire.recapado.terminadaEl).toBeInstanceOf(Date);

    const entrada = await db.History.findOne({ tire: id, type: 'Estado', status: '1er Recapado' });
    expect(entrada.recapado.costoReal).toBe(42500);
  });

  it('un costoReal negativo rebota con 400', async () => {
    const id = await crearCubierta();
    await estado(id, 'A recapar').expect(200);
    expect((await estado(id, '1er Recapado', { costoReal: -5 })).status).toBe(400);
  });
});

describe('Q3/D5: niveles de recapado', () => {
  it('el siguiente nivel entra sin motivo', async () => {
    const id = await crearCubierta();
    await estado(id, 'A recapar').expect(200);
    const res = await estado(id, '1er Recapado');
    expect(res.status).toBe(200);
    const entrada = await db.History.findOne({ tire: id, status: '1er Recapado' });
    expect(entrada.saltoNivel).not.toBe(true);
  });

  it('saltear niveles sin motivo es 400 sobre reason, y no quema número', async () => {
    const id = await crearCubierta();
    await estado(id, 'A recapar').expect(200);
    const antes = await numeroActual();

    const res = await estado(id, '3er Recapado');
    expect(res.status).toBe(400);
    expect(res.body.field).toBe('reason');
    expect(res.body.message).toBe('Saltear niveles de recapado requiere un motivo.');

    const vacio = await estado(id, '3er Recapado', { reason: '   ' });
    expect(vacio.status).toBe(400);
    expect(vacio.body.field).toBe('reason');
    expect(await numeroActual()).toBe(antes);
    expect((await db.Tire.findById(id)).status).toBe('A recapar');
  });

  it('saltear con motivo entra y la entrada guarda reason y saltoNivel', async () => {
    const id = await crearCubierta();
    await estado(id, 'A recapar').expect(200);
    const res = await estado(id, '3er Recapado', { reason: 'Se recapó dos veces fuera del sistema' });
    expect(res.status).toBe(200);
    const entrada = await db.History.findOne({ tire: id, status: '3er Recapado' });
    expect(entrada.saltoNivel).toBe(true);
    expect(entrada.reason).toBe('Se recapó dos veces fuera del sistema');
  });

  it('volver a un nivel ya alcanzado es 400 sobre status', async () => {
    const id = await crearCubierta();
    await estado(id, 'A recapar').expect(200);
    await estado(id, '1er Recapado').expect(200);
    await estado(id, 'A recapar').expect(200);
    await estado(id, '2do Recapado').expect(200);
    await estado(id, 'A recapar').expect(200);
    const antes = await numeroActual();

    for (const repetido of ['1er Recapado', '2do Recapado']) {
      const res = await estado(id, repetido, { reason: 'por las dudas' });
      expect(res.status).toBe(400);
      expect(res.body.field).toBe('status');
    }
    expect(await numeroActual()).toBe(antes);
  });

  it('después de un salto, el siguiente se mide desde el más alto alcanzado', async () => {
    const id = await crearCubierta();
    await estado(id, 'A recapar').expect(200);
    await estado(id, '2do Recapado', { reason: 'historial previo' }).expect(200);
    await estado(id, 'A recapar').expect(200);
    expect((await estado(id, '1er Recapado', { reason: 'x' })).status).toBe(400);
    expect((await estado(id, '3er Recapado')).status).toBe(200);
  });
});
