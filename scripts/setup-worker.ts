import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../',import.meta.url));
const file = path.join(root,'config','projects.local.json');
if (existsSync(file)) { console.error('Local registry already exists; refusing overwrite.'); process.exit(1); }
const workspace = path.join(root,'fixtures','dummy-worker');
mkdirSync(path.dirname(file), { recursive: true });
writeFileSync(file,JSON.stringify({ configRevision: 1,allowedExecutables: [process.execPath], projects: [{
  id: 'poc',name: 'Dummy worker only',path: workspace,scripts: [{ id: 'dummy-node',executable: process.execPath,
    args: [path.join(workspace,'worker.mjs')],workingDirectory: workspace,type: 'long-running',
  }],
}] },null,2)+'\n',{ mode: 0o600,flag: 'wx' });
console.log('Created config/projects.local.json for the existing dummy Node worker only.');
console.log('Set SCRIPT_REGISTRY_FILE to that absolute path and AGENT_DATA_DIR to a persistent private directory.');
