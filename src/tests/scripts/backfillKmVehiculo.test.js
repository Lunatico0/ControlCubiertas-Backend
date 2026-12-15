import { maxOdometro, proponerKm } from '../../../scripts/backfill-km-vehiculo.js';

describe('backfill de km del vehículo (M6)', () => {
  it('toma el mayor entre kmAlta y kmBaja e ignora lo que no es número', () => {
    expect(maxOdometro([{ kmAlta: 100 }, { kmBaja: 900, kmAlta: 300 }, { kmAlta: null }, {}])).toBe(900);
    expect(maxOdometro([])).toBeNull();
  });

  it('propone subir solo si el visto supera al actual', () => {
    expect(proponerKm({ kilometers: 500 }, [{ kmBaja: 900 }])).toEqual({ desde: 500, hasta: 900 });
    expect(proponerKm({ kilometers: 900 }, [{ kmBaja: 900 }])).toBeNull();
    expect(proponerKm({ kilometers: 1000 }, [{ kmBaja: 900 }])).toBeNull();
    expect(proponerKm({ kilometers: 0 }, [])).toBeNull();
  });
});
