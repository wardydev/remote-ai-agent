const terminal=new Set(['succeeded','failed','cancelled','expired','interrupted']);
const reasons={PROCESS_UNKNOWN:'Identitas proses Codex belum dapat diverifikasi. Pulihkan operasi pada Agent sebelum mencoba lagi.',LEDGER_LOST:'Catatan operasi pada Agent tidak ditemukan. Periksa direktori data Agent.',BUSY:'Codex masih dipakai sesi lain.',NOT_AUTHENTICATED:'Akun ChatGPT belum login pada Agent ini.',UNSUPPORTED:'Executable atau konfigurasi Codex belum kompatibel.',NETWORK:'Pemeriksaan belum berhasil karena koneksi atau batas waktu.',INTERRUPTED:'Pemeriksaan sebelumnya terputus. Setelah pemulihan, periksa akun kembali.'};
export function accountStatus(view){
 const active=(view.operations||[]).find(op=>!terminal.has(op.status));
 if(view.busy&&active?.status==='unknown')return{done:true,blocked:true,text:'Dad, pemeriksaan tertahan. '+(reasons[active.code]||'Hasil operasi belum dapat dipastikan.')+' ('+(active.code||'OUTCOME_UNKNOWN')+')'};
 if(view.busy)return{done:false,blocked:true,text:active?.status==='pending'?'Kids menunggu Agent menerima pemeriksaan akun…':'Kids sedang memeriksa akun…'};
 if(view.state?.status==='signed_in')return{done:true,blocked:false,text:'Terhubung, Dad. '+(view.state.accountMasked||'ChatGPT')+(view.state.readiness==='unavailable'?' · Kesiapan/kuota belum terverifikasi.':'')};
 const error=view.state?.error;
 return{done:true,blocked:false,text:'Dad, akun belum terverifikasi. '+(reasons[error]||'Periksa login Codex pada Agent yang dipilih.')+(error?' ('+error+')':'')};
}
