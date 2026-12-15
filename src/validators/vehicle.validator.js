import { z } from 'zod';
import { KM_MAX } from './tire.validator.js';

// Un eje: 'simple' (2 cubiertas), 'dual' (4) o 'moto' (rueda única, 1).
const axleItemSchema = z.object({
  type: z.enum(['simple', 'dual', 'moto']),
  label: z.string().optional(),
});

export const createVehicleSchema = z.object({
  brand: z.string().min(1),
  mobile: z.string().min(1),
  licensePlate: z.string().min(1),
  type: z.string().nullish(),
  kilometers: z.number().nonnegative().optional(),
  // Disposición de ejes (delantero→trasero); de acá se derivan las posiciones de cubiertas.
  axles: z.array(axleItemSchema).optional().default([]),
  tires: z.array(z.string()).optional().default([]),
});

// Configurar/actualizar el esquema de ejes de un vehículo existente. `type` = nombre del
// tipo de vehículo derivado del layout de ejes (preset o custom del tenant).
export const updateAxlesSchema = z.object({
  axles: z.array(axleItemSchema).default([]),
  kilometers: z.number().nonnegative().optional(),
  type: z.string().nullish(),
});

// Tipo de vehículo custom del tenant: nombre + layout de ejes (array de strings).
export const createVehicleTypeSchema = z.object({
  name: z.string().min(1),
  axles: z.array(z.enum(['simple', 'dual', 'moto'])).min(1),
});

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Identificador inválido');

// PUT /vehicles/details/:id — datos identificatorios del móvil. `mobile` y `licensePlate`
// son los que se validan por unicidad, así que van obligatorios y sin espacios al borde;
// sin schema, un body sin `mobile` reventaba en normalizePlate y salía como 500.
// `brand` y `type` son opcionales: si no vienen, el controller conserva lo guardado (S1).
// `brand` no acepta null ni vacío porque es requerido en el modelo: antes eso salía 500 al
// guardar, ahora es un 400 con `field`. `type: null` sí vale: limpia el tipo a propósito.
export const updateVehicleDetailsSchema = z.object({
  mobile: z.string().trim().min(1, 'El número de móvil es obligatorio'),
  licensePlate: z.string().trim().min(1, 'La patente es obligatoria'),
  brand: z.string({ error: 'La marca no puede quedar vacía' }).trim().min(1, 'La marca no puede quedar vacía').optional(),
  type: z.string().nullish(),
});

// PUT /vehicles/:id — reemplaza la lista de cubiertas montadas. Los ids se usan en un
// $in contra la colección de cubiertas: validarlos evita que un string cualquiera llegue
// al cast de Mongoose.
export const updateVehicleTiresSchema = z.object({
  tires: z.array(objectId, { message: 'Debe proporcionar un array válido de cubiertas' }),
});

// PATCH /vehicles/:id/service — marcar el vehículo fuera de servicio (o devolverlo). Booleano
// estricto: un "si" que se guardara como truthy dejaría un vehículo parado sin que nadie lo
// haya decidido (t145).
export const updateVehicleServiceSchema = z.object({
  outOfService: z.boolean({ required_error: 'outOfService es obligatorio', invalid_type_error: 'outOfService tiene que ser true o false' }),
});

// PATCH /vehicles/:id/kilometers: mismas cotas que el kilometraje de una cubierta. El motivo es
// opcional acá: solo se exige al BAJAR los km, y eso lo decide el controller (depende del rol).
export const updateVehicleKmSchema = z.object({
  kilometers: z
    .number({ error: 'Los km tienen que ser un número' })
    .int('Los km tienen que ser un número entero')
    .min(0, 'Los km no pueden ser negativos')
    .max(KM_MAX, `Los km no pueden superar los ${KM_MAX.toLocaleString('es-AR')} km`),
  reason: z.string().trim().max(300).optional(),
});
