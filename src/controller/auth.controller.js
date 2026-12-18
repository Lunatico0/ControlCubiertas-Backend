import { getControlModels } from '../db/controlPlane.js';
import * as authService from '../services/auth.service.js';
import { asyncHandler } from '../utils/asyncHandler.js';

class AuthController {
  login = asyncHandler(async (req, res) => {
    const { email, password } = req.body;
    const result = await authService.login(getControlModels(), email, password);
    res.json(result);
  });

  // Se deja con try/catch a propósito: verifyRefreshToken (jwt) tira un error SIN status ante
  // un token inválido/expirado, y hoy ese caso responde 401. Con asyncHandler iría a 500.
  async refresh(req, res) {
    try {
      const { refreshToken } = req.body;
      if (!refreshToken) return res.status(400).json({ message: 'refreshToken requerido' });
      const result = await authService.refresh(getControlModels(), refreshToken);
      res.json(result);
    } catch (error) {
      res.status(401).json({ message: error.message });
    }
  }

  me = asyncHandler(async (req, res) => {
    res.json(await authService.me(getControlModels(), req.auth));
  });

  changePassword = asyncHandler(async (req, res) => {
    // Los tokens devueltos reemplazan a los de la sesión actual: el cambio de contraseña
    // invalida los refresh vivos del usuario, este incluido.
    // Si el usuario no tenía código de recuperación, el resultado trae además `recoveryCode`.
    const result = await authService.changePassword(getControlModels(), req.auth.userId, req.body.currentPassword, req.body.newPassword);
    res.json({ message: 'Contraseña actualizada', ...result });
  });

  recover = asyncHandler(async (req, res) => {
    const { email, recoveryCode } = req.body;
    res.json(await authService.recover(getControlModels(), email, recoveryCode));
  });

  resetPassword = asyncHandler(async (req, res) => {
    const { resetToken, newPassword } = req.body;
    res.json(await authService.resetPassword(getControlModels(), resetToken, newPassword));
  });

  recoveryStatus = asyncHandler(async (req, res) => {
    res.json(await authService.recoveryStatus(getControlModels(), req.auth.userId));
  });

  regenerateRecoveryCode = asyncHandler(async (req, res) => {
    res.json(await authService.regenerateRecoveryCode(getControlModels(), req.auth, req.body.currentPassword));
  });
}

export default new AuthController();
