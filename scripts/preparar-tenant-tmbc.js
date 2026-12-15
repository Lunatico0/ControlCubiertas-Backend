// Deja la empresa lista para el uso real, con una de dos opciones (decide Patricio):
//
//   --modo borrar  Vacía los datos operativos de la base del tenant: cubiertas, historial,
//                  vehículos, historial de vehículos y el contador de comprobantes (vuelve a 1).
//                  NO toca la configuración de la empresa ni los usuarios.
//   --modo mover   Primero COPIA la base entera a un tenant nuevo de pruebas (se crea el Tenant
//                  en el control plane, sin usuarios), verifica que la copia tenga los mismos
//                  conteos y recién ahí vacía la base original como en "borrar".
//
// Por default es DRY-RUN: solo muestra qué haría. Para escribir hace falta --apply.
//
// Uso (desde backend/):
//   node scripts/preparar-tenant-tmbc.js --tenant-db Control-Cubiertas-Demo --modo borrar
//   node scripts/preparar-tenant-tmbc.js --tenant-db Control-Cubiertas-Demo --modo mover \
//        --destino-db tenant_tmbc_pruebas --destino-nombre "TMBC Pruebas"
//   (agregar --apply para ejecutar)
//
// Toma CONTROL_PLANE_URI y MONGO_URI del .env (o del entorno). ESCRIBE EN LA BASE QUE APUNTEN:
// leelo entero y confirmá contra qué cluster va antes de usar --apply.
import { config } from 'dotenv';
import mongoose from 'mongoose';

config();

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const getArg = (flag) => {
  const i = args.indexOf(flag);
  return i !== -1 ? args[i + 1] : undefined;
};

const tenantDb = getArg('--tenant-db');
const modo = getArg('--modo');
const destinoDb = getArg('--destino-db');
const destinoNombre = getArg('--destino-nombre');

if (!tenantDb || !['borrar', 'mover'].includes(modo)) {
  console.error('Uso: --tenant-db <dbName> --modo borrar|mover [--destino-db <dbName> --destino-nombre "<nombre>"] [--apply]');
  process.exit(1);
}
if (modo === 'mover' && (!destinoDb || !destinoNombre)) {
  console.error('El modo mover necesita --destino-db y --destino-nombre.');
  process.exit(1);
}
if (modo === 'mover' && destinoDb === tenantDb) {
  console.error('El destino no puede ser la misma base que el origen.');
  process.exit(1);
}

// Colecciones operativas que se vacían. La config de la empresa vive en el Tenant del control
// plane, así que no se toca.
const OPERATIVAS = ['tires', 'histories', 'vehicles', 'vehiclehistories', 'receiptcounters'];

const clusterUri = (uri) => {
  const u = new URL(uri);
  u.pathname = '/';
  return u.toString();
};

const conteos = async (db) => {
  const out = {};
  for (const c of await db.listCollections().toArray()) {
    if (c.type === 'view') continue;
    out[c.name] = await db.collection(c.name).countDocuments();
  }
  return out;
};

const control = await mongoose.createConnection(process.env.CONTROL_PLANE_URI).asPromise();
const datos = await mongoose.createConnection(clusterUri(process.env.MONGO_URI)).asPromise();

try {
  const Tenants = control.db.collection('tenants');
  const Users = control.db.collection('users');

  const tenant = await Tenants.findOne({ dbName: tenantDb });
  if (!tenant) throw new Error(`No existe ningún tenant con dbName "${tenantDb}".`);
  if (tenant.isDemoTemplate || tenant.demoOf) throw new Error(`"${tenant.name}" es de la demo, no se toca con este script.`);

  const origen = datos.useDb(tenantDb).db;
  const antes = await conteos(origen);
  const usuarios = await Users.find({ tenantId: tenant._id }, { projection: { email: 1, role: 1 } }).toArray();

  console.log(APPLY ? 'APLICANDO' : 'DRY-RUN (usá --apply para escribir)');
  console.log(`  Control plane: ${new URL(process.env.CONTROL_PLANE_URI).host}`);
  console.log(`  Tenant: "${tenant.name}" (${tenantDb}), modo: ${modo}`);
  console.log(`  Usuarios (se conservan): ${usuarios.map((u) => `${u.email} [${u.role}]`).join(', ') || 'ninguno'}`);
  console.log(`  Conteos actuales: ${JSON.stringify(antes)}`);

  if (modo === 'mover') {
    if (await Tenants.findOne({ dbName: destinoDb })) throw new Error(`Ya existe un tenant con dbName "${destinoDb}".`);
    const destino = datos.useDb(destinoDb).db;
    const yaHay = Object.values(await conteos(destino)).reduce((a, b) => a + b, 0);
    if (yaHay > 0) throw new Error(`La base "${destinoDb}" ya tiene datos. No se pisa nada.`);

    console.log(`  Copiaría todo a "${destinoNombre}" (${destinoDb}) y crearía su Tenant sin usuarios.`);

    if (APPLY) {
      for (const c of await origen.listCollections().toArray()) {
        if (c.type === 'view') continue;
        const docs = await origen.collection(c.name).find().toArray();
        if (docs.length) await destino.collection(c.name).insertMany(docs, { ordered: true });
        const idx = (await origen.collection(c.name).indexes()).filter((i) => i.name !== '_id_');
        for (const { key, v, ns, ...opts } of idx) await destino.collection(c.name).createIndex(key, opts);
      }
      const despues = await conteos(destino);
      for (const [col, n] of Object.entries(antes)) {
        if ((despues[col] || 0) !== n) throw new Error(`La copia de "${col}" no coincide (${despues[col] || 0} de ${n}). No se vació el origen.`);
      }
      const { _id, ...resto } = tenant;
      await Tenants.insertOne({ ...resto, name: destinoNombre, dbName: destinoDb, createdAt: new Date(), updatedAt: new Date() });
      console.log(`  Copia verificada: ${JSON.stringify(despues)}`);
    }
  }

  const aVaciar = OPERATIVAS.filter((c) => antes[c]);
  console.log(`  Vaciaría: ${aVaciar.map((c) => `${c} (${antes[c]})`).join(', ') || 'nada'}`);

  if (APPLY) {
    for (const c of aVaciar) await origen.collection(c).deleteMany({});
    console.log(`  Listo. Conteos ahora: ${JSON.stringify(await conteos(origen))}`);
  }
} catch (e) {
  console.error(`\nERROR: ${e.message}`);
  process.exitCode = 1;
} finally {
  await control.close();
  await datos.close();
}
