# Backup de TireOps

Backup diario, incremental y cifrado de las bases (control plane + una DB por tenant, incluida la de TMBC).
Sin `mongodump`: lo hace `scripts/backup.js` con el driver de Node. Solo LEE de las bases.

## Cómo funciona

- **Dónde corre:** GitHub Actions, repo **privado** `Lunatico0/tireops-backups`, todos los días 06:17 UTC (03:17 Argentina). No depende de ninguna PC. El workflow vive en `.github/workflows/backup-incremental.yml` de ese repo; la copia de referencia está en [backup-workflow.yml](backup-workflow.yml).
- **Qué guarda:** una copia **full** por semana (`bk-AAAA-MM-DD-full`) y un **diff** por día (`bk-AAAA-MM-DD-diff`) con solo los documentos nuevos, editados o borrados desde el estado anterior (se detectan por hash de cada documento). Los tenants demo efímeros (`demoOf`) no se respaldan; la plantilla sí.
- **Dónde:** como assets de Releases del repo privado (un release por backup). Un release especial `state` guarda el estado (id -> hash) del último backup, también cifrado.
- **Cifrado:** AES-256-GCM, clave en el secret `BACKUP_KEY` del repo privado y en el Bitwarden de Patricio. Sin la clave los archivos no sirven; si se pierde la clave, no hay forma de recuperarlos.
- **Retención:** 28 días. Se conserva siempre el full anterior al corte para que la cadena siga restaurable.
- **Backup anterior:** el workflow `backup-atlas` (mongodump de todo el cluster, ~64 MB por día) quedó deshabilitado el 2026-12-18; sus artefactos vencen solos a los 30 días.
- **Corrida manual:** Actions > backup-incremental > Run workflow (`force` repite aunque ya haya backup del día y sale un diff).
- **Tamaño:** ~115 KB el full y menos de 1 KB un diff sin cambios (a diciembre 2026, 1170 documentos).
- **Secrets del repo privado:** `MONGO_URI`, `CONTROL_PLANE_URI`, `BACKUP_KEY`. Atlas tiene que aceptar las IP de GitHub Actions (hoy acepta cualquiera, igual que Vercel).

## Restaurar

Nunca sobre producción: el script exige un prefijo para las bases nuevas, rechaza un destino que sea el mismo cluster que `MONGO_URI`/`CONTROL_PLANE_URI` y rechaza bases destino con datos.

```bash
# 1. bajar los backups (con la cuenta dueña del repo privado)
mkdir bk && gh release download -R Lunatico0/tireops-backups -p '*.tobk' -D bk

# 2. restaurar en un mongod aparte (local, Docker o un cluster de prueba)
export BACKUP_KEY=<la clave de Bitwarden>
cd backend
node scripts/restore-backup.js --dir ../bk --uri mongodb://127.0.0.1:27017 --prefix restore_
#   --until AAAA-MM-DD   restaura el estado de ese día
#   --compare-with <uri> compara cada base restaurada contra el origen (solo lectura)
```

Elige solo el full más reciente (hasta `--until`) y los diffs posteriores que apuntan a ese full. Las bases quedan como `restore_<nombre>`; para volver a producción hay que mover los datos a mano y a propósito.

## Pruebas

`src/tests/backup/backup.test.js` cubre cifrado, full + diffs, restauración idéntica (tipos BSON, índices, colecciones vacías), rechazo de restaurar sin prefijo o sobre datos, y retención.
