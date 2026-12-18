import { addHistoryEntry } from '../utils/utils.js';
import { actorDe, conAutor } from '../utils/actor.js';
import { buildVehiclePositions, generatePositions } from '../utils/axles.js';
import { plateMatcher, assertValidPlate } from '../utils/plate.js';
import { getTenantPlateFormats } from '../services/company.service.js';
import { httpError } from '../utils/httpError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

// Pre-check de duplicados de vehículo (mismo criterio en alta y edición): mensaje amable en vez
// de dejar explotar el índice único → evita filtrar el error crudo de Mongo (E11000 + nombre de
// la DB del tenant + índice). `field` le dice al front qué campo marcar en rojo. En edición se
// pasa `excludeId` para no chocar contra el propio documento.
async function assertVehicleUnique(db, { mobile, plate, excludeId }) {
  const scope = (extra) => (excludeId ? { ...extra, _id: { $ne: excludeId } } : extra);
  if (await db.Vehicle.findOne(scope({ mobile }))) {
    throw httpError('Ya existe un vehículo con ese número de móvil', 400, 'mobile');
  }
  // t138: la comparación NO puede ser por igualdad contra la forma canónica. Hay filas legacy
  // guardadas con separador ("ABC-301") que la igualdad no encuentra, y por ahí se colaba el
  // alta de un duplicado. plateMatcher ignora los separadores y ancla los dos extremos.
  if (await db.Vehicle.findOne(scope({ licensePlate: plateMatcher(plate) }))) {
    throw httpError('Ya existe un vehículo con esa patente', 400, 'licensePlate');
  }
}

const resumenEjes = (axles) => (axles?.length ? axles.map((a) => a.type).join(', ') : 'sin ejes');

// Bitácora del vehículo. Se escribe DESPUÉS de guardar la operación principal y, si falla, se
// loguea y se sigue: perder una línea de historial es mejor que tirar abajo (o dejar a medias)
// un cambio que ya quedó persistido.
async function registrarHistorial(req, vehicleId, { type, changes = [], reason }) {
  try {
    await req.db.VehicleHistory.create({
      vehicle: vehicleId,
      type,
      changes,
      ...(reason ? { reason } : {}),
      ...conAutor(actorDe(req)),
    });
  } catch (error) {
    console.error('No se pudo escribir el historial del vehículo:', error.message);
  }
}

// Subir o dejar igual: alcanza con vehicles.km (lo exige la ruta). Bajar: además vehicles.kmDown,
// y con motivo.
function assertPuedeCambiarKm(req, actual, nuevo, reason) {
  if (nuevo >= actual) return;
  if (!req.can('vehicles.kmDown')) {
    throw httpError('No tenés permiso para bajar los km del vehículo.', 403, 'kilometers', 'FORBIDDEN');
  }
  if (!reason || !reason.trim()) {
    throw httpError('Para bajar los km hay que indicar un motivo.', 400, 'reason');
  }
}

// Modelos vía req.db (inyectado por attachDb). El historial vive en la colección History
// (no en el doc Tire): por eso usamos addHistoryEntry y NO tire.history.push (Bug 5 resuelto).
//
// create/update/updateDetails/updateAxles/createVehicleType se dejan con try/catch a propósito:
// hoy mapean el error genérico a un status fijo (400) o a un mensaje/wrapper propio (500 "Error
// al actualizar el vehículo"). El middleware central solo reproduce "status || 500", así que el
// catch es necesario para preservar ese contrato. Las lecturas (→ 500) sí se convirtieron.
class VehicleController {
  getAll = asyncHandler(async (req, res) => {
    const vehicles = await req.db.Vehicle.find().populate('tires');
    res.json(vehicles);
  });

  // req.vehicle lo deja validateVehicleExists: un id malformado sale 400 y uno inexistente 404.
  // Antes esta ruta devolvía 200 con body null y el frontend tenía que adivinar si eso era un
  // vacío legítimo o un error, mientras su vecina getPositions ya contestaba 404 al mismo input.
  getById = asyncHandler(async (req, res) => {
    await req.vehicle.populate('tires');
    res.json(req.vehicle);
  });

  // Esquema de ejes del vehículo + qué cubierta ocupa cada posición (o null si libre).
  // Lo consume el frontend para dibujar el vehículo y ofrecer el selector al montar.
  getPositions = asyncHandler(async (req, res) => {
    const { id } = req.params;
    const vehicle = await req.db.Vehicle.findById(id);
    if (!vehicle) return res.status(404).json({ message: 'Vehículo no encontrado' });

    const tires = await req.db.Tire.find({ vehicle: id });
    const positions = buildVehiclePositions(vehicle.axles, tires);

    res.json({ vehicleId: String(vehicle._id), axles: vehicle.axles, positions });
  });

  // Configurar el esquema de ejes de un vehículo existente (migración A4: adaptar los
  // vehículos viejos al modelo de ejes). Setea axles (+ kilometers opcional).
  async updateAxles(req, res) {
    try {
      const { id } = req.params;
      const { axles, kilometers, type } = req.body;

      const vehicle = await req.db.Vehicle.findById(id);
      if (!vehicle) return res.status(404).json({ message: 'Vehículo no encontrado' });

      // Guard duro: no RECONFIGURAR si alguna cubierta montada perdería su posición. Se
      // comparan las posiciones ocupadas (tire.position, ej. E2-DE) contra las que genera el
      // layout nuevo; si alguna desaparece → 409 (hay que desasignarla primero). Una cubierta
      // montada SIN posición (modelo viejo) también bloquea: no se puede verificar el eje.
      // Solo aplica si el vehículo YA tiene ejes: en la PRIMERA configuración (axles vacío,
      // migración) no hay posiciones que orfanar aunque haya cubiertas montadas.
      const mounted = await req.db.Tire.find({ vehicle: id });
      if (vehicle.axles?.length && mounted.length) {
        const newCodes = new Set(generatePositions(axles).map((p) => p.code));
        const conflicts = mounted.filter((t) => !t.position || !newCodes.has(t.position));
        if (conflicts.length) {
          return res.status(409).json({
            message: 'Desasigná las cubiertas montadas antes de reconfigurar los ejes.',
            positions: conflicts.map((t) => t.position).filter(Boolean),
          });
        }
      }

      const antesEjes = resumenEjes(vehicle.axles);
      const antesTipo = vehicle.type ?? null;
      const antesKm = vehicle.kilometers ?? 0;

      vehicle.axles = axles;
      // Subir los km por acá sigue valiendo; BAJARLOS no: esta vía no lleva motivo, así que el
      // valor menor se ignora (para bajar está PATCH /:id/kilometers, solo admin y con motivo).
      const kmCambia = kilometers !== undefined && kilometers > antesKm;
      if (kmCambia) vehicle.kilometers = kilometers;
      if (type !== undefined) vehicle.type = type;
      await vehicle.save();

      const cambios = [];
      const despuesEjes = resumenEjes(vehicle.axles);
      if (antesEjes !== despuesEjes) cambios.push({ field: 'axles', antes: antesEjes, despues: despuesEjes });
      if (type !== undefined && (type ?? null) !== antesTipo) cambios.push({ field: 'type', antes: antesTipo, despues: type ?? null });
      if (cambios.length) await registrarHistorial(req, vehicle._id, { type: 'Ejes', changes: cambios });
      if (kmCambia) {
        await registrarHistorial(req, vehicle._id, { type: 'Km', changes: [{ field: 'kilometers', antes: antesKm, despues: kilometers }] });
      }

      res.json(vehicle);
    } catch (error) {
      console.error('Error al configurar ejes del vehículo:', error.message);
      res.status(400).json({ message: error.message });
    }
  }

  // Marcar el vehículo fuera de servicio, o devolverlo al servicio (t145).
  //
  // Es una ANOTACIÓN sobre el vehículo, no una baja: no toca las cubiertas montadas ni saca al
  // vehículo del inventario. Lo único que cambia es que deja de contar como pendiente en la
  // lista "PARA HOY" del Inicio, donde antes quedaba clavado todos los días.
  //
  // Vive en el vehículo (data plane) y no en el dispositivo a propósito: un acoplado parado lo
  // está para todos los que abren la app, no solo para quien lo descartó de su pantalla.
  setService = asyncHandler(async (req, res) => {
    const { outOfService } = req.body;
    const vehicle = await req.db.Vehicle.findById(req.params.id);
    if (!vehicle) return res.status(404).json({ message: 'Vehículo no encontrado' });

    const antes = Boolean(vehicle.outOfService);
    vehicle.outOfService = outOfService;
    await vehicle.save();
    if (antes !== outOfService) {
      await registrarHistorial(req, vehicle._id, {
        type: 'Servicio',
        changes: [{ field: 'outOfService', antes, despues: outOfService }],
      });
    }
    res.json(vehicle);
  });

  // Km del vehículo: ver assertPuedeCambiarKm. Igual al actual = 200 sin entrada.
  setKilometers = asyncHandler(async (req, res) => {
    const { kilometers, reason } = req.body;
    const vehicle = req.vehicle;
    const antes = vehicle.kilometers ?? 0;
    if (kilometers === antes) return res.json(vehicle);

    assertPuedeCambiarKm(req, antes, kilometers, reason);

    vehicle.kilometers = kilometers;
    await vehicle.save();
    await registrarHistorial(req, vehicle._id, {
      type: 'Km',
      changes: [{ field: 'kilometers', antes, despues: kilometers }],
      reason: reason?.trim(),
    });
    res.json(vehicle);
  });

  // Bitácora del vehículo, del más nuevo al más viejo (el _id desempata el mismo milisegundo).
  getHistory = asyncHandler(async (req, res) => {
    const entradas = await req.db.VehicleHistory.find({ vehicle: req.vehicle._id }).sort({ date: -1, _id: -1 });
    res.json(entradas);
  });

  // Tipos de vehículo custom del tenant (data-plane). Los presets viven en el front; acá
  // solo los que el usuario guarda. Nombre único (validado en código, no por índice).
  listVehicleTypes = asyncHandler(async (req, res) => {
    const types = await req.db.VehicleType.find().sort({ name: 1 });
    res.json(types);
  });

  async createVehicleType(req, res) {
    try {
      const name = (req.body.name || '').trim();
      const { axles } = req.body;
      const exists = await req.db.VehicleType.findOne({ name });
      if (exists) return res.status(409).json({ message: `Ya existe un tipo de vehículo llamado "${name}"` });
      const vt = await req.db.VehicleType.create({ name, axles });
      res.status(201).json(vt);
    } catch (error) {
      console.error('Error al crear tipo de vehículo:', error.message);
      res.status(400).json({ message: error.message });
    }
  }

  async create(req, res) {
    const { brand, mobile, licensePlate, type, tires, axles, kilometers } = req.body;

    try {
      // Verificar si alguna de las cubiertas ya está asignada a otro vehículo
      const conflictingTires = await req.db.Tire.find({
        _id: { $in: tires },
        vehicle: { $ne: null },
      });

      if (conflictingTires.length > 0) {
        return res.status(400).json({
          message: "Algunas cubiertas ya están asignadas a otros vehículos",
          conflictingTires,
        });
      }

      // Patente normalizada (MAYÚSCULAS, sin símbolos): así "ABC-301" == "ABC301" y no se
      // puede evadir el chequeo de duplicados con un guion. El FORMATO se valida contra las
      // máscaras configuradas por el tenant (t138); sin máscaras configuradas no se valida.
      const plate = assertValidPlate(licensePlate, await getTenantPlateFormats(req.auth.tenantId));

      await assertVehicleUnique(req.db, { mobile, plate });

      // Crear el nuevo vehículo (axles/kilometers opcionales: defaults [] y 0 vía schema)
      const newVehicle = new req.db.Vehicle({ brand, mobile, licensePlate: plate, type, axles, kilometers, tires: [] });
      await newVehicle.save();

      await Promise.all(
        tires.map(async (tireId) => {
          const tire = await req.db.Tire.findById(tireId);
          if (tire) {
            tire.vehicle = newVehicle._id;

            await addHistoryEntry(req.db.History, tire._id, {
              type: 'Asignación',
              vehicle: newVehicle._id,
              kmAlta: tire.kilometers,
              status: tire.status,
              ...conAutor(actorDe(req)),
            });

            await tire.save();
          }
        })
      );

      // Sólo las cubiertas que EXISTEN. El loop de arriba saltea las que no, así que copiar
      // el array del body tal cual metía refs colgadas en vehicle.tires[] desde el alta.
      const existentes = await req.db.Tire.find({ _id: { $in: tires } }).select('_id');
      newVehicle.tires = existentes.map((t) => t._id);
      await newVehicle.save();

      await registrarHistorial(req, newVehicle._id, { type: 'Alta' });

      res.status(201).json(newVehicle);
    } catch (error) {
      console.error("Error al crear el vehículo: ", error.message);
      res.status(error.status || 400).json({ message: error.message, ...(error.field ? { field: error.field } : {}) });
    }
  }

  async update(req, res) {
    try {
      const { id } = req.params;
      const { tires } = req.body;

      if (!tires || !Array.isArray(tires)) {
        return res.status(400).json({ message: "Debe proporcionar un array válido de cubiertas" });
      }

      const vehicle = await req.db.Vehicle.findById(id).populate("tires");
      if (!vehicle) {
        return res.status(404).json({ message: "Vehículo no encontrado" });
      }

      const currentTires = Array.isArray(vehicle.tires) ? vehicle.tires.map((tire) => String(tire._id)) : [];

      const conflictingTires = await req.db.Tire.find({
        _id: { $in: tires.filter((tireId) => !currentTires.includes(tireId)) },
        vehicle: { $ne: id, $ne: null },
      });

      if (conflictingTires.length > 0) {
        return res.status(400).json({
          message: "Algunas cubiertas ya están asignadas a otros vehículos",
          conflictingTires,
        });
      }

      const tiresToRemove = currentTires.filter((tireId) => !tires.includes(tireId));

      // t30: este updateMany estaba envuelto en un try/catch que solo hacía console.error y
      // DEJABA SEGUIR EL FLUJO. Si el desvinculado fallaba, la request terminaba respondiendo
      // 200: el cliente creía que la operación había salido bien mientras las cubiertas
      // quedaban apuntando a un vehículo del que ya no forman parte. Un error de escritura
      // acá no es un detalle a loguear, es el motivo para abortar.
      await req.db.Tire.updateMany(
        { _id: { $in: tiresToRemove } },
        { $set: { vehicle: null } }
      );

      for (const tireId of tiresToRemove) {
        const tire = await req.db.Tire.findById(tireId);
        if (tire) {
          await addHistoryEntry(req.db.History, tire._id, {
            type: 'Desasignación',
            vehicle: null,
            km: tire.kilometers,
            status: tire.status,
            ...conAutor(actorDe(req)),
          });
          await tire.save();
        }
      }

      // t30: mismo caso. Tragar el error acá dejaba cubiertas sin vincular al vehículo con un
      // 200 de respuesta, que es exactamente el desync que después hay que salir a reparar
      // con un script.
      await req.db.Tire.updateMany(
        { _id: { $in: tires } },
        { $set: { vehicle: id } }
      );

      // SÓLO las cubiertas que ENTRAN ahora. Registrar una Asignación por cada cubierta del
      // array re-emitía el movimiento en cada guardado del vehículo, aunque no hubiera cambiado
      // nada: movimientos fantasma en el historial y stints inflados en los reportes por móvil.
      const tiresToAdd = tires.filter((tireId) => !currentTires.includes(String(tireId)));

      for (const tireId of tiresToAdd) {
        const tire = await req.db.Tire.findById(tireId);
        if (tire) {
          await addHistoryEntry(req.db.History, tire._id, {
            type: 'Asignación',
            vehicle: id || null,
            kmAlta: tire.kilometers,
            status: tire.status,
            ...conAutor(actorDe(req)),
          });
          await tire.save();
        }
      }

      // Sin este save() el array quedaba sólo en el documento en memoria: se respondía 200 con
      // el estado viejo y los dos lados de la relación quedaban en desacuerdo permanente.
      const asignadas = await req.db.Tire.find({ _id: { $in: tires } }).select('_id');
      vehicle.tires = asignadas.map((t) => t._id);
      await vehicle.save();

      const populatedVehicle = await req.db.Vehicle.findById(id).populate("tires");
      res.json(populatedVehicle);

    } catch (error) {
      console.error("Error al actualizar el vehículo: ", error.message);
      // El `error: error.message` que iba acá filtraba el texto crudo de Mongo al cliente
      // (E11000 con el nombre de la DB del tenant y el índice), justo lo que el handler
      // central ya evita en el resto de la app. El detalle queda en el log del servidor.
      res.status(error.status || 500).json({
        message: error.status ? error.message : "Error al actualizar el vehículo",
        ...(error.field ? { field: error.field } : {}),
      });
    }
  }

  async updateDetails(req, res) {
    try {
      const { id } = req.params;
      const { mobile, licensePlate, brand, type } = req.body;

      const vehicle = await req.db.Vehicle.findById(id);
      if (!vehicle) {
        return res.status(404).json({ message: "Vehículo no encontrado" });
      }

      // Patente normalizada + formato validado contra las máscaras del tenant (t138).
      const plate = assertValidPlate(licensePlate, await getTenantPlateFormats(req.auth.tenantId));

      await assertVehicleUnique(req.db, { mobile, plate, excludeId: id });

      // S1: los opcionales se asignan SOLO si vienen en el body (mismo criterio que
      // updateAxles). El drawer de edición no manda `type`, porque el tipo se define junto
      // con los ejes: asignarlo sin guard lo dejaba en undefined y cada edición de datos le
      // borraba el tipo al vehículo. `type: null` explícito sí lo limpia. `brand` no admite
      // null ni vacío (el validator lo rechaza con 400): es requerido en el modelo.
      const nuevos = { mobile, licensePlate: plate };
      if (brand !== undefined) nuevos.brand = brand;
      if (type !== undefined) nuevos.type = type ?? null;
      // Solo los campos que cambian de verdad entran a la bitácora.
      const cambios = Object.entries(nuevos)
        .filter(([campo, valor]) => (vehicle[campo] ?? null) !== valor)
        .map(([field, despues]) => ({ field, antes: vehicle[field] ?? null, despues }));

      vehicle.mobile = mobile;
      vehicle.licensePlate = plate;
      if (brand !== undefined) vehicle.brand = brand;
      if (type !== undefined) vehicle.type = type;

      const updated = await vehicle.save();
      if (cambios.length) await registrarHistorial(req, vehicle._id, { type: 'Edición', changes: cambios });
      res.json(updated);
    } catch (error) {
      console.error("Error al actualizar detalles del vehículo:", error.message);
      // Duplicado (httpError con status/field): mensaje amable 400 + field. Cualquier otro
      // error mantiene el wrapper 500 histórico. El comentario decía que no filtraba el error
      // crudo de Mongo mientras el código lo mandaba en `error`: ahora es cierto (t30).
      if (error.status) {
        return res.status(error.status).json({ message: error.message, ...(error.field ? { field: error.field } : {}) });
      }
      res.status(500).json({ message: "Error al actualizar el vehículo" });
    }
  }
}

export default new VehicleController();
