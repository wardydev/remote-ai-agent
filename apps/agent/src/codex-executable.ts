import {accessSync,constants,openSync,readSync,closeSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';

/** Resolve installed npm launchers without executing/parsing their JavaScript. */
export function canonicalCodexExecutable(file:string,platform=process.platform,arch=process.arch):string {
 const canonical=realpathSync(file);
 const header=(name:string)=>{const fd=openSync(name,'r');try{const bytes=Buffer.alloc(4);readSync(fd,bytes,0,4,0);return bytes;}finally{closeSync(fd);}};
 const bytes=header(canonical);
 if(bytes.subarray(0,2).toString()!=='#!'&&!/\.[cm]?js$/i.test(canonical))return canonical;
 let directory=path.dirname(canonical),root:string|undefined;
 for(let depth=0;depth<4;depth++){
  try{if(JSON.parse(readFileSync(path.join(directory,'package.json'),'utf8')).name==='@openai/codex'){root=directory;break;}}catch{/* Not a package root. */}
  directory=path.dirname(directory);
 }
 if(!root||!['x64','arm64'].includes(arch)||!['linux','darwin'].includes(platform))throw new Error('CODEX_NATIVE_EXECUTABLE_REQUIRED');
 const cpu=arch==='arm64'?'aarch64':'x86_64',triple=platform==='linux'?cpu+'-unknown-linux-musl':cpu+'-apple-darwin';
 const vendors:string[]=[];
 try{const require=createRequire(path.join(root,'package.json'));vendors.push(path.join(path.dirname(require.resolve(`@openai/codex-${platform}-${arch}/package.json`)),'vendor'));}catch{/* Older installs bundle vendor directly. */}
 vendors.push(path.join(root,'vendor'));
 for(const vendor of vendors)for(const location of ['bin','codex']){
  const candidate=path.join(vendor,triple,location,'codex');
  try{const native=realpathSync(candidate),magic=header(native).toString('hex');
   if(!statSync(native).isFile()||!(platform==='linux'?['7f454c46']:['cffaedfe','feedfacf','cafebabe','bebafeca','cefaedfe','feedface']).includes(magic))continue;
   accessSync(native,constants.X_OK);return native;
  }catch{/* Try another documented installation layout. */}
 }
 throw new Error('CODEX_NATIVE_EXECUTABLE_REQUIRED');
}
