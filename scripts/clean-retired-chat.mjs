import {rmSync} from 'node:fs';
// tsc does not remove outputs whose source was deleted. Remove only the retired
// Mini App Chat runner artifacts so deploys cannot retain the old entry points.
for(const name of ['mini-rpc','mini-git','workspace-tools','codex-rpc-errors'])for(const suffix of ['.js','.js.map','.d.ts','.d.ts.map'])rmSync(new URL('../apps/agent/dist/'+name+suffix,import.meta.url),{force:true});
