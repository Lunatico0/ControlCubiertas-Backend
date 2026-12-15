import { generateRecoveryCode, normalizeRecoveryCode, formatRecoveryCode } from '../../utils/recoveryCode.js';

describe('código de recuperación', () => {
  it('tiene formato XXXX-XXXX-XXXX-XXXX con alfabeto sin ambiguos', () => {
    for (let i = 0; i < 50; i++) {
      const code = generateRecoveryCode();
      expect(code).toMatch(/^[A-HJKMNP-Z2-9]{4}(-[A-HJKMNP-Z2-9]{4}){3}$/);
      expect(code).not.toMatch(/[OIL01]/);
    }
  });

  it('no repite códigos', () => {
    const set = new Set(Array.from({ length: 100 }, generateRecoveryCode));
    expect(set.size).toBe(100);
  });

  it('normaliza mayúsculas, guiones y espacios', () => {
    expect(normalizeRecoveryCode(' abcd-efgh jkmn-p234 ')).toBe('ABCDEFGHJKMNP234');
    expect(normalizeRecoveryCode('ABCD-EFGH-JKMN-P234')).toBe('ABCDEFGHJKMNP234');
  });

  it('formatea 16 caracteres en grupos de 4', () => {
    expect(formatRecoveryCode('ABCDEFGHJKMNP234')).toBe('ABCD-EFGH-JKMN-P234');
  });
});
