// Las entradas anuladas (Q7) no se borran, pero no cuentan para nada: ni historial, ni estado,
// ni conteos, ni reportes. Todo find de History lo mezcla en el filtro.
export const SIN_ANULADAS = { anulada: { $ne: true } };
