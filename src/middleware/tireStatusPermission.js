import { getTenantStatuses } from '../services/company.service.js';
import { roleOf } from '../utils/statuses.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const FORBIDDEN = { message: 'No tenés permiso para esta acción', code: 'FORBIDDEN' };

// PATCH /api/tires/:id/status: el permiso depende del ROL del estado destino (nunca del nombre,
// el tenant los configura): discard => tires.discard, recap => tires.recap, el resto
// (initial, stock) => tires.edit. Recibir del recapado (el origen es el estado de rol recap)
// lo cubre tires.recap, porque es la otra mitad del mismo circuito. Un estado que no existe
// cae en tires.edit y lo rechaza el controlador con su 400. Va DESPUÉS de validateTireExists
// (usa req.tire para el estado de origen).
export const requireStatusPermission = asyncHandler(async (req, res, next) => {
  const statuses = await getTenantStatuses(req.auth.tenantId);
  const destino = roleOf(statuses, req.body?.status);
  const origen = roleOf(statuses, req.tire?.status);

  let permitido;
  if (destino === 'discard') permitido = req.can('tires.discard');
  else if (destino === 'recap') permitido = req.can('tires.recap');
  else if (origen === 'recap') permitido = req.can('tires.recap') || req.can('tires.edit');
  else permitido = req.can('tires.edit');

  if (!permitido) return res.status(403).json(FORBIDDEN);
  next();
});
