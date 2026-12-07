import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';

process.env.MAP2MEDIC_PROD = '1';
process.env.NODE_ENV = 'production';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const compiledCjs = path.join(currentDir, 'dist-server', 'server.cjs');

if (fs.existsSync(compiledCjs)) {
  const require = createRequire(import.meta.url);
  require('./dist-server/server.cjs');
} else {
  import('./server.ts').catch((err) => {
    console.error('Failed to start Map2Medic server:', err);
    process.exit(1);
  });
}
