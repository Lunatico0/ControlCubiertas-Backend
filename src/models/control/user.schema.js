import mongoose from 'mongoose';

// Vive en el CONTROL PLANE (DB central). El login (email+password) ocurre ANTES de saber
// qué DB de negocio usar, por eso los users son centrales: un lookup por email resuelve
// identidad + tenantId. Email único GLOBAL (suficiente para "solo tenant-admin").
export const userSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    name: { type: String },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    role: { type: String, enum: ['tenant-admin', 'operator'], default: 'operator' },
    // Permisos individuales (claves de utils/permissions.js). Es la verdad cuando existe, aunque
    // sea vacía. Sin el campo (documento viejo, aún sin migrar) se resuelve por `role`. `role`
    // queda como valor calculado para los clientes viejos: la llave (users.permissions) decide.
    permissions: { type: [String], default: undefined },
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
    mustChangePassword: { type: Boolean, default: false },
    // Se incrementa en cada cambio de contraseña (voluntario, de primer ingreso o reset del
    // admin). El refresh token lleva el valor con el que se emitió: si no coincide con el
    // actual, refresh() lo rechaza. Es lo que corta las sesiones vivas de un password robado.
    tokenVersion: { type: Number, default: 0 },
    // Código de recuperación de contraseña (sin proveedor de mail). Solo se guarda el bcrypt del
    // código normalizado; el código en claro se muestra una vez. NUNCA se devuelve al cliente.
    recoveryCodeHash: { type: String },
    recoveryCodeCreatedAt: { type: Date },
  },
  { timestamps: true }
);
