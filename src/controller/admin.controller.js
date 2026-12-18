import * as userAdmin from '../services/userAdmin.service.js';
import * as company from '../services/company.service.js';
import { getTenantSummary } from '../services/stats.service.js';
import { getTenantReceipts } from '../services/receipts.service.js';
import { getTenantReports, getVehicleReports, getVehicleWear } from '../services/reports.service.js';
import { asyncHandler } from '../utils/asyncHandler.js';

// Quién hace el cambio: sus permisos vienen de la base (requireActiveTenant), no del token.
const actorDe = (req) => ({ userId: req.auth.userId, permissions: req.auth.permissions });

// Panel de administración (cada endpoint exige su permiso, ver admin.routes). Opera sobre el CONTROL PLANE; el tenant
// se toma SIEMPRE de req.auth.tenantId (nunca del body), así un admin no puede
// tocar usuarios de otro tenant.
//
// Los handlers de escritura de usuarios (create/update/setStatus/resetPassword) y de empresa
// (updateCompany) se dejan con try/catch a propósito: hoy mapean CUALQUIER error a 400. El
// middleware central solo puede reproducir "status || 500", así que forzar 400 a un error
// inesperado (que no sea httpError) exige el catch. El resto (lecturas → 500) se convirtió.
// Los handlers que conservan el catch usan esto: un httpError con status propio (por ejemplo el
// 403 FORBIDDEN de las reglas de la llave) sale con ese status, su field y su code; cualquier
// otro error sigue saliendo 400, como siempre.
function responderError(res, error) {
  const status = error.status >= 400 && error.status < 500 ? error.status : 400;
  res.status(status).json({
    message: error.message,
    ...(error.field ? { field: error.field } : {}),
    ...(typeof error.code === 'string' ? { code: error.code } : {}),
  });
}

class AdminController {
  listUsers = asyncHandler(async (req, res) => {
    res.json(await userAdmin.listUsers(req.auth.tenantId, req.auth.userId));
  });

  async createUser(req, res) {
    try {
      const result = await userAdmin.createUser(req.auth.tenantId, actorDe(req), req.body);
      res.status(201).json(result);
    } catch (error) {
      responderError(res, error);
    }
  }

  async updateUser(req, res) {
    try {
      const user = await userAdmin.updateUser(req.auth.tenantId, actorDe(req), req.params.id, req.body);
      res.json(user);
    } catch (error) {
      responderError(res, error);
    }
  }

  async setUserStatus(req, res) {
    try {
      const user = await userAdmin.setUserStatus(req.auth.tenantId, req.params.id, req.body.status, actorDe(req));
      res.json(user);
    } catch (error) {
      responderError(res, error);
    }
  }

  async resetPassword(req, res) {
    try {
      const result = await userAdmin.resetPassword(req.auth.tenantId, req.params.id, actorDe(req));
      res.json(result); // { user, tempPassword }, la temporal se muestra UNA vez
    } catch (error) {
      responderError(res, error);
    }
  }

  getCompany = asyncHandler(async (req, res) => {
    res.json(await company.getCompany(req.auth.tenantId));
  });

  async updateCompany(req, res) {
    try {
      res.json(await company.updateCompany(req.auth.tenantId, req.body));
    } catch (error) {
      res.status(400).json({ message: error.message });
    }
  }

  summary = asyncHandler(async (req, res) => {
    res.json(await getTenantSummary(req.auth.dbName, await company.getTenantStatuses(req.auth.tenantId)));
  });

  receipts = asyncHandler(async (req, res) => {
    res.json(await getTenantReceipts(req.auth.dbName, req.query));
  });

  reports = asyncHandler(async (req, res) => {
    res.json(await getTenantReports(req.auth.dbName, await company.getTenantStatuses(req.auth.tenantId), req.query));
  });

  vehicleReports = asyncHandler(async (req, res) => {
    res.json(await getVehicleReports(req.auth.dbName, await company.getTenantStatuses(req.auth.tenantId)));
  });

  vehicleWear = asyncHandler(async (req, res) => {
    res.json(await getVehicleWear(req.auth.dbName, req.params.id, await company.getTenantStatuses(req.auth.tenantId)));
  });
}

export default new AdminController();
