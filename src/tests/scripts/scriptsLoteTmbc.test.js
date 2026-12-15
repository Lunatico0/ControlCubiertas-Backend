import { detectarSeriesDuplicadas } from '../../../scripts/detectar-series-duplicadas.js';
import { armarPlanAnulacion, parsearArgs } from '../../../scripts/anular-entradas-fantasma.js';

// M7: duplicados de marca + serie entre cubiertas no descartadas (solo lectura).
describe('detectarSeriesDuplicadas (M7)', () => {
  const t = (id, code, brand, serialNumber, status = 'Nueva') => ({ _id: id, code, brand, serialNumber, status });

  it('agrupa por marca + serie sin distinguir mayúsculas ni espacios, e ignora las descartadas', () => {
    const grupos = detectarSeriesDuplicadas([
      t('a', 1, 'Pirelli', 'AB-1'),
      t('b', 2, ' pirelli ', ' ab-1 '),
      t('c', 3, 'Pirelli', 'AB-1', 'Descartada'),
      t('d', 4, 'Michelin', 'AB-1'),
      t('e', 5, 'Pirelli', 'AB-2'),
    ], ['Descartada']);
    expect(grupos).toHaveLength(1);
    expect(grupos[0].cubiertas.map((x) => x.code)).toEqual([1, 2]);
  });

  it('sin duplicados devuelve vacío', () => {
    expect(detectarSeriesDuplicadas([t('a', 1, 'P', 'X'), t('b', 2, 'P', 'Y')], [])).toEqual([]);
  });
});

// Q7: el plan de anulación es puro; el script por default no escribe.
describe('anular-entradas-fantasma (Q7)', () => {
  it('exige --tenant explícito y distingue dry-run de --apply', () => {
    expect(() => parsearArgs([])).toThrow(/--tenant/);
    expect(() => parsearArgs(['--apply'])).toThrow(/--tenant/);
    expect(parsearArgs(['--tenant', 'tenant_x'])).toEqual({ tenant: 'tenant_x', apply: false });
    expect(parsearArgs(['--tenant', 'tenant_x', '--apply'])).toEqual({ tenant: 'tenant_x', apply: true });
  });

  it('junta fantasmas y desasignaciones huérfanas, con los números quemados', () => {
    const T0 = new Date('2026-10-20T12:00:00Z');
    const seg = (s) => new Date(T0.getTime() + s * 1000);
    const correccion = {
      _id: 'h1', tire: 't1', type: 'Corrección-Alta', editedFields: ['code'], receiptNumber: '0001-00000010', createdAt: seg(60),
    };
    const huerfana = {
      _id: 'h2', tire: 't2', type: 'Desasignación', receiptNumber: '0001-00000011', createdAt: seg(60), date: seg(60),
    };
    const cubiertas = new Map([
      ['t1', { _id: 't1', code: 10, updatedAt: T0, vehicle: null }],
      ['t2', { _id: 't2', code: 20, updatedAt: T0, vehicle: 'v1' }],
    ]);
    const historia = new Map([['t2', [
      { _id: 'h0', tire: 't2', type: 'Asignación', date: seg(-60) },
      huerfana,
    ]]]);

    const plan = armarPlanAnulacion([correccion], cubiertas, historia);
    expect(plan.fantasmas.map((f) => f.entrada)).toEqual(['h1']);
    expect(plan.huerfanas.map((f) => f.entrada)).toEqual(['h2']);
    expect(plan.numerosQuemados).toEqual(['0001-00000010', '0001-00000011']);
  });

  it('no marca una desasignación si la cubierta ya está sin vehículo o hay movimientos posteriores', () => {
    const T0 = new Date('2026-10-20T12:00:00Z');
    const seg = (s) => new Date(T0.getTime() + s * 1000);
    const d = { _id: 'h2', tire: 't2', type: 'Desasignación', receiptNumber: '0001-00000011', createdAt: seg(60), date: seg(60) };
    const posterior = { _id: 'h3', tire: 't2', type: 'Estado', date: seg(120) };
    const cubiertas = new Map([['t2', { _id: 't2', code: 20, updatedAt: T0, vehicle: 'v1' }]]);

    expect(armarPlanAnulacion([], cubiertas, new Map([['t2', [d, posterior]]])).huerfanas).toEqual([]);
    const libre = new Map([['t2', { _id: 't2', code: 20, updatedAt: T0, vehicle: null }]]);
    expect(armarPlanAnulacion([], libre, new Map([['t2', [d]]])).huerfanas).toEqual([]);
  });
});
