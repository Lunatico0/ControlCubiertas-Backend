import { requirePermission, requireAnyPermission } from '../../middleware/auth.middleware.js';

const mockRes = () => {
  const res = {};
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
};
const reqCon = (...permisos) => ({ can: (k) => permisos.includes(k) });

describe('requirePermission', () => {
  it('deja pasar si el usuario tiene el permiso', () => {
    let nexted = false;
    requirePermission('tires.view')(reqCon('tires.view'), mockRes(), () => { nexted = true; });
    expect(nexted).toBe(true);
  });

  it('403 FORBIDDEN con el mensaje fijo si no lo tiene', () => {
    const res = mockRes();
    let nexted = false;
    requirePermission('tires.view')(reqCon('vehicles.view'), res, () => { nexted = true; });
    expect(nexted).toBe(false);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ message: 'No tenés permiso para esta acción', code: 'FORBIDDEN' });
  });

  it('403 si la request no pasó por requireActiveTenant (sin req.can)', () => {
    const res = mockRes();
    requirePermission('tires.view')({}, res, () => {});
    expect(res.statusCode).toBe(403);
  });
});

describe('requireAnyPermission', () => {
  it('pasa con que tenga una', () => {
    let nexted = false;
    requireAnyPermission('tires.view', 'vehicles.view')(reqCon('vehicles.view'), mockRes(), () => { nexted = true; });
    expect(nexted).toBe(true);
  });

  it('403 si no tiene ninguna', () => {
    const res = mockRes();
    requireAnyPermission('tires.view', 'vehicles.view')(reqCon('users.view'), res, () => {});
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });
});
