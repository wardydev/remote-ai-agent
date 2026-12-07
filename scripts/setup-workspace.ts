import {config} from 'dotenv';
import {mkdir,readFile,writeFile,realpath,access} from 'node:fs/promises';
import path from 'node:path';
config({path:process.env.ENV_FILE??'.env.agent-vps'});
const root=process.env.WORKSPACE_ROOT,data=process.env.AGENT_DATA_DIR,file=process.env.SCRIPT_REGISTRY_FILE;
if(!root||!data||!file||![root,data,file].every(path.isAbsolute))throw new Error('Set absolute WORKSPACE_ROOT, AGENT_DATA_DIR and SCRIPT_REGISTRY_FILE in ENV_FILE first.');
await mkdir(root,{recursive:true,mode:0o700});await mkdir(data,{recursive:true,mode:0o700});await mkdir(path.dirname(file),{recursive:true,mode:0o700});
try{await access(file);console.log('Existing registry retained. No project or process changed.');}
catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
 const control=path.join(await realpath(root),'workspace');await mkdir(control,{recursive:true,mode:0o700});
 await writeFile(path.join(control,'README.md'),'# Workspace manager\nUse the workspace tool to plan/register projects and CloudPanel sites. Never store credentials here. Switch to the registered project before changing its code.\n',{flag:'wx',mode:0o600}).catch((error:NodeJS.ErrnoException)=>{if(error.code!=='EEXIST')throw error;});
 await writeFile(file,JSON.stringify({configRevision:1,allowedExecutables:[await realpath(process.execPath)],projects:[{id:'workspace',name:'Workspace manager',path:control,takeoverConfirmed:true,analysis:{enabled:true,sourceFiles:[]},scripts:[]}]},null,2)+'\n',{flag:'wx',mode:0o600});console.log('Workspace manager registered. No repository cloned or application started.');
}
