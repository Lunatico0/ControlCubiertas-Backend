import { Router } from 'express';
import AuthController from '../controller/auth.controller.js';
import { authenticate, requireActiveTenant } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.js';
import { loginRateLimit, recoverRateLimit } from '../middleware/loginRateLimit.js';
import {
  changePasswordSchema,
  loginSchema,
  recoverSchema,
  recoveryCodeSchema,
  refreshSchema,
  resetPasswordSchema,
} from '../validators/user.validator.js';

const router = Router();

router.post('/login', loginRateLimit, validate(loginSchema), (req, res, next) => AuthController.login(req, res, next));
router.post('/refresh', validate(refreshSchema), (req, res, next) => AuthController.refresh(req, res, next));
// Sesión actual con permisos frescos. Pasa por requireActiveTenant: un usuario inactivo o un
// tenant caído cortan acá con su code.
router.get('/me', authenticate, requireActiveTenant, (req, res, next) => AuthController.me(req, res, next));
router.post('/change-password', authenticate, validate(changePasswordSchema), (req, res, next) => AuthController.changePassword(req, res, next));

// Recuperación de contraseña por código personal (sin mail). recover y reset-password son públicos.
router.post('/recover', recoverRateLimit, validate(recoverSchema), (req, res, next) => AuthController.recover(req, res, next));
router.post('/reset-password', validate(resetPasswordSchema), (req, res, next) => AuthController.resetPassword(req, res, next));
router.get('/recovery-code', authenticate, (req, res, next) => AuthController.recoveryStatus(req, res, next));
router.post('/recovery-code', authenticate, validate(recoveryCodeSchema), (req, res, next) => AuthController.regenerateRecoveryCode(req, res, next));

export default router;
