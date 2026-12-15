import crypto from 'node:crypto';

// Código de recuperación personal: 16 caracteres de un alfabeto sin ambiguos (sin O, I, L, 0, 1),
// presentado como XXXX-XXXX-XXXX-XXXX. Se muestra UNA vez; en la base queda solo el bcrypt del
// código normalizado.
const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 31 caracteres
const LARGO = 16;

export const formatRecoveryCode = (normalizado) => normalizado.match(/.{1,4}/g).join('-');

// Mayúsculas, sin guiones ni espacios: es lo que se hashea y lo que se compara.
export const normalizeRecoveryCode = (input) =>
  String(input ?? '').toUpperCase().replace(/[\s-]+/g, '');

export const generateRecoveryCode = () => {
  let code = '';
  for (let i = 0; i < LARGO; i++) code += ALFABETO[crypto.randomInt(ALFABETO.length)];
  return formatRecoveryCode(code);
};
