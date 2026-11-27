import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Local Windows operator tool: registers fixed commands; never starts/stops a bot.
if (process.platform !== 'win32') throw new Error('Run setup:project on the Windows RDP.');
const root = fileURLToPath(new URL('../',import.meta.url));
const file = path.join(root,'config','projects.local.json');
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--project-dir')) throw new Error('Usage: pnpm.cmd setup:project [--project-dir <absolute path>]');
const requestedDirectory = args[1] ?? 'C:/Users/Administrator/Downloads/bot-check-service-api';
if (!path.isAbsolute(requestedDirectory)) throw new Error('Project directory must be absolute.');
const projectDir = realpathSync(requestedDirectory);
const node = realpathSync(process.execPath);
const php = realpathSync('C:/php/php.exe');
const npm = realpathSync(path.join(path.dirname(node),'node_modules','npm','bin','npm-cli.js'));
for (const entry of ['package.json','bot-login.php']) if (!existsSync(path.join(projectDir,entry))) throw new Error('Required project file missing: '+entry);
const pkg = JSON.parse(readFileSync(path.join(projectDir,'package.json'),'utf8'));
if (typeof pkg.scripts?.dev !== 'string') throw new Error('package.json must define scripts.dev');
const config = existsSync(file) ? JSON.parse(readFileSync(file,'utf8')) : { configRevision: 0,allowedExecutables: [],projects: [] };
if (!Array.isArray(config.projects) || !Array.isArray(config.allowedExecutables)) throw new Error('Invalid existing registry');
if (config.projects.some((project: { id: string }) => project.id === 'bot-check')) throw new Error('bot-check already exists; review the existing local registry instead of overwriting it.');
config.configRevision = Number(config.configRevision)+1;
config.allowedExecutables = [...new Set([...config.allowedExecutables,node,php])];
config.projects.push({ id: 'bot-check',name: 'Bot check service API',path: projectDir,takeoverConfirmed: false,
  analysis: { enabled: false,sourceFiles: ['bot-login.php','browser-request.php','app.js','server.js','package.json'].filter(name => existsSync(path.join(projectDir,name))),timeoutMs: 90000 },
  scripts: [
    { id: 'api',role: 'api',executable: node,args: [npm,'run','dev'],workingDirectory: projectDir,type: 'long-running',dependsOn: [],quietAfterSeconds: 900,
      health: { url: 'http://127.0.0.1:4567/health',port: 4567,startupTimeoutMs: 30000 } },
    { id: 'bot-login',role: 'bot-login',executable: php,args: [path.join(projectDir,'bot-login.php')],workingDirectory: projectDir,type: 'long-running',dependsOn: ['api'],quietAfterSeconds: 900 },
  ] });
mkdirSync(path.dirname(file),{ recursive: true });
const temporary = file+'.new';
writeFileSync(temporary,JSON.stringify(config,null,2)+'\n',{ mode: 0o600,flag: 'wx' });
if (existsSync(file)) copyFileSync(file,file+'.backup-'+Date.now());
renameSync(temporary,file);
console.log('Registered bot-check/api and bot-check/bot-login. Existing entries retained. No process was started or stopped.');
console.log('Review sourceFiles, stop both manual process trees, then set takeoverConfirmed=true. Enable analysis only after reviewing evidence redaction. Restart Agent to publish the new registry.');
