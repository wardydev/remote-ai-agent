import {accountStatus} from './account-status.js';
/** Private forms: credential input is sent to the Agent, never to the Codex thread. */
export function installWorkspaceForms({api,getState,getSession,refresh,notice,error,demo,openProject}){
 const $=id=>document.getElementById(id),dialog=$('workspace-dialog'),form=$('workspace-form'),result=$('workspace-result');let generation=0;const storageKey='kids.workspace.operation';
 const stages={dispatching:'Mengirim persetujuan ke Agent…',preparing:'Menyiapkan workspace…',cloning:'Mengunduh repository…',checking_out:'Memilih branch…',registering:'Mendaftarkan project…',creating_site:'Membuat website CloudPanel…',issuing_certificate:'Menyiapkan HTTPS…'};
 const failures={CODEX_AUTH_BUSY_OR_UNVERIFIED:'Akun belum terverifikasi atau pemeriksaan masih aktif. Gunakan Periksa status lagi, Dad.',CODEX_BUSY:'Codex masih dipakai operasi lain. Periksa status sebelum mengulang.',OPERATION_TIMEOUT_NO_RETRY:'Penyiapan melewati batas waktu. Periksa folder dan proses Git pada Agent sebelum mengulang.',WORKSPACE_NOT_DIRECTORY:'Path yang dipilih bukan folder project.',INVALID_BRANCH:'Nama branch tidak valid. Periksa branch repository.',PROCESS_FAILED:'Perintah penyiapan gagal. Periksa akses repository/branch pada Agent.',GIT_AUTH_FAILED:'Akses GitHub ditolak. Periksa SSH key atau credential helper pada user Agent.',GIT_REPOSITORY_NOT_FOUND:'Repository tidak ditemukan atau akun Agent belum memiliki akses.',GIT_BRANCH_NOT_FOUND:'Branch tidak ditemukan. Periksa nama branch pada repository.',GIT_NETWORK_FAILED:'Agent gagal menghubungi GitHub. Periksa koneksi dan DNS.',EXECUTABLE_UNAVAILABLE:'Git atau executable yang dibutuhkan belum tersedia pada Agent.',DESTINATION_EXISTS:'Folder tujuan sudah ada. Periksa isinya sebelum membuat rencana baru.',PROJECT_EXISTS:'Project sudah terdaftar. Buka dari daftar project.',REVIEW_EXPIRED:'Rencana kedaluwarsa atau sudah digunakan. Tinjau rencana baru.',REGISTRY_CHANGED:'Daftar project berubah. Tinjau ulang rencana.',WORKSPACE_AGENT_UNAVAILABLE:'Agent belum online atau belum mendukung workspace.',WORKSPACE_OUTCOME_UNKNOWN:'Hasil belum terkonfirmasi. Jangan ulangi clone; periksa status operasi dan folder pada Agent.'};
 const explain=code=>(failures[code]||'Penyiapan belum berhasil. Periksa hasil pada Agent sebelum mengulang.')+' ('+code+')';
 function stored(){try{return JSON.parse(localStorage.getItem(storageKey)||'null');}catch{return null;}}
 function remember(value){try{localStorage.setItem(storageKey,JSON.stringify(value));}catch{/* Receipt still exists on Controller. */}}
 function statusLine(text){const p=document.createElement('p');p.setAttribute('role','status');p.setAttribute('aria-live','polite');p.textContent=text;result.replaceChildren(p);return p;}
 async function monitor(saved,view){
  form.hidden=true;dialog.scrollTop=0;const line=statusLine('Mengambil status penyiapan…');
  for(let i=0;i<300&&view===generation&&dialog.open;i++){
   try{const state=await api('workspace/operations/'+encodeURIComponent(saved.id));if(view!==generation)return;
    if(state.status==='completed'){const data=state.result?.data||{};line.textContent='Selesai, Dad. '+(data.projectId?'Source project siap. Aplikasi belum dijalankan.':'Website disiapkan. Aplikasi belum dijalankan.');const meta=document.createElement('p');meta.textContent='Agent: '+state.agentId+(data.path?' · Folder: '+data.path:'');result.append(meta);
     if(data.projectId){const open=document.createElement('button');open.type='button';open.className='primary';open.textContent='Buka project';open.onclick=async()=>{try{await refresh();dialog.close();await openProject?.(data.projectId,state.agentId);}catch(e){error(e);}};result.append(open);}if(data.siteCreated&&!data.httpsReady){const warning=document.createElement('p');warning.textContent='Site sudah dibuat, tetapi HTTPS belum terkonfirmasi. Jangan membuat site yang sama lagi.';result.append(warning);}
     await refresh();return;
    }
    if(['failed','unknown'].includes(state.status)){line.textContent=explain(state.result?.code||'WORKSPACE_OUTCOME_UNKNOWN');return;}
    line.textContent=stages[state.stage]||'Agent sedang mengerjakan penyiapan…';
   }catch(e){if(view!==generation)return;if(e.message==='WORKSPACE_OPERATION_NOT_FOUND'){line.textContent='Operasi belum ditemukan pada Controller. Periksa kondisi Agent sebelum mengulang, Dad. Clone tidak dikirim ulang.';return;}line.textContent='Koneksi status terjeda. Kids mencoba membaca status kembali; clone tidak diulang.';}
   await new Promise(resolve=>setTimeout(resolve,1000));
  }
  if(view===generation){line.textContent='Status belum terkonfirmasi. Buka lagi Tambah project untuk membaca status yang sama, Dad. Clone tidak diulang.';}
 }

 function field(name,label,type='text',options){const wrap=document.createElement('label');wrap.textContent=label;let input;if(options){input=document.createElement('select');for(const[value,text]of options){const o=document.createElement('option');o.value=value;o.textContent=text;input.append(o);}}else input=document.createElement(type==='textarea'?'textarea':'input');input.name=name;if(input.tagName==='INPUT')input.type=type;input.required=true;input.autocomplete='off';if(type==='textarea')input.rows=5;wrap.append(input);form.append(wrap);return input;}
 function show(title){if(demo()){notice('Preview UI saja, Dad.');return false;}generation++;form.hidden=false;form.replaceChildren();result.replaceChildren();$('workspace-form-title').textContent=title;dialog.showModal();return true;}
 function agentField(){const agents=(getState().agents??[]).filter(a=>a.capabilities?.includes('workspace.manage'));const select=field('agentId','Agent tujuan','text',agents.map(a=>[a.id,a.id+(a.online?' · online':' · offline')]));if(!agents.length){select.disabled=true;notice('Aktifkan workspace management pada Agent tujuan dahulu, Dad.');}return select;}
 function submit(label,fn){const button=document.createElement('button');button.className='primary';button.textContent=label;button.type='submit';form.append(button);const view=generation;form.onsubmit=async e=>{e.preventDefault();button.disabled=true;result.textContent='Kids sedang memeriksa…';try{await fn(new FormData(form),view);}catch(e){if(view===generation){result.textContent=explain(e.message);error(e);}}finally{if(view===generation)button.disabled=button.dataset.blocked==='true';}};}
 async function request(agentId,operation){const value=await api('workspace',{agentId,operation});if(!value.ok)throw new Error(value.code);return value.data;}
 function review(agentId,data,action,view){
  if(view!==generation||!dialog.open)return;result.replaceChildren();
  const summary=document.createElement('p');summary.textContent='Agent: '+agentId+' · '+(data.destination||data.documentRoot||'Tinjau rencana');
  const details=document.createElement('details'),heading=document.createElement('summary'),pre=document.createElement('pre');heading.textContent='Detail rencana';pre.textContent=JSON.stringify(data,null,2);details.append(heading,pre);
  const button=document.createElement('button');button.type='button';button.className='primary';button.textContent='Setujui dan jalankan';
  button.onclick=async()=>{if(view!==generation||!dialog.open||button.disabled)return;button.disabled=true;form.querySelector('button[type="submit"]').disabled=true;
   if(Date.now()>data.expiresAt){statusLine(explain('REVIEW_EXPIRED'));return;}
   const saved={id:crypto.randomUUID(),agentId,operation:{action,reviewId:data.reviewId}};remember(saved);form.hidden=true;dialog.scrollTop=0;statusLine('Mengirim persetujuan ke Agent…');
   try{await api('workspace/operations',saved);}catch(e){if(view!==generation)return;statusLine('Pengiriman belum terkonfirmasi. Kids membaca receipt tanpa mengirim ulang clone.');error(e);}
   if(view===generation)await monitor(saved,view);
  };
  result.append(summary,details,button);result.scrollIntoView({block:'nearest'});
 }
 $('check-agent-account').onclick=()=>{
  if(!show('Periksa akun Codex'))return;
  const select=field('agentId','Agent','text',(getState().agents??[]).map(a=>[a.id,a.id]));
  let running=false;
  async function monitorAccount(agentId,view,start=false){
   if(running)return;running=true;select.disabled=true;retry.disabled=true;let timer;const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('ACCOUNT_CHECK_TIMEOUT')),90000);});const call=(route,body)=>Promise.race([api(route,body),deadline]);try{
    if(start){const state=await call('account/'+encodeURIComponent(agentId));if(view!==generation)return;if(!state.busy)await call('account/'+encodeURIComponent(agentId)+'/check',{});}
    for(let i=0;i<90&&view===generation&&dialog.open;i++){
     const state=await call('account/'+encodeURIComponent(agentId));if(view!==generation)return;
     const status=accountStatus(state);result.textContent=status.text;
     form.querySelector('button[type=submit]').dataset.blocked=String(status.blocked);
     if(status.done)return;
     await Promise.race([new Promise(resolve=>setTimeout(resolve,1000)),deadline]);
    }
    if(view===generation)result.textContent='Dad, hasil pemeriksaan belum diterima dalam 90 detik. Gunakan Periksa status lagi; tidak ada operasi baru yang dikirim.';
   }catch(e){if(e.message!=='ACCOUNT_CHECK_TIMEOUT')throw e;if(view===generation){result.textContent='Dad, hasil pemeriksaan belum diterima dalam 90 detik. Gunakan Periksa status lagi; tidak ada operasi baru yang dikirim.';form.querySelector('button[type=submit]').dataset.blocked='true';}}finally{clearTimeout(timer);running=false;if(view===generation){select.disabled=false;retry.disabled=false;}}
  }
  submit('Periksa akun',async(data,view)=>{
   await monitorAccount(data.get('agentId'),view,true);
  });
  const retry=document.createElement('button');retry.type='button';retry.className='secondary';retry.textContent='Periksa status lagi';
  retry.onclick=async()=>{if(retry.disabled)return;retry.disabled=true;const view=generation;try{await monitorAccount(select.value,view);}catch(e){if(view===generation){result.textContent='Status belum dapat dibaca, Dad. Tidak ada pemeriksaan baru yang dikirim.';error(e);}}finally{if(view===generation){retry.disabled=false;form.querySelector('button[type=submit]').disabled=form.querySelector('button[type=submit]').dataset.blocked==='true';}}};form.append(retry);
  select.onchange=()=>{const submit=form.querySelector('button[type=submit]');submit.dataset.blocked='false';submit.disabled=false;result.replaceChildren();};
 };

 $('add-project').onclick=()=>{if(!show('Tambah project'))return;agentField();field('id','Project ID');field('name','Nama project');field('source','Sumber','text',[['github','GitHub repository'],['folder','Folder existing dalam workspace']]);const location=field('location','URL GitHub atau path folder');location.placeholder='git@github.com:organisasi/repository.git';const branch=field('branch','Branch (opsional)');branch.required=false;const destination=field('destination','Folder tujuan clone (opsional)');destination.required=false;submit('Tinjau rencana',async(data,view)=>{const project=Object.fromEntries(['id','name','source','location'].map(k=>[k,data.get(k)]));for(const key of ['branch','destination'])if(data.get(key))project[key]=data.get(key);review(data.get('agentId'),await request(data.get('agentId'),{action:'project.plan',project}),'project.apply',view);});const saved=stored();if(saved){const resume=document.createElement('button');resume.type='button';resume.className='secondary';resume.textContent='Periksa penyiapan terakhir';resume.onclick=()=>{form.querySelector('button[type="submit"]').disabled=true;void monitor(saved,generation);};form.append(resume);}};
 $('add-site').onclick=()=>{if(!show('Siapkan website CloudPanel'))return;agentField();field('domain','Domain (DNS sudah diarahkan)');field('siteUser','Site user CloudPanel baru');const runtime=field('runtime','Jenis site','text',[['node','Node.js'],['php','PHP'],['static','Static'],['proxy','Reverse proxy']]);const port=field('port','Port aplikasi (Node/proxy)','number');port.required=false;const version=field('version','Versi runtime');version.value='22';runtime.onchange=()=>version.value=runtime.value==='php'?'8.4':'22';submit('Tinjau website',async(data,view)=>{const site=Object.fromEntries(['domain','siteUser','runtime','version'].map(k=>[k,data.get(k)]));if(data.get('port'))site.port=Number(data.get('port'));review(data.get('agentId'),await request(data.get('agentId'),{action:'site.plan',site}),'site.apply',view);});};
 $('workspace-access').onclick=()=>{const session=getSession();if(!session||!show('Akses · '+session.projectId))return;const bound={...session},agentId=bound.agentId||getState().agentId;const kind=field('kind','Jenis konfigurasi','text',[['backend','Cookies backend'],['environment','Environment project']]);
 const name=field('id','Nama koneksi / ID');const origin=field('origin','Origin HTTPS backend');const entry=field('entryPath','Halaman awal');entry.value='/';const purpose=field('purpose','Kegunaan');const cookie=field('cookie','Cookie header (name=value; name=value)','textarea');const expiry=field('expiresAt','Berlaku sampai','datetime-local');expiry.value=new Date(Date.now()+86400000-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16);const content=field('content','Isi .env (tidak dikirim ke chat)','textarea');content.required=false;content.parentElement.hidden=true;
 kind.onchange=()=>{const backend=kind.value==='backend';for(const input of[name,origin,entry,purpose,cookie,expiry]){input.required=backend;input.parentElement.hidden=!backend;}content.required=!backend;content.parentElement.hidden=backend;};
 const list=document.createElement('button');list.type='button';list.className='secondary';list.textContent='Lihat koneksi tersimpan';list.onclick=async()=>{try{const data=await request(agentId,{action:'backend.list',projectId:bound.projectId});result.replaceChildren();for(const p of data){const row=document.createElement('p');row.textContent=p.name+' · '+p.origin+' · '+(p.expired?'kedaluwarsa':'tersimpan');const del=document.createElement('button');del.type='button';del.textContent='Hapus';del.className='secondary';del.onclick=async()=>{if(!confirm('Hapus akses '+p.name+'?'))return;try{await request(agentId,{action:'backend.delete',projectId:bound.projectId,connectionId:p.id});row.remove();}catch(e){error(e);}};row.append(del);result.append(row);}}catch(e){error(e);}};form.append(list);
 submit('Simpan akses privat',async(data,view)=>{let operation;if(data.get('kind')==='backend'){const id=data.get('id');operation={action:'backend.put',projectId:bound.projectId,profile:{id,name:id,origin:data.get('origin'),entryPath:data.get('entryPath'),purpose:data.get('purpose'),credentialId:'backend-'+id,expiresAt:new Date(data.get('expiresAt')).toISOString()},cookie:data.get('cookie')};}else operation={action:'environment.put',projectId:bound.projectId,content:data.get('content'),replace:confirm('Izinkan mengganti .env jika sudah ada?')};await request(agentId,operation);cookie.value='';content.value='';if(view===generation){result.textContent='Tersimpan, Dad. Credential tidak dimasukkan ke chat.';result.scrollIntoView({block:'nearest'});}});
 };
 dialog.addEventListener('close',()=>{generation++;form.reset();form.replaceChildren();result.replaceChildren();});
}
