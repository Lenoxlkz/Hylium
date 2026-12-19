import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const cwd = process.cwd();
const nodeModulesDir = path.resolve(cwd, 'node_modules');
const distHtml = path.resolve(cwd, 'dist', 'index.html');
const distServer = path.resolve(cwd, 'dist-server', 'server.js');
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

if (!fs.existsSync(nodeModulesDir)) {
  console.error(
    '[Start] Falta la carpeta "node_modules". Ejecuta primero:\n  npm install\n  npm run build'
  );
  process.exit(1);
}

if (!fs.existsSync(distHtml) || !fs.existsSync(distServer)) {
  console.log('[Start] No se encontró dist/ o dist-server/server.js. Compilando automáticamente...');
  const buildResult = spawnSync(npmCmd, ['run', 'build'], {
    cwd,
    stdio: 'inherit',
  });
  if (buildResult.status !== 0) {
    console.error('[Start] La compilación falló. Revisa los errores anteriores y vuelve a intentar.');
    process.exit(buildResult.status || 1);
  }
}

process.env.NODE_ENV = 'production';
await import(pathToFileURL(distServer).href);
