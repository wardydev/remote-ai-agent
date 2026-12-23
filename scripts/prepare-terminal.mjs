import {createRequire} from 'node:module';
import {chmodSync,existsSync} from 'node:fs';
import path from 'node:path';
// Some package archives lose executable mode on macOS's spawn helper. Repair
// only this dependency-owned binary, never project files or user permissions.
if(process.platform!=='win32'){
 const require=createRequire(new URL('../apps/agent/package.json',import.meta.url));
 const entry=require.resolve('node-pty');
 for(const relative of ['../prebuilds/'+process.platform+'-'+process.arch+'/spawn-helper','../build/Release/spawn-helper']){
  const helper=path.resolve(path.dirname(entry),relative);if(existsSync(helper))chmodSync(helper,0o755);
 }
}
