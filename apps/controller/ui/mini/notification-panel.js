/** Shared by dashboard and Mini App; mutations are never retried after a lost response. */
export async function openNotifications({api,project}={}){
 document.querySelector('dialog.notification-panel')?.close();
 const dialog=document.createElement('dialog');dialog.className='notification-panel';dialog.setAttribute('aria-label','Service notifikasi PHP');
 const title=document.createElement('h2');title.textContent='Service notifikasi PHP';
 const close=document.createElement('button');close.textContent='Tutup';close.onclick=()=>dialog.close();
 const message=document.createElement('p');message.setAttribute('role','status');
 const content=document.createElement('div'),output=document.createElement('pre');output.className='notification-output';output.textContent='Status/log belum diminta.';
 const refresh=document.createElement('button');refresh.textContent='Perbarui status permintaan';
 const forget=document.createElement('button');forget.textContent='Lepaskan pelacakan';forget.onclick=()=>{if(busy)return;if(confirm('Hanya hapus pelacakan di browser? Proses di Agent tidak dihentikan dan permintaan tidak dibatalkan. Periksa Status sebelum tindakan baru.')){clear();message.textContent='Pelacakan dilepas. Periksa Status sebelum menjalankan ulang.';render();}};
 dialog.append(title,close,message,refresh,forget,content,output);document.body.append(dialog);dialog.showModal();
 const storageKey='kids.notification.pending';let busy=false,timer,closed=false,rows=[];
 dialog.addEventListener('close',()=>{closed=true;clearTimeout(timer);dialog.remove();});
 function pending(){try{return JSON.parse(localStorage.getItem(storageKey)||'null');}catch{return null;}}
 function clear(){localStorage.removeItem(storageKey);}
 function showError(error){message.textContent='Belum berhasil: '+error.message+'. Periksa status sebelum mengulang.';}
 const key=s=>s.agentId+'/'+s.projectId+'/'+s.scriptId;
 async function load(){
  const result=await api('notifications');if(closed)return;rows=result.services.filter(s=>!project||(s.agentId===project.agentId&&s.projectId===project.projectId));render();
 }
 function render(){content.replaceChildren();const locked=busy||!!pending();forget.hidden=!pending();forget.disabled=busy;
  if(!rows.length){const text=document.createElement('p');text.textContent='Belum ada target notifikasi untuk proyek ini. Operator perlu menetapkan target PHP pada konfigurasi Controller.';content.append(text);}
  for(const service of rows){const card=document.createElement('section');card.className='notification-service';
   const heading=document.createElement('h3');heading.textContent=service.name;
   const location=document.createElement('p');location.textContent=key(service)+' · '+service.entrypoint;
   const status=document.createElement('p');const observation=service.observation;status.textContent=!service.online?'Agent offline · status terakhir belum terverifikasi':!service.registered?'Belum terdaftar':!service.ready?'Registry tidak sesuai; periksa konfigurasi':!observation||observation.stale?'Status proses belum terverifikasi':`${observation.processStatus||observation.code} · ${observation.observedAt}${observation.pid?' · PID '+observation.pid:''}`;
   const actions=document.createElement('div');actions.className='notification-actions';
   const labels=service.registered?[['start','Start'],['stop','Stop'],['restart','Restart'],['status','Status'],['logs','Log']]:[['register','Daftarkan notifikasi']];
   for(const[action,label]of labels){const button=document.createElement('button');button.textContent=label;button.disabled=locked||!service.online||(action==='register'?!service.registryWritable:!service.ready);button.onclick=()=>act(service,action);actions.append(button);}
   card.append(heading,location,status,actions);content.append(card);
  }
 }
 async function reconcile(){const saved=pending();if(!saved)return;
  const response=await api('notifications/'+(saved.action==='register'?'registrations/':'requests/')+encodeURIComponent(saved.requestId));if(closed)return;
  const result=saved.action==='register'?response.change:response.task;
  if(!result){message.textContent='Hasil belum tercatat. Permintaan tidak dikirim ulang. Tunggu lalu perbarui status.';return;}
  output.textContent=JSON.stringify(result,null,2);
  const complete=saved.action==='register'?['applied','rejected'].includes(result.status):['completed','failed','unknown','expired','cancelled','rejected'].includes(result.status);
  message.textContent=`${saved.action} · ${result.status}${complete?'':' · menunggu hasil Agent'}`;
  if(complete){clear();await load();}else{clearTimeout(timer);timer=setTimeout(()=>reconcile().catch(showError),3000);}
 }
 async function act(service,action){if(busy||pending())return;
  if(['register','start','stop','restart'].includes(action)&&!confirm(`${action.toUpperCase()} ${service.name}\nAgent: ${service.agentId}\nProject: ${service.projectId}\nFile: ${service.entrypoint}\n${action==='register'?'Pendaftaran tidak menjalankan script.':'Tindakan berdampak pada service ini.'}`))return;
  const body={agentId:service.agentId,projectId:service.projectId,scriptId:service.scriptId,requestId:crypto.randomUUID(),confirmed:true,...(action==='register'?{}:{action})};
  busy=true;
  try{localStorage.setItem(storageKey,JSON.stringify({...body,action}));render();message.textContent='Mengirim permintaan…';
   const result=await api('notifications/'+(action==='register'?'register':'actions'),body);if(closed)return;output.textContent=JSON.stringify(result,null,2);await reconcile();
  }catch(error){if(['AGENT_OFFLINE','CONFIRMATION_REQUIRED','INVALID_INPUT','NOTIFICATION_NOT_CONFIGURED','NOTIFICATION_REGISTRY_MISMATCH','NOTIFICATION_DEPENDENCY_CONFLICT','NOTIFICATION_ALREADY_REGISTERED','UNKNOWN_PROJECT','REGISTRY_CHANGED','REVISION_CHANGED','BUSY','REGISTRY_UPDATING','AGENT_REGISTRY_UNAVAILABLE'].includes(error.message))clear();showError(error);
  }finally{busy=false;if(!closed)render();}
 }
 refresh.onclick=async()=>{try{await load();await reconcile();}catch(error){showError(error);}};
 try{await load();await reconcile();}catch(error){showError(error);}
}
