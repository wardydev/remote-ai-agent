import { readFileSync, lstatSync } from 'node:fs';
import path from 'node:path';
import type { RegisteredProject } from './script-registry.js';
import { projectInventory } from './project-source.js';

/** Conservative static discovery: literal Express routes with a resolvable mount only. */
export function discoverServiceTests(project: Pick<RegisteredProject,'path'|'scripts'|'serviceTests'>): RegisteredProject['serviceTests'] {
  const tests = [...project.serviceTests];
  const add = (scriptId:string, url:string, method:'GET'|'POST', label:string) => {
    if(tests.length>=16 || tests.some(test=>test.url===url&&test.method===method&&test.scriptId===scriptId))return;
    let id=(scriptId+'-'+label.replace(/[^a-z0-9_-]+/gi,'-').replace(/^-|-$/g,'')).slice(0,58);
    if(tests.some(test=>test.id===id))return;
    tests.push({id,name:label.slice(0,80),scriptId,url,method,effect:'Ditemukan dari konfigurasi/source. Request ke service aktif; efek DB/login/notifikasi belum dipastikan. Tinjau sebelum menjalankan.',expectedStatus:200,cookiePlacement:'header',cookieField:'cookie',assertions:[]});
  };
  for(const script of project.scripts.filter(script=>script.enabled!==false&&script.health)){
    const base=new URL(script.health!.url);add(script.id,base.href,'GET','health');
    try{
      const sources=new Map<string,string>();let bytes=0;
      for(const file of projectInventory(project.path).filter(file=>/\.[cm]?js$/.test(file)).slice(0,100)){
        const stat=lstatSync(path.join(project.path,file));if(stat.size>49152||bytes+stat.size>524288)continue;
        sources.set(file,readFileSync(path.join(project.path,file),'utf8'));bytes+=stat.size;
      }
      const mounts=new Map<string,string>();
      for(const [file,source] of sources){
        // app.use('/api', checkRoutes, loginRoutes) with local require bindings.
        const imports=new Map<string,string>();
        for(const match of source.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*require\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g)){
          const stem=path.posix.normalize(path.posix.join(path.posix.dirname(file),match[2]!));const target=[stem,stem+'.js',stem+'.cjs',stem+'/index.js'].find(candidate=>sources.has(candidate));if(target)imports.set(match[1]!,target);
        }
        for(const match of source.matchAll(/\bapp\.use\(\s*["'](\/[^"']*)["']\s*,([^)]{1,300})\)/g))for(const name of match[2]!.split(',').map(value=>value.trim())){const target=imports.get(name);if(target){if(mounts.has(target)&&mounts.get(target)!==match[1])mounts.set(target,'?');else mounts.set(target,match[1]!);}}
      }
      for(const [file,source] of sources)for(const match of source.matchAll(/\b(app|router)\.(get|post)\(\s*["'](\/[^"']*)["']/g)){
        const prefix=match[1]==='app'?'':mounts.get(file);if(prefix===undefined||prefix==='?')continue;
        const endpoint=(prefix.replace(/\/$/,'')+match[3]).replace(/\/+/g,'/');
        if(!/^\/[A-Za-z0-9_/-]*$/.test(endpoint))continue;
        add(script.id,new URL(endpoint,base.origin).href,match[2]!.toUpperCase() as 'GET'|'POST',endpoint==='/'?'root':endpoint.slice(1));
      }
    }catch{/* Discovery failure never invents endpoints or prevents existing process controls. */}
  }
  return tests;
}
