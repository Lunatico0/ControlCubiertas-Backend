import express from 'express';
import { requirePermission } from '../middleware/auth.middleware.js';
import VehicleController from '../controller/vehicle.controller.js';
import { validateVehicleExists } from '../middleware/vehicleExists.js';
import vehicleController from '../controller/vehicle.controller.js';
import { validate } from '../middleware/validate.js';
import { createVehicleSchema, updateAxlesSchema, updateVehicleServiceSchema, createVehicleTypeSchema, updateVehicleDetailsSchema, updateVehicleTiresSchema, updateVehicleKmSchema } from '../validators/vehicle.validator.js';

const router = express.Router();

/**
 * @swagger
 * /api/vehicles:
 *   get:
 *     summary: Obtener todos los vehículos
 *     tags: [Vehículos]
 *     responses:
 *       200:
 *         description: Lista de todos los vehículos
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Vehicle'
 *       500:
 *         description: Error del servidor
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.get('/', requirePermission('vehicles.view'), VehicleController.getAll);

// Tipos de vehículo custom del tenant. DEBEN declararse ANTES de GET '/:id' (sino
// '/types' es capturado como :id="types").
router.get('/types', requirePermission('vehicles.view'), VehicleController.listVehicleTypes);
router.post('/types', requirePermission('vehicles.create'), validate(createVehicleTypeSchema), VehicleController.createVehicleType);

/**
 * @swagger
 * /api/vehicles/{id}:
 *   get:
 *     summary: Obtener un vehículo por ID
 *     tags: [Vehículos]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: ID del vehículo
 *     responses:
 *       200:
 *         description: Datos del vehículo con cubiertas
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Vehicle'
 *       404:
 *         description: Vehículo no encontrado
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.get('/:id', requirePermission('vehicles.view'), validateVehicleExists, VehicleController.getById);

/**
 * @swagger
 * /api/vehicles/{id}/positions:
 *   get:
 *     summary: Posiciones de cubierta del vehículo (esquema de ejes + ocupación)
 *     tags: [Vehículos]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: ID del vehículo
 *     responses:
 *       200:
 *         description: Lista de posiciones derivadas de los ejes, con la cubierta montada en cada una (o null)
 *       404:
 *         description: Vehículo no encontrado
 */
router.get('/:id/positions', requirePermission('vehicles.view'), VehicleController.getPositions);

/**
 * @swagger
 * /api/vehicles/{id}/axles:
 *   patch:
 *     summary: Configurar el esquema de ejes de un vehículo existente
 *     tags: [Vehículos]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Vehículo actualizado con su esquema de ejes
 *       400:
 *         description: Datos inválidos
 *       404:
 *         description: Vehículo no encontrado
 */
router.patch('/:id/axles', requirePermission('vehicles.edit'), validate(updateAxlesSchema), VehicleController.updateAxles);

/**
 * @swagger
 * /api/vehicles/{id}/service:
 *   patch:
 *     summary: Marcar un vehículo fuera de servicio (o devolverlo al servicio)
 *     description: >
 *       Anotación sobre el vehículo: no lo da de baja ni toca sus cubiertas montadas. Un
 *       vehículo fuera de servicio deja de contar como pendiente en la lista del día.
 *     tags: [Vehicles]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [outOfService]
 *             properties:
 *               outOfService:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Vehículo actualizado
 *       400:
 *         description: Datos inválidos
 *       404:
 *         description: Vehículo no encontrado
 */
/**
 * @swagger
 * /api/vehicles/{id}/kilometers:
 *   patch:
 *     summary: Registrar los km del vehículo (bajarlos: solo admin y con motivo)
 *     tags: [Vehículos]
 *     responses:
 *       200:
 *         description: Vehículo actualizado
 *       400:
 *         description: Km inválidos o falta el motivo al bajar
 *       403:
 *         description: Solo un administrador puede bajar los km
 */
router.patch('/:id/kilometers', requirePermission('vehicles.km'), validate(updateVehicleKmSchema), validateVehicleExists, VehicleController.setKilometers);

/**
 * @swagger
 * /api/vehicles/{id}/history:
 *   get:
 *     summary: Historial del vehículo (alta, edición, ejes, servicio, km), del más nuevo al más viejo
 *     tags: [Vehículos]
 *     responses:
 *       200:
 *         description: Lista de entradas
 *       404:
 *         description: Vehículo no encontrado
 */
router.get('/:id/history', requirePermission('vehicles.view'), validateVehicleExists, VehicleController.getHistory);

router.patch('/:id/service', requirePermission('vehicles.km'), validate(updateVehicleServiceSchema), VehicleController.setService);

/**
 * @swagger
 * /api/vehicles:
 *   post:
 *     summary: Crear un nuevo vehículo
 *     tags: [Vehículos]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - brand
 *               - mobile
 *               - licensePlate
 *             properties:
 *               brand:
 *                 type: string
 *                 description: Marca del vehículo
 *               mobile:
 *                 type: string
 *                 description: Número de móvil único
 *               licensePlate:
 *                 type: string
 *                 description: Patente del vehículo
 *               type:
 *                 type: string
 *                 description: Tipo de vehículo
 *               tires:
 *                 type: array
 *                 items:
 *                   type: string
 *                 description: Array de IDs de cubiertas a asignar
 *     responses:
 *       201:
 *         description: Vehículo creado exitosamente
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Vehicle'
 *       400:
 *         description: Datos inválidos o cubiertas ya asignadas
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                 conflictingTires:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/Tire'
 */
router.post('/', requirePermission('vehicles.create'), validate(createVehicleSchema), VehicleController.create);

/**
 * @swagger
 * /api/vehicles/{id}/details:
 *   put:
 *     summary: Actualizar detalles de un vehículo
 *     tags:
 *       - Vehículos
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: ID del vehículo a actualizar
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               brand:
 *                 type: string
 *                 description: Marca del vehículo
 *               mobile:
 *                 type: string
 *                 description: Número de móvil (ej. "Movil 10")
 *               licensePlate:
 *                 type: string
 *                 description: Patente del vehículo
 *               type:
 *                 type: string
 *                 description: Tipo de vehículo
 *               tires:
 *                 type: array
 *                 description: IDs de las cubiertas asignadas
 *                 items:
 *                   type: string
 *             required:
 *               - mobile
 *               - licensePlate
 *     responses:
 *       '200':
 *         description: Vehículo actualizado correctamente
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Vehicle'
 *       '400':
 *         description: Error de validación o cubiertas en conflicto
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                 conflictingTires:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/Tire'
 *       '404':
 *         description: Vehículo no encontrado
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 */
router.put('/details/:id', requirePermission('vehicles.edit'), validate(updateVehicleDetailsSchema), validateVehicleExists, vehicleController.updateDetails);

/**
 * @swagger
 * /api/vehicles/{id}:
 *   put:
 *     summary: Actualizar un vehículo
 *     tags: [Vehículos]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: ID del vehículo
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               brand:
 *                 type: string
 *               mobile:
 *                 type: string
 *               licensePlate:
 *                 type: string
 *               type:
 *                 type: string
 *               tires:
 *                 type: array
 *                 items:
 *                   type: string
 *                 description: Array de IDs de cubiertas
 *     responses:
 *       200:
 *         description: Vehículo actualizado exitosamente
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Vehicle'
 *       400:
 *         description: Datos inválidos o cubiertas ya asignadas
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                 conflictingTires:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/Tire'
 *       404:
 *         description: Vehículo no encontrado
 */
router.put('/:id', requirePermission('tires.mount'), validate(updateVehicleTiresSchema), validateVehicleExists, VehicleController.update);

export default router;
