import{createRequire}from'node:module';
import path from'node:path';
const require=createRequire(import.meta.url);
export function miniAssets():Record<string,{file:string|URL;type:string}>{
 const root=new URL('../ui/mini/',import.meta.url),entry=require.resolve('@xterm/xterm');
 const html={file:new URL('index.html',root),type:'text/html'};
 return{'/mini-app':html,'/mini-app/':html,
  ...Object.fromEntries(['app.js','notification-panel.js','session-access.js','workspace-forms.js','account-status.js','terminal-channel.js','style.css'].map(file=>['/mini-app/'+file,{file:new URL(file,root),type:file.endsWith('.css')?'text/css':'text/javascript'}])),
  '/mini-app/vendor/xterm.js':{file:entry,type:'text/javascript'},
  '/mini-app/vendor/xterm.css':{file:path.resolve(path.dirname(entry),'../css/xterm.css'),type:'text/css'},
  '/mini-app/vendor/addon-fit.js':{file:require.resolve('@xterm/addon-fit'),type:'text/javascript'},
 };
}
