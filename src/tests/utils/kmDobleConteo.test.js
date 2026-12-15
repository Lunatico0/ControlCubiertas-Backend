import mongoose from 'mongoose';
import { recalculateTireState } from '../../utils/utils.js';

const id = () => new mongoose.Types.ObjectId();

// Investigación: doble conteo de km con Alta + Corrección-Alta.
// recalculateTireState suma `km` de TODA entrada Alta o Corrección-Alta que no esté corregida
// por un `corrects`. Pero la Corrección-Alta que genera tire.service (correctTire) NO setea
// `corrects` y guarda km = tire.kilometers (el total vigente de la cubierta), así que la Alta
// original sigue contando y el total se duplica.
describe('recalculateTireState: Alta + Corrección-Alta', () => {
  it('una Corrección-Alta de datos (sin `corrects`) no vuelve a sumar los km de la Alta', () => {
    const state = recalculateTireState([
      { _id: id(), type: 'Alta', km: 1000, status: 'Nueva', date: new Date(2026, 0, 1) },
      { _id: id(), type: 'Corrección-Alta', km: 1000, status: 'Nueva', date: new Date(2026, 0, 2) },
    ]);
    expect(state.totalKilometers).toBe(1000);
  });

  it('una Corrección-Alta que corrige la Alta (con `corrects`) sí reemplaza sus km', () => {
    const alta = { _id: id(), type: 'Alta', km: 1000, status: 'Nueva', date: new Date(2026, 0, 1) };
    const state = recalculateTireState([
      alta,
      { _id: id(), type: 'Corrección-Alta', corrects: alta._id, km: 3000, status: 'Nueva', date: new Date(2026, 0, 2) },
    ]);
    expect(state.totalKilometers).toBe(3000);
  });
});
