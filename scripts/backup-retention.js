// Lee por stdin la lista de tags (uno por línea) y imprime los que hay que borrar.
// Uso: gh release list --json tagName -q '.[].tagName' | node scripts/backup-retention.js [dias=28]
import fs from 'node:fs';
import { planRetention } from '../src/backup/backup.js';

const tags = fs.readFileSync(0, 'utf8').split(/\s+/).filter(Boolean);
const days = Number(process.argv[2] || 28);
const today = new Date().toISOString().slice(0, 10);
for (const t of planRetention(tags, today, days)) console.log(t);
