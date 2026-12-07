import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

process.env.MAP2MEDIC_PROD = '1';
process.env.NODE_ENV = 'production';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const compiledEntry = path.join(__dirname, 'dist-server', 'server.mjs');

if (fs.existsSync(compiledEntry)) {
  await import('./dist-server/server.mjs');
} else {
  await import('./server.ts');
}
