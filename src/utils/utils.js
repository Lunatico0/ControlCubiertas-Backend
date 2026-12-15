export const toCorrectionType = (type) => {
  if (!type) return 'Corrección-Otro';
  return type.startsWith('Corrección-')
    ? type
    : `Corrección-${type}`;
};

export const addHistoryEntry = async (History, tireId, data) => {
  await History.create({
    ...data,
    // Si el llamador trae una fecha (corrección de datos con fecha manual) se respeta; antes se
    // pisaba siempre con "ahora" y esa fecha se perdía en silencio.
    date: data.date ?? new Date(),
    tire: tireId, // Asociar correctamente
  });
};

export const recalculateTireState = (history) => {
  let currentVehicle = null;
  let currentStatus = null;
  let totalKilometers = 0;
  let lastAssignmentKm = 0;
  // Sin Alta en el historial (dato cargado por fuera de la app) no hay base para recalcular
  // estado ni km: quien aplica el estado conserva los del documento.
  let hasAlta = false;

  // Las anuladas (Q7) no existen a los efectos del estado.
  const sorted = history.filter((e) => !e.anulada).sort((a, b) => new Date(a.date) - new Date(b.date));

  const correctedIds = new Set(sorted.filter(e => e.corrects).map(e => e.corrects.toString()));
  const validEntries = sorted.filter(entry => !correctedIds.has(entry._id.toString()));

  for (const entry of validEntries) {
    switch (entry.type) {
      case 'Alta':
      case 'Corrección-Alta':
        // Una cubierta usada entra con km: son la base del total, no se pierden al recalcular.
        hasAlta = true;
        // Una Corrección-Alta SIN `corrects` es la corrección de DATOS (serie, marca...): guarda el
        // total vigente como foto, no km nuevos. Sumarla duplicaba los km de la Alta original.
        const soloDatos = entry.type === 'Corrección-Alta' && !entry.corrects;
        if (!soloDatos && typeof entry.km === 'number' && entry.km > 0) totalKilometers += entry.km;
        if (entry.status) currentStatus = entry.status;
        break;
      case 'Estado':
      case 'Corrección-Estado':
        if (entry.status) currentStatus = entry.status;
        break;

      case 'Asignación':
      case 'Corrección-Asignación':
        currentVehicle = entry.vehicle;
        if (typeof entry.kmAlta === 'number') {
          lastAssignmentKm = entry.kmAlta;
        }
        break;

      case 'Desasignación':
      case 'Corrección-Desasignación': {
        currentVehicle = null;
        const kmAlta = (typeof entry.kmAlta === 'number') ? entry.kmAlta : lastAssignmentKm;
        const kmBaja = entry.kmBaja ?? 0;
        const diff = kmBaja - kmAlta;
        if (!isNaN(diff) && diff > 0) totalKilometers += diff;
        break;
      }

      default:
        break;
    }
  }

  return {
    currentVehicle,
    currentStatus,
    totalKilometers,
    lastAssignmentKm,
    hasAlta
  };
};

// Id de una ref que puede venir populada (documento con _id) o cruda (ObjectId / string).
export const idOf = (ref) => (ref ? String(ref._id ?? ref) : null);

export const updateTireFromState = (tireDoc, state) => {
  // Un código de posición (E1-D, E2-DE, ...) solo significa algo en el vehículo donde se tomó.
  // Si la cubierta queda sin vehículo, o pasa a OTRO, la posición vieja se limpia: si no,
  // queda "E1-D" en depósito (S7) o la posición del camión viejo sobre el nuevo (N6). Quien
  // restaura una posición válida (deshacer una desasignación) la setea después de esto.
  if (!state.currentVehicle || idOf(state.currentVehicle) !== idOf(tireDoc.vehicle)) {
    tireDoc.position = null;
  }
  tireDoc.vehicle = state.currentVehicle;
  if (state.hasAlta === false) {
    // Historial sin Alta: el estado y los km del documento son la única fuente confiable.
    tireDoc.status = state.currentStatus ?? tireDoc.status;
  } else {
    tireDoc.status = state.currentStatus;
    tireDoc.kilometers = state.totalKilometers;
  }
};
