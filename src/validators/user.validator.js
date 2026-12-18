import { z } from 'zod';

export const createUserSchema = z.object({
  email: z.string().email(),
  name: z.string().optional(),
  // Legacy: los clientes viejos mandan role; el servicio lo traduce a permisos.
  role: z.enum(['tenant-admin', 'operator']).optional(),
  // Las claves se validan contra el catálogo en el servicio (400 con el motivo). Tiene que estar
  // declarado acá: validate() reemplaza req.body y Zod strippea lo que no conoce.
  permissions: z.array(z.string()).optional(),
});

export const setUserStatusSchema = z.object({
  status: z.enum(['active', 'inactive']),
});

export const updateUserSchema = z
  .object({
    name: z.string().min(1).optional(),
    role: z.enum(['operator', 'tenant-admin']).optional(),
    permissions: z.array(z.string()).optional(),
  })
  .refine((data) => data.name !== undefined || data.role !== undefined || data.permissions !== undefined, {
    message: 'Debe enviar al menos un campo para actualizar (name, role o permissions)',
  });

export const changePasswordSchema = z.object({
  // Opcional a nivel schema: en el PRIMER INGRESO (mustChangePassword) no se re-pide la
  // actual. La obligatoriedad para el cambio voluntario la valida auth.service según el flag.
  currentPassword: z.string().optional(),
  newPassword: z.string().min(6),
});

export const receiptDesignSchema = z.object({
  logo: z.string().nullable().optional(),
  logoPos: z.enum(['left', 'center', 'right']).optional(),
  logoSize: z.enum(['S', 'M', 'L']).optional(),
  showHeader: z.boolean().optional(),
  accent: z.string().optional(),
  font: z.string().optional(),
  textSize: z.enum(['S', 'M', 'L']).optional(),
  align: z.enum(['left', 'center']).optional(),
  duplicado: z.boolean().optional(),
  sections: z.array(z.object({ key: z.string(), label: z.string(), on: z.boolean() })).optional(),
});

export const updateCompanySchema = z.object({
  name: z.string().min(1).optional(),
  cuit: z.string().optional(),
  phone: z.string().optional(),
  address: z.string().optional(),
  receiptPrefix: z.string().optional(),
  receiptFooter: z.string().optional(),
  // Preferencias de DISPLAY (el formato fino lo valida company.service para no duplicar reglas).
  // DEBEN estar declaradas acá: validate() reemplaza req.body con lo parseado y Zod strippea las
  // claves no declaradas, así que un campo ausente del schema se guarda como 200 pero NO persiste.
  plateSeparator: z.string().optional(),
  tireCodePrefix: z.string().optional(),
  // Formatos aceptados de patente (máscaras A/0). Faltaba acá y el PATCH respondía 200 con los
  // formatos de siempre (auditoría 26/10, A1). La normalización y el 400 por máscara inválida
  // los hace company.service; la lista vacía es válida (apaga la validación).
  plateFormats: z.array(z.string()).optional(),
  // Impresión automática al ejecutar una acción. Ver tenant.schema.
  autoPrint: z.boolean().optional(),
  stockStatuses: z
    .array(z.object({ name: z.string().min(1), role: z.enum(['initial', 'stock', 'recap', 'discard']), color: z.string().optional() }))
    .optional(),
  receiptDesign: receiptDesignSchema.optional(),
});

// El body del login llega sin autenticar y sin filtrar: sin schema, un email que no es string
// salía como 500 con el error interno adentro ("email?.toLowerCase is not a function"). No era
// un bypass (el `?.` corta la cadena antes del filtro de Mongo), pero sí una fuga de internals.
export const loginSchema = z.object({
  email: z.string().min(1, 'Ingresá tu email'),
  password: z.string().min(1, 'Ingresá tu contraseña'),
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(1, 'refreshToken requerido'),
});

export const recoverSchema = z.object({
  email: z.string().min(1, 'Ingresá tu email'),
  recoveryCode: z.string().min(1, 'Ingresá tu código de recuperación'),
});

export const resetPasswordSchema = z.object({
  resetToken: z.string().min(1, 'resetToken requerido'),
  newPassword: z.string().min(6),
});

export const recoveryCodeSchema = z.object({
  currentPassword: z.string().min(1, 'Ingresá tu contraseña actual'),
});
