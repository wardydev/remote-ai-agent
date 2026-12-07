import {config} from 'dotenv';
import {access} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {agentConfigSchema} from '../apps/agent/src/config.js';
import {resolveCodexExecutable} from '../apps/agent/src/codex-usage.js';
import {bridgeFile} from '../apps/agent/src/backend-bridge.js';
import {runCommand} from '../apps/agent/src/workspace-manager.js';
config({path:process.env.ENV_FILE??'.env.agent'});
const parsed=agentConfigSchema.safeParse(process.env);
if(!parsed.success){console.error('Invalid Agent configuration fields: '+parsed.error.issues.map(e=>e.path.join('.')).join(', '));process.exit(1);}
const c=parsed.data;if(c.WORKSPACE_MANAGEMENT_ENABLED!=='true'||c.BACKEND_MCP_ENABLED==='false')throw new Error('Enable workspace management and backend MCP on the Agent first.');
const entry=fileURLToPath(new URL('../apps/agent/dist/backend-mcp-entry.js',import.meta.url));
await access(entry).catch(()=>{throw new Error('Build Agent first: pnpm build');});
try{
 await runCommand(resolveCodexExecutable(c.CODEX_EXECUTABLE),['mcp','add','arkad-backend','--',process.execPath,entry,'--connection-file',bridgeFile(c.AGENT_DATA_DIR!)],{timeout:15000});
 console.log('ARKAD_BACKEND_MCP_REGISTERED: restart Codex CLI in the registered project folder. Agent must remain running. Existing account and other MCP servers retained.');
}catch{console.error('BACKEND_MCP_SETUP_FAILED: check Codex executable, CODEX_HOME and config permissions. Raw diagnostics omitted.');process.exitCode=1;}
