import mongoose from 'mongoose';

const tipos = ['Alta', 'Edición', 'Ejes', 'Servicio', 'Km'];

// Autor como snapshot (mismo patrón que History): sin default a propósito, para no inventar uno.
const autorSchema = new mongoose.Schema({
  id: { type: String },
  name: { type: String },
}, { _id: false, id: false });

// Un cambio puntual: qué campo, cómo estaba y cómo quedó (valores libres, de ahí Mixed).
const cambioSchema = new mongoose.Schema({
  field: { type: String, required: true },
  antes: mongoose.Schema.Types.Mixed,
  despues: mongoose.Schema.Types.Mixed,
}, { _id: false });

// Historial propio del vehículo (alta, edición, ejes, servicio, km). Es una bitácora: no emite
// comprobante ni lleva número de orden.
export const vehicleHistorySchema = new mongoose.Schema({
  vehicle: { type: mongoose.Schema.Types.ObjectId, ref: 'Vehicle', required: true, index: true },
  date: { type: Date, default: Date.now },
  type: { type: String, enum: tipos, required: true },
  changes: { type: [cambioSchema], default: [] },
  reason: String,
  user: { type: autorSchema, default: undefined },
});
