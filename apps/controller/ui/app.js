'use strict';
const $ = id => document.getElementById(id);
const views = { overview: ['Overview', 'grid'], agents: ['Agents', 'server'], projects: ['Projects', 'folder'], scripts: ['Scripts', 'code'], tasks: ['Tasks', 'clock'], codex: ['Akun Codex', 'shield'] };
let authenticated = false, state = null, view = 'overview', projectFilter = '', search = '', refreshing = false, drawer = null, toastTimer, lastFocus;
const pendingChanges = new Set();
function el(tag, attrs = {}, ...children) { const node = document.createElement(tag); for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith('on'))
        node[key] = value;
    else if (key === 'class')
        node.className = value;
    else if (value !== false && value !== null && value !== undefined)
        node.setAttribute(key, value === true ? '' : String(value));
} for (const child of children.flat(Infinity)) {
    if (child !== null && child !== undefined && child !== false)
        node.append(child instanceof Node ? child : document.createTextNode(String(child)));
} return node; }
function icon(name) { const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); node.setAttribute('class', 'icon'); node.setAttribute('aria-hidden', 'true'); const use = document.createElementNS(node.namespaceURI, 'use'); use.setAttribute('href', '#i-' + name); node.append(use); return node; }
function button(text, action, kind = '', glyph) { return el('button', { type: 'button', class: 'button ' + kind, onclick: action }, glyph ? icon(glyph) : null, text); }
function tool(title, glyph, action, disabled = false) { return el('button', { type: 'button', class: 'icon-button', title, 'aria-label': title, onclick: action, disabled }, icon(glyph)); }
function badge(status, label) { return el('span', { class: 'pill ' + status }, el('span', { class: 'status-dot' }), label ?? status); }
function toast(message) { clearTimeout(toastTimer); $('toast').textContent = message; $('toast').hidden = false; toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6500); }
const errors = { LOGIN_REQUIRED: 'Silakan masuk kembali.', INVALID_PASSWORD: 'Password belum sesuai.', LOGIN_RATE_LIMIT: 'Terlalu banyak percobaan. Tunggu satu menit.', ORIGIN_DENIED: 'Alamat dashboard belum diizinkan. Gunakan alamat lokal atau origin yang dikonfigurasi.', AGENT_OFFLINE: 'Agent belum terhubung atau script control belum aktif.', BUSY: 'Masih ada task atau perubahan konfigurasi yang belum selesai. Periksa Tasks terlebih dahulu.', REGISTRY_UPDATING: 'Registry sedang diperbarui. Tunggu konfirmasi Agent.', REVISION_CHANGED: 'Registry berubah. Muat ulang daftar lalu coba kembali.', REGISTRY_CHANGED: 'Registry berubah. Muat ulang daftar terlebih dahulu.', AGENT_REGISTRY_UNAVAILABLE: 'Agent belum tersedia untuk pendaftaran script jarak jauh.', INVALID_INPUT: 'Periksa kembali nama, ID, runtime, file, alias, dan dependency.', INVALID_SCRIPT: 'File atau runtime tidak valid. Pastikan file sudah ada di folder project pada RDP dan runtime diizinkan.', DEPENDENCY_CONFLICT: 'Dependency tidak valid, membentuk siklus, atau masih digunakan script aktif.', PROCESS_NOT_STOPPED: 'Hentikan script dan verifikasi status stopped sebelum mengubah registrasinya.', WRITE_FAILED: 'Agent tidak dapat menyimpan registry. Periksa izin file pada RDP.', DISABLED: 'Pendaftaran jarak jauh belum diaktifkan pada Agent.', ANALYSIS_DISABLED: 'Investigasi belum diaktifkan untuk project ini.', UNKNOWN_SCRIPT: 'Script tidak dikenal atau dinonaktifkan.', APPROVAL_EXPIRED: 'Persetujuan kedaluwarsa atau sudah dipakai.', CODEX_AUTH_UNAVAILABLE: 'Modul akun Codex belum aktif, Agent offline, atau kemampuan codex.auth belum tersedia.', CODEX_BUSY: 'Codex sedang digunakan atau belum terverifikasi. Periksa modul Akun Codex dan investigasi aktif.', CONFIRMATION_REQUIRED: 'Tinjau dan konfirmasi pergantian akun terlebih dahulu.', SERVICE_UNAVAILABLE: 'Layanan sementara tidak tersedia. Periksa koneksi Controller dan database.', REQUEST_CONFLICT: 'Permintaan ini berbeda dari percobaan sebelumnya. Buka ulang form untuk membuat permintaan baru.' };
async function api(path, options = {}) { const response = await fetch('/dashboard/api/' + path, { credentials: 'same-origin', cache: 'no-store', ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } }); const data = await response.json(); if (!response.ok) {
    if (response.status === 401 && path !== 'login') {
        showLogin();
    }
    throw new Error(errors[data.error ?? data.code] ?? data.code ?? 'Permintaan belum berhasil. Periksa Tasks sebelum mencoba ulang.');
} return data; }
const post = (path, body = {}) => api(path, { method: 'POST', body: JSON.stringify(body) });
function showLogin() { if(state)delete state.codexAccounts; if(state?.codexAuth)delete state.codexAuth.challenge; authenticated = false; $('workspace').hidden = true; $('login-screen').hidden = false; closePanel(); }
function showWorkspace() { authenticated = true; $('login-screen').hidden = true; $('workspace').hidden = false; }
function allScripts() { return (state?.registry?.projects ?? []).flatMap(project => project.scripts.map(script => ({ ...script, projectId: project.id, projectName: project.name }))); }
function observation(script) { const item = state?.telemetry?.find(value => value.key === script.projectId + '/' + script.id); if (script.enabled === false)
    return { status: 'disabled', label: 'Nonaktif', item }; if (!item)
    return { status: 'unknown', label: 'Belum terverifikasi', item }; if (item.stale)
    return { status: 'stale', label: 'Data lama', item }; const status = item.result.processStatus ?? 'unknown'; return { status, label: status === 'running' ? 'Running' : status === 'stopped' ? 'Stopped' : 'Unknown', item }; }
function date(value) { return value ? new Date(value).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'; }
function age(value) { const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 1000)); return seconds < 60 ? seconds + ' dtk lalu' : Math.floor(seconds / 60) + ' mnt lalu'; }
function empty(title, description, glyph = 'folder') { return el('div', { class: 'empty' }, icon(glyph), el('strong', {}, title), el('div', {}, description)); }
function heading(title, description, action) { return el('div', { class: 'page-heading' }, el('div', {}, el('p', { class: 'eyebrow' }, 'REMOTE WORKSPACE'), el('h1', {}, title), el('p', {}, description)), action); }
function sectionHead(title, extra, action) { return el('div', { class: 'section-head' }, el('h2', {}, title, extra ? el('small', {}, extra) : null), action); }
function navigate(name) { if(name!=='codex'&&state)delete state.codexAccounts; if(name!=='codex'&&state?.codexAuth)delete state.codexAuth.challenge; if (!views[name])
    return; view = name; location.hash = name; render(); }
function nav() { const node = $('navigation'); node.replaceChildren(...Object.entries(views).map(([key, [label, glyph]]) => el('a', { class: 'nav-item ' + (view === key ? 'active' : ''), href: '#' + key, 'aria-current': view === key ? 'page' : null }, icon(glyph), el('span', {}, label), key === 'scripts' && allScripts().length ? el('span', { class: 'count' }, allScripts().length) : null))); $('breadcrumb-page').textContent = views[view][0]; const agent = state?.agents?.find(value => value.id === state.agentId); $('connection-dot').className = 'status-dot ' + (agent?.online ? 'online' : ''); $('connection-label').textContent = agent?.online ? 'Agent connected' : 'Agent offline'; $('connection-caption').textContent = state?.agentId ?? 'Menunggu koneksi'; }
function newButton() { const node = button('Tambah script', () => openScriptForm(), 'primary', 'plus'); node.disabled = !state?.registryWritable || !!state?.changes?.some(change => change.status === 'pending'); return node; }
function stats() { const scripts = allScripts(); const online = (state?.agents ?? []).filter(agent => agent.online).length; const running = scripts.filter(script => observation(script).status === 'running').length; const active = (state?.tasks ?? []).filter(task => ['queued', 'dispatched', 'accepted', 'running', 'awaiting_approval', 'unknown'].includes(task.status)).length; const values = [['Agent terhubung', online, online ? 'Koneksi remote tersedia' : 'Menunggu Agent RDP', 'server'], ['Project terdaftar', state?.registry?.projects.length ?? 0, 'Workspace yang Anda kelola', 'folder'], ['Script berjalan', running, 'Dari ' + scripts.filter(script => script.enabled !== false).length + ' script aktif', 'code'], ['Task perlu perhatian', active, 'Antrean, approval, atau unknown', 'clock']]; return el('div', { class: 'stats' }, ...values.map(([label, value, note, glyph]) => el('div', { class: 'stat' }, el('div', { class: 'stat-top' }, label, el('span', { class: 'stat-icon' }, icon(glyph))), el('div', { class: 'stat-value' }, String(value).padStart(2, '0')), el('div', { class: 'stat-note ' + (label === 'Agent terhubung' && online ? 'green' : '') }, note)))); }
function projectCards() { const projects = state?.registry?.projects ?? []; return projects.length ? el('div', { class: 'projects' }, ...projects.map(project => { const scripts = allScripts().filter(script => script.projectId === project.id); const running = scripts.filter(script => observation(script).status === 'running').length; return el('article', { class: 'project-card' }, el('div', { class: 'project-top' }, el('div', { class: 'feature-icon' }, icon('folder')), badge('stopped', project.id)), el('h3', {}, project.name), el('p', {}, state.agentId + ' / ' + scripts.length + ' scripts'), el('div', { class: 'project-bottom' }, el('span', { class: 'project-meta' }, running + ' running · ' + (scripts.length - running) + ' lainnya'), el('button', { class: 'text-button', onclick: () => { projectFilter = project.id; navigate('scripts'); } }, 'Buka', icon('arrow')))); })) : el('div', { class: 'box' }, empty('Belum ada project', 'Project muncul setelah Agent mengirim registry lokal.')); }
function scriptTable(scripts, compact = false) { if (!scripts.length)
    return el('div', { class: 'box' }, empty('Belum ada script di sini', 'Daftarkan file yang sudah tersedia di project RDP.', 'code')); const body = el('tbody'); for (const script of scripts) {
    const status = observation(script);
    const runtime = script.runtime ?? (script.role === 'bot-login' ? 'php' : script.role === 'api' ? 'node' : 'worker');
    body.append(el('tr', {}, el('td', {}, el('button', { class: 'script-title', onclick: () => openScript(script) }, el('span', { class: 'script-icon' }, icon('code')), el('span', {}, el('strong', {}, script.name ?? script.id), el('small', {}, script.projectId + ' / ' + script.id)))), el('td', {}, el('span', { class: 'runtime ' + runtime }, runtime === 'php' ? 'PHP' : runtime === 'node' ? 'Node.js' : 'Worker')), el('td', {}, badge(status.status, status.label)), compact ? null : el('td', { class: 'mono' }, status.item?.result.pid ?? '—'), el('td', {}, el('div', { class: 'actions' }, tool('Jalankan', 'play', () => startAction(script, 'start'), script.enabled === false), tool('Lihat detail', 'more', () => openScript(script))))));
} return el('div', { class: 'box table-wrap' }, el('table', {}, el('thead', {}, el('tr', {}, ...['Script', 'Runtime', 'Status', ...(compact ? [] : ['PID']), 'Aksi'].map(label => el('th', {}, label)))), body)); }
function activity() { const list = state?.tasks ?? []; return el('div', { class: 'box activity' }, ...(list.length ? list.slice(0, 5).map(task => el('div', { class: 'activity-item' }, el('div', { class: 'activity-marker' }, icon(task.status === 'completed' ? 'check' : 'clock')), el('button', { onclick: () => openTask(task) }, el('strong', {}, task.payload.action + ' ' + task.payload.scriptId), el('small', {}, task.payload.projectId + ' · ' + date(task.expiresAt - 120000)), badge(task.status)))) : [empty('Belum ada aktivitas', 'Task Anda akan muncul di sini.', 'clock')])); }
function render() { if (!authenticated)
    return; nav(); const main = $('main'); main.replaceChildren(); if (!state) {
    main.append(heading('Menghubungkan workspace…', 'Mengambil data dari Controller.'));
    return;
} const add = newButton(); const titles = { overview: ['Semua proses, satu kendali.', 'Project, script, dan RDP Anda. Terhubung dalam satu workspace.'], agents: ['Remote yang terhubung.', 'Lihat koneksi dan kondisi mesin tempat project Anda berjalan.'], projects: ['Ruang untuk setiap project.', 'Seluruh project yang terdaftar pada remote Agent Anda.'], scripts: ['Script Anda, terorganisir.', 'Jalankan, pantau, dan daftarkan script tanpa meninggalkan workspace.'], tasks: ['Setiap tindakan, tercatat.', 'Sepuluh task terbaru dan perubahan registrasi Anda.'], codex: ['Akun baru. Workspace yang sama.', 'Kelola akun Codex Windows dan VPS, selesaikan otorisasi dari satu dashboard.'] }; main.append(heading(...titles[view], ['overview', 'projects', 'scripts'].includes(view) ? add : button('Perbarui', () => refresh(), '', 'refresh'))); if (state.error)
    main.append(el('div', { class: 'banner error' }, icon('clock'), state.error)); if (view === 'overview') {
    main.append(stats());
    const left = el('section', {}, sectionHead('Project Anda', state.registry?.projects.length ?? 0, el('button', { class: 'text-button', onclick: () => navigate('projects') }, 'Lihat semua', icon('arrow'))), projectCards(), sectionHead('Script di workspace', null, el('button', { class: 'text-button', onclick: () => navigate('scripts') }, 'Kelola script', icon('arrow'))), scriptTable(allScripts().slice(0, 5), true));
    const right = el('aside', { class: 'overview-aside' }, el('div', {}, sectionHead('Aktivitas terbaru'), activity()), el('div', { class: 'aside-note' }, icon('spark'), el('strong', {}, 'Tetap dekat lewat Telegram.'), 'Script yang aktif di sini juga tersedia lewat command dan prompting Telegram.'));
    main.append(el('div', { class: 'overview-grid' }, left, right));
}
else if (view === 'projects') {
    main.append(projectCards());
    if (state.registry)
        main.append(el('p', { class: 'hint' }, 'Registry aktif · ' + state.registry.configRevision.slice(0, 12)));
}
else if (view === 'scripts') {
    main.append(button('Notifikasi PHP', async () => { try { const {openNotifications} = await import('/dashboard/notification-panel.js'); await openNotifications({api: (route,body) => api(route,body===undefined?{}:{method:'POST',body:JSON.stringify(body)})}); } catch(error) { toast(error.message); } }));
    const searchInput = el('input', { type: 'search', value: search, placeholder: 'Cari nama, ID, atau alias script…', 'aria-label': 'Cari script', oninput: event => { search = event.target.value; renderScriptsResult(); } });
    const select = el('select', { 'aria-label': 'Filter project', onchange: event => { projectFilter = event.target.value; renderScriptsResult(); } }, el('option', { value: '' }, 'Semua project'), ...(state.registry?.projects ?? []).map(project => el('option', { value: project.id, selected: project.id === projectFilter }, project.name)));
    main.append(el('div', { class: 'toolbar' }, el('div', { class: 'search' }, icon('search'), searchInput), select));
    if (!state.registryWritable)
        main.append(el('div', { class: 'banner' }, icon('shield'), 'Agent belum tersedia untuk pendaftaran jarak jauh. Daftar script yang sudah ada tetap dapat dilihat.'));
    main.append(el('div', { id: 'scripts-result' }));
    renderScriptsResult();
    main.append(changes());
}
else if (view === 'agents') {
    const agents = state.agents ?? [];
    main.append(el('div', { class: 'agent-grid' }, ...(agents.length ? agents.map(agent => el('article', { class: 'agent-card' }, el('div', { class: 'agent-title' }, el('div', { class: 'feature-icon' }, icon('server')), badge(agent.online ? 'running' : 'stale', agent.online ? 'Online' : 'Offline')), el('h3', {}, agent.id), el('p', { class: 'muted' }, agent.metrics.hostname), definition([['Platform', agent.metrics.platform + ' ' + agent.metrics.release], ['Terakhir terlihat', date(agent.lastSeenAt)], ['Memori bebas', (agent.metrics.freeMemoryBytes / 1024 ** 3).toFixed(1) + ' GiB'], ['Uptime', Math.floor(agent.metrics.uptimeSeconds / 3600) + ' jam']]), el('meter', { min: 0, max: agent.metrics.totalMemoryBytes, value: agent.metrics.totalMemoryBytes - agent.metrics.freeMemoryBytes, 'aria-label': 'Memori terpakai' }), el('p', { class: 'hint' }, 'Observasi koneksi, bukan bukti semua script berjalan.'), button('Baca usage Codex', () => showUsage(), '', 'spark'))) : [empty('Menunggu Agent', 'Jalankan Agent di Windows untuk melihat mesin Anda.', 'server')])));
}
else if (view === 'codex') { main.append(button('Perbaikan & Uji Service',openWorkflowPanel,'primary','code'),codexAccount()); }
else if (view === 'tasks') {
    main.append(taskTable(), changes());
} }
function renderScriptsResult() { const node = $('scripts-result'); if (!node)
    return; const term = search.toLocaleLowerCase(); node.replaceChildren(scriptTable(allScripts().filter(script => (!projectFilter || projectFilter === script.projectId) && [script.id, script.name, ...(script.aliases ?? [])].some(value => value?.toLocaleLowerCase().includes(term))))); }
function definition(pairs) { return el('dl', { class: 'definition' }, ...pairs.map(([key, value]) => el('div', {}, el('dt', {}, key), el('dd', {}, value ?? '—')))); }
function taskTable() {
    if (!state.tasks.length)
        return el('div', { class: 'box' }, empty('Belum ada task', 'Task dari dashboard dan Telegram akan muncul di sini.', 'clock'));
    const head = el('thead', {}, el('tr', {}, ...['Task', 'Target', 'Status', 'Aksi'].map(title => el('th', {}, title))));
    const body = el('tbody', {}, ...state.tasks.map(task => el('tr', {}, el('td', {}, el('strong', {}, task.payload.action), el('div', { class: 'mono' }, task.id.slice(0, 8))), el('td', {}, task.payload.projectId + '/' + task.payload.scriptId), el('td', {}, badge(task.status)), el('td', {}, button('Lihat task', () => openTask(task))))));
    return el('div', { class: 'box table-wrap' }, el('table', {}, head, body));
}
function changes() { const rows = state?.changes ?? []; if (!rows.length)
    return el('div'); return el('section', { class: 'changes' }, sectionHead('Perubahan registrasi'), ...rows.slice(0, 8).map(change => el('div', { class: 'change-card' }, el('div', {}, el('strong', {}, change.request.definition.name), el('p', {}, change.request.projectId + '/' + change.request.definition.id + ' · ' + date(change.createdAt)), change.result?.status === 'rejected' ? el('p', {}, errors[change.result.code] ?? change.result.code) : null), badge(change.status, change.status === 'pending' ? 'Menunggu Agent' : change.status === 'applied' ? 'Diterapkan' : 'Ditolak')))); }
function openPanel(kind, title, subtitle) { lastFocus = document.activeElement; $('overlay').hidden = false; document.body.classList.add('panel-open'); const panel = $('panel'); panel.replaceChildren(el('header', { class: 'panel-header' }, el('div', {}, el('p', { class: 'eyebrow' }, kind), el('h2', {}, title), el('p', { class: 'hint' }, subtitle)), tool('Tutup panel', 'close', closePanel))); panel.focus(); }
function closePanel() { if ($('overlay').hidden)
    return; $('overlay').hidden = true; drawer = null; document.body.classList.remove('panel-open'); if (lastFocus?.isConnected)
    lastFocus.focus(); }
function openScript(script, tab = 'status') { drawer = { kind: 'script', projectId: script.projectId, scriptId: script.id, tab }; openPanel('SCRIPT WORKSPACE', script.name ?? script.id, script.projectId + ' / ' + script.id); const tabs = el('div', { class: 'tabs' }, ...[['status', 'Status'], ['logs', 'Log'], ['analyze', 'Investigasi'], ['config', 'Registrasi']].map(([id, label]) => el('button', { class: 'tab ' + (id === tab ? 'active' : ''), onclick: () => openScript(script, id) }, label))); $('panel').append(tabs, el('div', { id: 'script-body', class: 'panel-body' })); renderScriptBody(script); }
function renderScriptBody(script) { const node = $('script-body'); if (!node || drawer?.kind !== 'script')
    return; const status = observation(script); node.replaceChildren(); if (drawer.tab === 'status') {
    node.append(el('div', { class: 'status-block' }, el('h3', {}, 'Kondisi proses'), badge(status.status, status.label), definition([['PID', status.item?.result.pid ?? '—'], ['Observasi terakhir', status.item ? date(status.item.observedAt) : 'Menunggu Agent'], ['Dependency', (script.dependsOn ?? []).join(', ') || 'Tanpa dependency'], ['Agent', state.agentId]]), el('p', {}, status.item?.result.text ?? 'Belum ada observasi proses. Gunakan periksa status untuk mengambil hasil terperinci.')), el('div', { class: 'detail-actions' }, button('Jalankan', () => startAction(script, 'start'), 'primary', 'play'), button('Stop', () => startAction(script, 'stop'), 'danger', 'stop'), button('Restart', () => startAction(script, 'restart'), '', 'refresh')), button('Periksa status terperinci', () => startAction(script, 'status'), 'full', 'clock'));
}
else if (drawer.tab === 'logs') {
    node.append(el('p', { class: 'muted' }, 'Output terbaru dari script, disanitasi sebelum dikirim.'), button('Ambil 50 baris log', () => startAction(script, 'logs'), 'primary', 'code'));
}
else if (drawer.tab === 'analyze') {
    const question = el('textarea', { placeholder: 'Misalnya: periksa kode dan log script ini, apakah ada indikasi kendala?', 'aria-label': 'Pertanyaan investigasi', maxlength: 2000 });
    node.append(el('p', { class: 'muted' }, 'Diskusikan kendala dari log dan source allowlist project. File script baru tidak otomatis masuk allowlist. Investigasi tidak mengubah kode.'), question, button('Mulai investigasi', () => { if (!question.value.trim())
        return toast('Tuliskan pertanyaan Anda dahulu.'); startAction(script, 'analyze', question.value.trim()); }, 'primary', 'spark'));
}
else {
    node.append(definition([['Script ID', script.id], ['Runtime', script.runtime ?? (script.role === 'bot-login' ? 'PHP' : script.role === 'api' ? 'Node.js' : 'Registry lokal')], ['File', script.entrypoint ?? 'Dikelola melalui registry lokal'], ['Alias', (script.aliases ?? []).join(', ') || '—'], ['Dependency', (script.dependsOn ?? []).join(', ') || '—'], ['Batas log sepi', (script.quietAfterSeconds ?? 900) + ' detik']]), el('p', { class: 'hint' }, 'Start tidak dipicu saat menyimpan konfigurasi. File source tetap berada di RDP.'));
    if (script.managedByDashboard) {
        const edit = button('Ubah registrasi', () => openScriptForm(script), 'primary', 'code');
        edit.disabled = status.status !== 'stopped' && status.status !== 'disabled';
        node.append(edit, el('p', { class: 'hint' }, 'Perubahan registrasi memerlukan proses script berstatus stopped.'));
    }
    else
        node.append(el('p', { class: 'hint' }, 'Registrasi awal project ini dikelola secara lokal pada RDP.'));
} }
async function startAction(script, action, prompt) { if (script.enabled === false)
    return toast('Script ini dinonaktifkan. Aktifkan registrasinya terlebih dahulu.'); try {
    const task = await post('tasks', { projectId: script.projectId, scriptId: script.id, action, lines: 50, prompt, requestId: crypto.randomUUID() });
    openTask(task);
    await refresh();
}
catch (error) {
    toast(error.message);
} }
function openTask(task) { drawer = { kind: 'task', taskId: task.id, task }; openPanel('TASK ACTIVITY', task.payload.action + ' ' + task.payload.scriptId, task.payload.projectId + ' / ' + state.agentId); renderTaskBody(task); }
function renderTaskBody(task) { let body = $('task-body'); if (!body) {
    body = el('div', { id: 'task-body', class: 'panel-body' });
    $('panel').append(body);
} body.replaceChildren(el('div', { class: 'task-box' }, badge(task.status), el('span', { class: 'mono' }, task.id), el('div', {}, 'Berlaku sampai ' + date(task.expiresAt)))); if (task.status === 'awaiting_approval') {
    body.append(el('div', { class: 'approval-plan' }, el('strong', {}, 'Tinjau sebelum menyetujui'), task.payload.scriptProposal?el('pre',{class:'terminal'},task.payload.scriptProposal.summary+'\nCommand prefix: '+JSON.stringify([task.payload.scriptProposal.executable,task.payload.scriptProposal.entrypoint])+'\nMode: '+task.payload.scriptProposal.mode+'\nID (urutan): '+(task.payload.scriptProposal.ids.join(', ')||'(tanpa argumen)')+'\n90 detik/command, berurutan, berhenti saat gagal. Memakai project aktif, .env/dependency, jaringan dan hak akun Windows Agent. Dapat mengubah DB/login/browser.'):task.payload.approvedPlan?el('pre',{class:'terminal'},task.payload.approvedPlan.summary+(task.payload.testDescription?'\n'+task.payload.testDescription:'')+'\nFile: '+task.payload.approvedPlan.files.join(', ')+'\nBase Git: '+task.payload.approvedPlan.baseCommit+'\nHash: '+task.payload.approvedPlan.hash):task.payload.testDescription?el('pre',{class:'terminal'},task.payload.testDescription):el('div', {}, 'Target: ' + task.payload.scriptId), task.payload.action === 'restart' ? el('div', {}, 'Start kembali: ' + task.payload.scriptId + ' saja.') : null, el('div', { class: 'hint' }, 'Persetujuan sekali pakai, terikat target dan revisi registry.')), el('div', { class: 'panel-footer' }, button('Tolak', () => approve(task, false), '', 'close'), button('Setujui ' + task.payload.action, () => approve(task, true), 'danger', 'check')));
} if (task.result) {
    body.append(el('p', { class: 'muted' }, 'Hasil: ' + task.result.code + (task.result.pid ? ' · PID ' + task.result.pid : '')), el('pre', { class: 'terminal' }, task.result.text ?? (task.result.processStatus ? 'Proses: ' + task.result.processStatus : 'Tidak ada output tambahan.')));
}
else if (task.status !== 'awaiting_approval') {
    body.append(el('p', { class: 'muted' }, ['queued', 'dispatched', 'accepted', 'running'].includes(task.status) ? 'Task sedang diproses. Panel ini diperbarui otomatis.' : 'Tidak ada laporan tambahan.'));
} if(!task.cancelRequested&&task.status==='completed'&&task.result?.code==='CODE_READY'){body.append(button('Tinjau Buang Worktree',async()=>{try{openTask(await post('workflows/'+task.id,{action:'discard',requestId:crypto.randomUUID()}));}catch(error){toast(error.message);}},'danger','close'));}
if(!task.cancelRequested&&task.status==='completed'&&['PLAN_READY','CODE_READY'].includes(task.result?.code)){body.append(button(task.result.code==='PLAN_READY'?'Tinjau Approval Coding':'Siapkan Pengujian Worktree',async()=>{try{const next=await post('workflows/'+task.id,{action:task.result.code==='PLAN_READY'?'code':'verify',requestId:crypto.randomUUID()});openTask(next);await refresh();}catch(error){toast(error.message);}},'primary','check'));}
if(!task.cancelRequested&&task.status==='completed'&&task.result?.code==='SCRIPT_PLAN_READY'){body.append(button('Tinjau Eksekusi Script',async()=>{try{openTask(await post('workflows/'+task.id,{action:'script-run'}));}catch(error){toast(error.message);}},'primary','play'));}
if(!task.cancelRequested&&task.status==='completed'&&['CODE_READY','CHANGE_APPLIED'].includes(task.result?.code)){const action=task.result.code==='CODE_READY'?'apply':'rollback';body.append(button(action==='apply'?'Tinjau Penerapan Minor':'Tinjau Pemulihan Kode',async()=>{try{openTask(await post('workflows/'+task.id,{action}));}catch(error){toast(error.message);}},'danger','check'));}
if (['analyze','plan','code','script-plan','script-run'].includes(task.payload.action) && !['completed', 'failed', 'cancelled', 'expired'].includes(task.status)) {
    body.append(button('Minta pembatalan', async () => { try {
        await post('cancel/' + task.id);
        toast('Pembatalan diminta. Tunggu konfirmasi Agent.');
    }
    catch (error) {
        toast(error.message);
    } }, 'danger', 'stop'));
} }
async function approve(task, accept) { try {
    const updated = await post('approvals/' + task.approvalId, { accept });
    drawer.task = updated;
    renderTaskBody(updated);
    await refresh();
}
catch (error) {
    toast(error.message);
} }
function openScriptForm(existing) { if (!state?.registryWritable)
    return toast(errors.AGENT_REGISTRY_UNAVAILABLE); drawer = { kind: 'form' }; const projects = state.registry.projects; const initial = existing?.projectId || projectFilter || projects[0]?.id; openPanel(existing ? 'EDIT REGISTRATION' : 'NEW SCRIPT', existing ? 'Ubah script' : 'Tambahkan script', 'Daftarkan file yang sudah tersedia di project RDP.'); const form = el('form', { class: 'panel-body' }); const project = el('select', { required: true, disabled: !!existing }, ...projects.map(item => el('option', { value: item.id, selected: item.id === initial }, item.name))); const runtime = el('select', { required: true }); const name = el('input', { required: true, minlength: 2, maxlength: 80, value: existing?.name ?? '', placeholder: 'Check service tertentu' }); const id = el('input', { required: true, pattern: '[A-Za-z0-9][A-Za-z0-9_-]{0,63}', maxlength: 64, value: existing?.id ?? '', placeholder: 'check-service', disabled: !!existing }); const entry = el('input', { required: true, maxlength: 180, value: existing?.entrypoint ?? '', placeholder: 'check-service.php' }); const aliases = el('input', { maxlength: 170, value: (existing?.aliases ?? []).join(', '), placeholder: 'check service, pengecekan premium' }); const quiet = el('input', { type: 'number', min: 120, max: 86400, required: true, value: existing?.quietAfterSeconds ?? 900 }); const enabled = el('input', { type: 'checkbox', checked: existing?.enabled !== false }); const dependencies = el('div', { class: 'dependencies' }); const runtimeHint = el('p', { class: 'hint' }); function options() { const selected = projects.find(item => item.id === project.value); runtime.replaceChildren(...(selected.runtimes ?? []).map(value => el('option', { value, selected: value === (existing?.runtime ?? 'php') }, value === 'php' ? 'PHP' : 'Node.js'))); runtimeHint.textContent = runtime.options.length ? 'Runtime telah diizinkan pada Agent RDP.' : 'Belum ada runtime yang tersedia untuk pendaftaran script ini.'; dependencies.replaceChildren(...selected.scripts.filter(item => item.id !== existing?.id && item.enabled !== false).map(item => el('label', { class: 'checkbox-row' }, el('input', { type: 'checkbox', name: 'dependency', value: item.id, checked: existing?.dependsOn?.includes(item.id) }), item.name ?? item.id))); if (!dependencies.childNodes.length)
    dependencies.append(el('p', { class: 'hint' }, 'Tidak ada dependency tersedia.')); } project.onchange = options; options(); const field = (label, node, hint, wide = false) => el('div', { class: wide ? 'field-wide' : '' }, el('label', {}, label, node), hint ? el('p', { class: 'hint' }, hint) : null); form.append(el('div', { class: 'form-grid' }, field('Project', project, null, true), field('Nama tampilan', name), field('Script ID', id, 'Huruf, angka, tanda - atau _.'), field('Runtime', runtime), field('Log sepi setelah (detik)', quiet), el('div', { class: 'field-wide' }, runtimeHint), field('File relatif dalam project', entry, 'Contoh: scripts/check-service.php. Bukan perintah shell.', true), field('Alias Telegram', aliases, 'Pisahkan dengan koma. Maksimal 4 alias.', true), field('Dependency', dependencies, 'Script ini hanya dapat mulai setelah dependency siap.', true), el('div', { class: 'field-wide' }, el('label', { class: 'checkbox-row' }, enabled, 'Aktifkan script setelah registrasi diterapkan')))); const submit = el('button', { type: 'submit', class: 'button primary' }, icon('plus'), 'Simpan & sinkronkan'); form.append(el('div', { class: 'panel-footer' }, button('Batal', closePanel), submit)); const baseRevision = state.registry.configRevision; let requestId = crypto.randomUUID(), lastBody = ''; form.onsubmit = async (event) => { event.preventDefault(); if (!form.reportValidity())
    return; const definition = { id: id.value.trim(), name: name.value.trim(), runtime: runtime.value, entrypoint: entry.value.trim(), aliases: aliases.value.split(',').map(value => value.trim()).filter(Boolean), dependsOn: [...dependencies.querySelectorAll('input:checked')].map(input => input.value), quietAfterSeconds: Number(quiet.value), enabled: enabled.checked }; const data = { projectId: project.value, baseRevision, definition }; const body = JSON.stringify(data); if (lastBody && lastBody !== body)
    requestId = crypto.randomUUID(); lastBody = body; submit.disabled = true; try {
    const change = await post('registry', { ...data, id: requestId });
    if (change.status === 'pending')
        pendingChanges.add(requestId);
    closePanel();
    toast(change.status === 'applied' ? 'Registrasi sudah diterapkan.' : change.status === 'rejected' ? (errors[change.result?.code] ?? 'Pendaftaran ditolak Agent.') : 'Permintaan tersimpan. Menunggu validasi Agent RDP.');
    await refresh();
}
catch (error) {
    toast(error.message);
    submit.disabled = false;
} }; $('panel').append(form); }
async function showUsage() { try {
    toast('Membaca usage Codex…');
    const result = await api('usage');
    drawer = { kind: 'usage' };
    openPanel('CODEX ACCOUNT', 'Usage Codex', 'Batas penggunaan akun ChatGPT pada RDP.');
    const body = el('div', { class: 'panel-body' });
    if (result.usage) {
        body.append(el('p', { class: 'muted' }, 'Plan: ' + result.usage.plan));
        for (const bucket of result.usage.buckets) {
            body.append(el('h3', {}, bucket.id));
            for (const [label, window] of [['Utama', bucket.primary], ['Sekunder', bucket.secondary]])
                if (window)
                    body.append(el('p', { class: 'muted' }, label + ' · ' + window.usedPercent + '% terpakai'), el('meter', { min: 0, max: 100, value: window.usedPercent, 'aria-label': label }));
        }
        body.append(el('p', { class: 'hint' }, 'Dibaca ' + date(result.usage.fetchedAt) + (result.stale ? ' · data lama' : '')));
    }
    else
        body.append(el('p', { class: 'muted' }, 'Usage belum tersedia: ' + (result.error ?? 'UNAVAILABLE')));
    $('panel').append(body);
}
catch (error) {
    toast(error.message);
} }
async function refresh() {
    if (!authenticated || refreshing)
        return;
    refreshing = true;
    try {
        const data = await api('state');
        if (!authenticated)
            return;
        const previousAccounts=state?.codexAccounts;state={...data,...(previousAccounts?{codexAccounts:previousAccounts}:{})};
        if(view==='codex'&&data.codexAuth?.enabled){const authView=await api('codex/auth'+(selectedAuthAgent?'?agentId='+encodeURIComponent(selectedAuthAgent):''));if(!authenticated)return;if(view==='codex'&&(!selectedAuthAgent||authView.agentId===selectedAuthAgent))state.codexAuth=authView;const accounts=await api('codex/accounts');if(authenticated&&view==='codex')state.codexAccounts=accounts;}
        for (const id of [...pendingChanges]) {
            const change = state.changes.find(item => item.request.id === id);
            if (change && change.status !== 'pending') {
                pendingChanges.delete(id);
                toast(change.status === 'applied' ? 'Registrasi diterapkan. Script tersedia di dashboard dan Telegram.' : errors[change.result?.code] ?? 'Registrasi ditolak Agent.');
            }
        } // Preserve focused filters and form input during background polling.
        const focused = document.activeElement;
        const typing = $('main').contains(focused) && ['INPUT', 'SELECT'].includes(focused.tagName);
        if (!typing)
            render();
        $('last-refresh').textContent = 'Diperbarui ' + date(state.serverTime);
        if (drawer?.kind === 'task') {
            const id = drawer.taskId;
            const task = await api('tasks/' + id);
            if (drawer?.kind === 'task' && drawer.taskId === id) {
                drawer.task = task;
                renderTaskBody(task);
            }
        }
        else if (drawer?.kind === 'script' && drawer.tab === 'status') {
            const script = allScripts().find(item => item.projectId === drawer.projectId && item.id === drawer.scriptId);
            if (script)
                renderScriptBody(script);
        }
    }
    catch (error) {
        if (authenticated) {
            $('last-refresh').textContent = 'Pembaruan tertunda';
            toast(error.message);
        }
    }
    finally {
        refreshing = false;
    }
}
$('login-form').onsubmit = async (event) => { event.preventDefault(); const submit = $('login-form').querySelector('button'); submit.disabled = true; $('login-error').textContent = ''; try {
    await post('login', { password: $('password').value });
    $('password').value = '';
    showWorkspace();
    await refresh();
}
catch (error) {
    $('login-error').textContent = error.message;
}
finally {
    submit.disabled = false;
} };
$('logout').onclick = async () => { showLogin(); try {
    await post('logout');
}
catch (error) {
    toast(error.message);
} };
$('overlay').onclick = event => { if (event.target === $('overlay'))
    closePanel(); };
document.addEventListener('keydown', event => { if (event.key === 'Escape')
    closePanel(); if (event.key === 'Tab' && !$('overlay').hidden) {
    const nodes = [...$('panel').querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea,a[href]')];
    if (!nodes.length)
        return;
    const first = nodes[0], last = nodes[nodes.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === $('panel'))) {
        last.focus();
        event.preventDefault();
    }
    else if (!event.shiftKey && document.activeElement === last) {
        first.focus();
        event.preventDefault();
    }
} });
window.addEventListener('hashchange', () => { const target = location.hash.slice(1); if (views[target]) {
    view = target;
    render();
} });
(async () => { try {
    const session = await api('session');
    if (session.authenticated) {
        showWorkspace();
        view = views[location.hash.slice(1)] ? location.hash.slice(1) : 'overview';
        render();
        await refresh();
    }
    else
        showLogin();
}
catch {
    showLogin();
    $('login-error').textContent = 'Controller belum tersedia. Coba muat ulang halaman.';
} })();
setInterval(() => { if (authenticated && !document.hidden)
    void refresh(); }, 5000);

let selectedAuthAgent=null;
let authSubmitting=false, authRetry=null, groupSubmitting=false, groupRetry=null, groupSource=null;
const authMessages={CACHE_READ_FAILED:'File kredensial Codex tidak dapat dibaca pada Agent ini. Periksa CODEX_HOME dan izin file tanpa menghapus akun.',CACHE_FORMAT_UNSUPPORTED:'Format kredensial tidak kompatibel. Perbarui Controller dan kedua Agent; jangan mengedit token secara manual.',CACHE_WRITE_FAILED:'Agent penerima belum dapat memasang file kredensial. Periksa izin folder CODEX_HOME.',TRANSFER_TOO_LARGE:'Paket kredensial melebihi batas transfer. Akun belum disalin.',TRANSFER_CRYPTO_FAILED:'Paket kredensial gagal dienkripsi atau diverifikasi. Mulai penerapan baru setelah kedua Agent diperbarui.',AUTH_TASK_ACTIVE:'Masih ada tugas investigasi/coding yang aktif atau belum terverifikasi. Selesaikan atau rekonsiliasi tugas pada Agent ini.',AUTH_SESSION_ACTIVE:'Codex masih menjalankan pekerjaan. Tunggu selesai atau hentikan melalui sesi asal, lalu ulangi pergantian akun.',AUTH_APPROVAL_PENDING:'Sesi Codex menunggu persetujuan. Terima atau tolak persetujuan di sesi asal sebelum mengganti akun.',AUTH_TERMINAL_OPEN:'Terminal Agent masih terbuka. Klik Akhiri pada panel terminal Mini App, lalu ulangi. Riwayat chat tetap tersimpan.',AUTH_SESSION_UNCERTAIN:'Proses sesi Codex belum dapat dipastikan berhenti. Periksa Agent sebelum mengulang; riwayat tetap disimpan.',CREDENTIAL_STORE:'Sinkronisasi memerlukan cli_auth_credentials_store = "file" pada konfigurasi Codex setiap Agent. Akun belum disalin.',TRANSFER_FAILED:'Kredensial belum berhasil dipindahkan. Periksa akun sumber dan ulangi penerapan.',TRANSFER_EXPIRED:'Waktu penerapan habis. Periksa hasil setiap Agent sebelum mencoba lagi.',OK:'Pemeriksaan selesai.',ALREADY_CONNECTED:'Codex sudah terhubung. Gunakan Ganti akun jika ingin memakai akun lain.',SAME_ACCOUNT:'Login selesai, tetapi akun yang terhubung masih akun yang sama.',BUSY:'Masih ada investigasi atau proses Codex yang belum selesai. Tunggu atau batalkan investigasinya dahulu.',DISABLED:'Modul autentikasi belum diaktifkan pada Agent.',UNSUPPORTED:'Versi/config Codex belum mendukung alur ini atau penyimpanan credential tidak persisten.',NOT_AUTHENTICATED:'Codex belum login. Hubungkan akun untuk melanjutkan.',UNSUPPORTED_ACCOUNT:'Konfigurasi Codex ini tidak memakai autentikasi ChatGPT yang didukung.',DEVICE_LOGIN_UNAVAILABLE:'Device-code login belum tersedia. Periksa pengaturan keamanan akun atau izin workspace ChatGPT.',LOGIN_FAILED:'Otorisasi belum berhasil. Anda dapat memulai percobaan baru.',LOGIN_EXPIRED:'Percobaan login kedaluwarsa. Mulai login baru.',CANCELLED:'Percobaan dibatalkan. Periksa status akun aktual di atas.',INTERRUPTED:'Percobaan terputus saat Agent berhenti. Periksa akun sebelum mencoba lagi.',PROCESS_UNKNOWN:'Proses Codex belum dapat dipastikan berhenti. Pemeriksaan lokal RDP diperlukan.',NOT_ACCEPTED:'Agent tidak menerima permintaan ini. Tidak diulang otomatis; mulai permintaan baru bila diperlukan.',LEDGER_LOST:'Jurnal operasi tidak ditemukan pada Agent. Perlu pemeriksaan lokal sebelum mutasi akun berikutnya.',RPC_FAILED:'Codex belum dapat menyelesaikan pemeriksaan. Detail credential tidak dikirim.',CONFIGURATION:'Codex menolak konfigurasi lokal. Login tidak otomatis berarti investigasi dapat berjalan.',NETWORK:'Codex mengalami kendala koneksi. Ini belum membuktikan akun tidak aktif.',RATE_LIMIT:'Batas penggunaan terdeteksi. Akun tetap terhubung; periksa usage.',POLICY:'Kebijakan lokal menolak operasi. Periksa izin tanpa melonggarkan sandbox.',SANDBOX_SETUP:'Setup sandbox Windows belum siap atau hak logon ditolak. Periksa provisioning untuk akun Agent.',SANDBOX_UNSUPPORTED:'Backend sandbox tidak mendukung batas baca ini. Gunakan backend elevated yang sudah disiapkan.',FILESYSTEM_ACCESS:'Akses OS ditolak. Periksa ACL executable, credential store, dan folder snapshot.',UPSTREAM_DENIED:'Layanan atau gateway menolak permintaan. Periksa akses akun dan jaringan; ini belum membuktikan masalah sandbox.',MODEL_UNAVAILABLE:'Model tidak tersedia untuk sesi ini. Periksa CODEX_ANALYSIS_MODEL dan akses akun.',TLS:'Koneksi aman gagal. Periksa sertifikat, waktu sistem, dan proxy RDP.',IDENTITY_UNAVAILABLE:'Login terbaca, tetapi identitas belum dapat diverifikasi.',IDENTITY_CHANGED:'Identitas akun berubah selama pemeriksaan. Periksa kembali akun aktif.',TEST_FAILED:'Uji model belum berhasil. Ini bukan bukti login gagal.'};
const authActions={check:'Periksa akun',connect:'Hubungkan akun',switch:'Ganti akun',logout:'Logout Codex',test:'Uji Codex',receive:'Menerima akun bersama',share:'Menerapkan akun sumber'};
const authPhases={pending:'Menunggu pengiriman',preparing:'Mempersiapkan',logging_out:'Melepaskan akun lama',waiting_user:'Menunggu otorisasi Anda',verifying:'Memverifikasi akun',succeeded:'Selesai',failed:'Gagal',cancelled:'Dibatalkan',expired:'Kedaluwarsa',interrupted:'Terputus',unknown:'Perlu rekonsiliasi'};
function codexAccount(){
 const auth=state?.codexAuth;
 if(!auth?.enabled)return el('div',{class:'box'},empty('Modul akun Codex belum diaktifkan','Aktifkan modul pada Controller dan Agent untuk mengelola login dari dashboard.','shield'));
 const agentId=auth.agentId??state.agentId;
 const current=auth.state, operations=auth.operations??[];
 const active=operations.find(item=>!['succeeded','failed','cancelled','expired','interrupted'].includes(item.status));
 const label=auth.busy?'Operasi Codex sedang berlangsung':current?.status==='signed_in'?current.readiness==='ready'?'Siap digunakan':current.readiness==='limited'?'Terhubung · limit tercapai':'Terhubung · belum siap diuji':current?.status==='signed_out'?'Belum login':current?.status==='switching'?'Sedang mengganti akun':'Belum terverifikasi';
 const box=el('section',{class:'box auth-card'},el('div',{class:'section-head'},el('div',{},el('p',{class:'eyebrow'},'AKUN INDIVIDUAL · '+agentId),el('h2',{},current?.accountMasked??'Akun Codex')),badge(auth.busy?'pending':current?.status==='signed_in'?'running':'unknown',label)),
 definition([['Agent',agentId],['Plan',current?.plan??'Belum diketahui'],['Pemeriksaan terakhir',date(current?.checkedAt)],['Akses',auth.agentOnline?'Agent online':'Agent offline']]),
 el('p',{class:'hint'},'Sesi Codex mengikuti pengguna OS dan penyimpanan kredensial Agent. Aplikasi proyek tetap berjalan saat akun diganti.'));
 if(!auth.agentOnline)box.append(el('div',{class:'banner'},'Agent offline. Informasi akun adalah data terakhir; tindakan login belum tersedia.'));
 else if(!auth.agentSupported)box.append(el('div',{class:'banner'},'Agent belum mengirim capability codex.auth. Perbarui dan aktifkan modul autentikasi pada RDP sekali.'));
 if(auth.stale&&current)box.append(el('p',{class:'hint'},'Status terakhir belum diverifikasi ulang atau sudah lama. Gunakan Periksa akun.'));
 if(current?.error)box.append(el('div',{class:'banner'},authMessages[current.error]??'Pemeriksaan belum selesai.'));
 const actions=el('div',{class:'auth-actions'});
 for(const action of ['check','connect','switch','logout','test']){
  const node=button(authActions[action],()=>authOperation(action),action==='connect'?'primary':action==='logout'?'danger':'',action==='check'?'refresh':action==='test'?'spark':'shield');
  node.disabled=!auth.available||auth.busy||authSubmitting||state.codexAccounts?.groups?.some(g=>!groupDone(g.status))||(action==='test'&&current?.status!=='signed_in')||(action==='connect'&&current?.status==='signed_in');actions.append(node);
 }
 box.append(el('p',{class:'hint'},'Tindakan pada kartu ini hanya berlaku untuk '+agentId+'. Untuk Windows dan VPS sekaligus, gunakan Akun bersama di atas.'),actions,el('p',{class:'hint'},'Uji Codex memakai satu permintaan model singkat dari limit akun. Uji ini tidak membaca source project. Login berhasil dan uji model berhasil ditampilkan terpisah.'));
 if(active){
  box.append(el('div',{class:'task-box'},el('strong',{},authActions[active.command.action]+' · '+(authPhases[active.status]??active.status)),el('span',{class:'mono'},active.command.id),el('div',{},'Berlaku sampai '+date(active.command.expiresAt)),active.cancelRequested?el('p',{class:'hint'},'Pembatalan diminta; menunggu verifikasi Agent.'):null));
  if(active.status==='unknown')box.append(el('p',{class:'hint'},authMessages[active.code]??'Hasil pengiriman belum terverifikasi. Menunggu sinkronisasi Agent.'));
  else{const cancel=button('Batalkan percobaan',async()=>{try{const result=await post('codex/auth/'+active.command.id+'/cancel?agentId='+encodeURIComponent(agentId));if(!result.requested){toast('Percobaan sudah selesai atau tidak lagi dapat dibatalkan.');await refresh();return;}if(state?.codexAuth)delete state.codexAuth.challenge;toast('Pembatalan diminta. Tunggu hasil Agent.');await refresh();}catch(error){toast(error.message);}},'danger','close');cancel.disabled=!auth.available||active.cancelRequested;box.append(cancel);}
 }
 const challenge=auth.challenge;
 if(challenge&&active?.status==='waiting_user'&&!active.cancelRequested&&challenge.operationId===active.command.id&&challenge.verificationUrl==='https://auth.openai.com/codex/device'&&Date.parse(challenge.expiresAt)>Date.now()){
  box.append(el('div',{class:'device-card'},el('p',{class:'eyebrow'},'SELESAIKAN DI BROWSER ANDA'),el('h3',{},'Hubungkan akun ChatGPT Anda'),el('p',{class:'muted'},'Buka halaman resmi, login menggunakan akun yang ingin dipakai, lalu masukkan kode sekali pakai ini.'),el('div',{class:'device-code',role:'text','aria-label':'Kode otorisasi sekali pakai'},challenge.userCode),el('a',{class:'button primary',href:challenge.verificationUrl,target:'_blank',rel:'noopener noreferrer'},'Buka halaman otorisasi',icon('arrow')),el('p',{class:'hint'},'Bisa diselesaikan dari browser Mac. Jangan membagikan kode ini. Kode tidak disimpan pada histori atau database aplikasi.')));
 }
 const history=el('section',{class:'changes'},sectionHead('Riwayat autentikasi'));
 for(const row of operations.slice(0,10))history.append(el('div',{class:'change-card'},el('div',{},el('strong',{},authActions[row.command.action]),el('p',{},date(row.createdAt)+' · '+row.command.id.slice(0,8)),row.code&&row.code!=='OK'?el('p',{},authMessages[row.code]??row.code):null,row.result?.identityChanged===false&&row.command.action==='switch'?el('p',{},'Identitas akun sama dengan sebelum pergantian.'):null),badge(row.status,authPhases[row.status]??row.status)));
 const individual=el('select',{'aria-label':'Agent untuk pengaturan individual'},...(state.codexAccounts?.agents??[{agentId}]).map(a=>el('option',{value:a.agentId},a.agentId)));individual.value=agentId;individual.onchange=async()=>{const selected=individual.value;selectedAuthAgent=selected;authRetry=null;try{const result=await api('codex/auth?agentId='+encodeURIComponent(selected));if(selectedAuthAgent===selected&&view==='codex'){state.codexAuth=result;render();}}catch(error){toast(error.message);}};box.prepend(el('label',{},'Kelola akun satu Agent',individual));
 return el('div',{},sharedCodexAccounts(),box,operations.length?history:null);
}
const groupDone=status=>['succeeded','partial','failed','cancelled','expired','unknown'].includes(status);
const groupLabels={preparing:'Menyiapkan kedua Agent',waiting_user:'Menunggu otorisasi Dad',applying:'Memasang akun pada penerima',succeeded:'Semua Agent terverifikasi',partial:'Berhasil sebagian',failed:'Penerapan gagal',cancelled:'Dibatalkan',expired:'Waktu habis',unknown:'Perlu pemeriksaan Agent'};
function sharedCodexAccounts(){
 const data=state?.codexAccounts;if(!data?.enabled)return null;
 const agents=data.agents??[],groups=data.groups??[],active=groups.find(g=>!groupDone(g.status)),latest=active??groups[0];
 if(!agents.some(a=>a.agentId===groupSource))groupSource=agents.find(a=>a.agentId==='vps-01')?.agentId??agents[0]?.agentId;
 const box=el('section',{class:'box auth-card'},el('p',{class:'eyebrow'},'AKUN BERSAMA'),el('h2',{},'Satu login untuk semua Agent'),el('p',{class:'muted'},'Kids menampilkan satu kode otorisasi. Dad membuka halaman OpenAI dan menyelesaikan login sekali; hasilnya dipasang ke Agent lain.'));
 for(const agent of agents){const current=agent.state;const check=button('Periksa '+agent.agentId,async()=>{try{await post('codex/auth',{id:crypto.randomUUID(),agentId:agent.agentId,action:'check',confirmed:false});await refresh();}catch(error){toast(error.message);}},'','refresh');check.disabled=!!active||agent.busy||!agent.available;
  const test=button('Uji '+agent.agentId,async()=>{try{await post('codex/auth',{id:crypto.randomUUID(),agentId:agent.agentId,action:'test',confirmed:false});toast('Uji memakai satu permintaan model singkat. Tunggu hasil Agent.');await refresh();}catch(error){toast(error.message);}},'','spark');test.disabled=check.disabled||current?.status!=='signed_in';
  box.append(el('div',{class:'task-box'},el('strong',{},agent.agentId+' · '+(current?.accountMasked??'Belum terverifikasi')),el('p',{},!agent.agentOnline?'Agent offline':!agent.transferSupported?'Perbarui Agent untuk mendukung akun bersama':agent.busy?'Proses akun sedang berjalan':current?.status==='signed_in'?'Terhubung · '+(current.plan??'plan belum diketahui'):'Perlu pemeriksaan akun'),agent.stale?el('p',{class:'hint'},'Status terakhir perlu diperiksa ulang.'):null,current?.error?el('p',{class:'hint'},authMessages[current.error]??current.error):null,...(agent.operations??[]).slice(0,2).map(op=>el('p',{class:'hint'},(authActions[op.command.action]??op.command.action)+' · '+(authPhases[op.status]??op.status)+(op.code&&op.code!=='OK'?' · '+(authMessages[op.code]??op.code):''))),el('div',{class:'auth-actions'},check,test)));
 }
 const selector=el('select',{'aria-label':'Agent sumber login'},...agents.map(a=>el('option',{value:a.agentId},a.agentId)));selector.value=groupSource??'';selector.disabled=!!active||groupSubmitting;selector.onchange=()=>{groupSource=selector.value;};
 const start=button('Ganti akun semua Agent',()=>sharedAuthOperation('switch'),'primary','shield');start.disabled=!!active||groupSubmitting||agents.length<2||agents.some(a=>!a.transferSupported||a.busy);
 const sync=button('Samakan akun aktif ke Agent lain',()=>sharedAuthOperation('share'),'','refresh');sync.disabled=start.disabled||agents.find(a=>a.agentId===groupSource)?.state?.status!=='signed_in';
 selector.onchange=()=>{groupSource=selector.value;sync.disabled=start.disabled||agents.find(a=>a.agentId===groupSource)?.state?.status!=='signed_in';};
 box.append(el('label',{},'Agent sumber login',selector),el('div',{class:'auth-actions'},start,sync),el('p',{class:'hint'},'Selesaikan tugas dan tutup terminal Codex aktif sebelum mengganti akun. Hasil pemasangan ditampilkan untuk setiap Agent. Samakan akun aktif menyalin akun sumber tanpa login browser baru. Buka ulang Codex CLI di terminal setelah pergantian akun.'));
 if(latest){box.append(el('div',{class:'task-box'},el('strong',{},groupLabels[latest.status]??latest.status),el('p',{},'Sumber: '+latest.sourceAgentId+' · '+date(latest.createdAt)),el('p',{},'Operasi sumber: '+(authPhases[latest.sourceStatus]??latest.sourceStatus??'Menunggu penerima siap')),
  latest.sourceCode&&latest.sourceCode!=='OK'?el('p',{class:'hint'},authMessages[latest.sourceCode]??latest.sourceCode):null,...latest.targets.map(t=>el('p',{},t.agentId+': '+(authPhases[t.status]??t.status)+(t.code&&t.code!=='OK'?' · '+(authMessages[t.code]??t.code):'')))));
  if(active){const cancel=button(active.cancelRequested?'Pembatalan diminta':'Batalkan penerapan',async()=>{try{await post('codex/groups/'+active.id+'/cancel');await refresh();}catch(error){toast(error.message);}},'danger','close');cancel.disabled=active.cancelRequested;box.append(cancel);
   const source=agents.find(a=>a.agentId===active.sourceAgentId),challenge=source?.challenge;
   if(!active.cancelRequested&&source?.agentOnline&&challenge?.operationId===active.sourceOperationId&&Date.parse(challenge.expiresAt)>Date.now()&&challenge.verificationUrl==='https://auth.openai.com/codex/device')box.append(el('div',{class:'device-card'},el('h3',{},'Otorisasi satu kali di OpenAI'),el('p',{},'Masukkan kode ini di halaman resmi OpenAI, menggunakan akun yang ingin dipasang ke semua Agent.'),el('div',{class:'device-code','aria-label':'Kode otorisasi akun bersama'},challenge.userCode),el('a',{class:'button primary',href:challenge.verificationUrl,target:'_blank',rel:'noopener noreferrer'},'Buka halaman otorisasi'),el('p',{class:'hint'},'Kode tidak perlu ditempel ke dashboard. Tunggu sampai hasil masing-masing Agent muncul.')));
  }else if(['partial','failed','expired'].includes(latest.status)&&(latest.sourceStatus==='succeeded'||['TRANSFER_FAILED','CACHE_READ_FAILED','CACHE_FORMAT_UNSUPPORTED','TRANSFER_TOO_LARGE','TRANSFER_CRYPTO_FAILED','IDENTITY_UNAVAILABLE'].includes(latest.sourceCode)&&agents.find(a=>a.agentId===latest.sourceAgentId)?.state?.status==='signed_in')){
   const remaining=latest.targets.filter(t=>t.status!=='succeeded').map(t=>t.agentId);if(remaining.length){const retry=button('Terapkan akun sumber ke Agent yang gagal',()=>sharedAuthOperation('share',latest.sourceAgentId,remaining),'','refresh');retry.disabled=groupSubmitting||agents.some(a=>[latest.sourceAgentId,...remaining].includes(a.agentId)&&(!a.transferSupported||a.busy));box.append(retry);}
  }
 }
 return box;
}
async function sharedAuthOperation(mode,source=groupSource,targets,confirmed=false){
 if(groupSubmitting)return;targets??=(state.codexAccounts?.agents??[]).filter(a=>a.agentId!==source).map(a=>a.agentId);
 if(!source||!targets.length){toast('Pilih sumber dan sedikitnya satu Agent penerima. Muat ulang status Agent.');return;}
 if(!confirmed){drawer={kind:'auth-group-confirm'};openPanel('AKUN BERSAMA',mode==='share'?'Terapkan akun sumber lagi':'Ganti akun semua Agent',source+' → '+targets.join(', '));
  $('panel').append(el('div',{class:'panel-body'},el('p',{class:'muted'},mode==='share'?'Akun yang saat ini aktif di '+source+' akan dipasang pada penerima yang dipilih. Tidak memulai login browser baru.':'Akun lama pada sumber akan dikeluarkan setelah penerima siap. Dad menyelesaikan satu otorisasi browser, lalu Kids memasang hasil login ke penerima.'),el('p',{class:'hint'},'Kegagalan dapat menghasilkan akun berbeda antar Agent. Periksa hasil sebelum mengulang. Aplikasi proyek tetap berjalan.'),el('div',{class:'panel-footer'},button('Batal',closePanel),button('Ya, terapkan',()=>sharedAuthOperation(mode,source,targets,true),'primary','check'))));return;
 }
 groupSubmitting=true;const signature=JSON.stringify([mode,source,targets]);const request=groupRetry?.signature===signature?groupRetry.request:{id:crypto.randomUUID(),sourceAgentId:source,targetAgentIds:targets,confirmed:true,mode};groupRetry={signature,request};
 try{await post('codex/groups',request);groupRetry=null;closePanel();toast('Penerapan akun tersimpan. Tunggu kode otorisasi dan progres Agent.');await refresh();}catch(error){toast(error.message);}finally{groupSubmitting=false;if(view==='codex')render();}
}
async function authOperation(action,confirmed=false){
 if(authSubmitting)return;
 if(['switch','logout'].includes(action)&&!confirmed){
  drawer={kind:'auth-confirm'};openPanel('CODEX ACCOUNT',authActions[action],(state?.codexAuth?.agentId??state.agentId)+' · '+(state?.codexAuth?.state?.accountMasked??'Akun Codex'));
  $('panel').append(el('div',{class:'panel-body'},el('p',{class:'muted'},action==='switch'?'Akun Codex lama pada Agent yang dipilih akan dikeluarkan. Anda perlu menyelesaikan otorisasi akun baru di browser. Jika dibatalkan atau gagal, akun lama tidak dipulihkan otomatis.':'Logout akan mengeluarkan akun Codex pada Agent yang dipilih. Ini bukan logout global pada perangkat lain.'),el('p',{class:'hint'},'Investigasi aktif harus selesai atau dibatalkan dahulu. API dan PHP tidak dihentikan.'),el('div',{class:'panel-footer'},button('Batal',closePanel),button('Ya, '+authActions[action].toLowerCase(),()=>authOperation(action,true),'danger','check'))));return;
 }
 authSubmitting=true;if(view==='codex')render();
 const agentId=state?.codexAuth?.agentId??state.agentId;
 const request=authRetry?.action===action&&authRetry.agentId===agentId?{...authRetry,confirmed}:{id:crypto.randomUUID(),action,confirmed,agentId};authRetry=request;
 try{const result=await post('codex/auth',request);authRetry=null;closePanel();toast('Permintaan '+authActions[action].toLowerCase()+' tersimpan. Tunggu respons Agent.');if(state?.codexAuth){state.codexAuth.busy=!['succeeded','failed','cancelled','expired','interrupted'].includes(result.status);}await refresh();}
 catch(error){toast(error.message);}finally{authSubmitting=false;if(view==='codex')render();}
}

function openWorkflowPanel() {
 drawer={kind:'workflow'};openPanel('PERBAIKAN & UJI','Source project ditemukan otomatis. Rencana dahulu, coding setelah disetujui.','Cookie disimpan privat di Agent dan terikat origin endpoint. Project aktif tidak otomatis diubah.');
 const body=el('div',{class:'panel-body workflow-form'});$('panel').append(body);
 const project=el('select',{'aria-label':'Project'},...(state.registry?.projects??[]).map(item=>el('option',{value:item.id},item.name)));
 const script=el('select',{'aria-label':'Script'}),test=el('select',{'aria-label':'Pengujian service'}),credential=el('select',{'aria-label':'Credential'},el('option',{value:''},'Tanpa cookie'));
 const issue=el('textarea',{rows:5,maxlength:2000,placeholder:'Jelaskan masalah dan perilaku yang diharapkan…','aria-label':'Masalah yang perlu dianalisis'});
 const cookieId=el('input',{maxlength:64,placeholder:'ID credential, misalnya service-a-test','aria-label':'ID credential'});
 const cookie=el('input',{type:'password',maxlength:4096,autocomplete:'off',placeholder:'Cookie header: name=value; name2=value2','aria-label':'Cookie privat'});
 const selected=()=>state.registry?.projects.find(item=>item.id===project.value);
 const renderTargets=()=>{script.replaceChildren(...(selected()?.scripts??[]).map(item=>el('option',{value:item.id},item.name??item.id)));test.replaceChildren(...(selected()?.serviceTests??[]).map(item=>el('option',{value:item.id},item.name)));credential.replaceChildren(el('option',{value:''},'Tanpa cookie'));};
 project.onchange=()=>{cookie.value='';cookieId.value='';renderTargets();};test.onchange=()=>{cookie.value='';cookieId.value='';credential.value='';};renderTargets();
 const metadata=items=>{credential.replaceChildren(el('option',{value:''},'Tanpa cookie'),...items.map(item=>el('option',{value:item.id+'|'+item.version},item.id+' · '+item.origin+' · berlaku sampai '+date(item.expiresAt))));};
 const wrap=async(action,node)=>{node.disabled=true;try{await action();}catch(error){toast(error.message);}finally{node.disabled=false;}};
 const plan=button('Identifikasi & Buat Rencana',()=>wrap(async()=>{if(!issue.value.trim())return;const task=await post('tasks',{requestId:crypto.randomUUID(),projectId:project.value,scriptId:script.value,action:'plan',prompt:issue.value});openTask(task);await refresh();},plan),'primary','spark');
 const filename=el('input',{maxlength:180,placeholder:'update-canva-login.js','aria-label':'Path script dalam project'}),ids=el('input',{maxlength:420,placeholder:'1 2 3 4 5','aria-label':'ID numerik'});
 const oneShotRequest=async(prepare)=>{const entrypoint=filename.value.trim();if(!entrypoint)throw new Error('Isi path script.');const value=ids.value.trim();if(value&&!/^\d+(?:[\s,]+\d+)*$/.test(value))throw new Error('ID harus numerik, dipisah spasi/koma.');const task=await post('script-plans',{projectId:project.value,scriptId:script.value,entrypoint,ids:prepare&&value?value.split(/[\s,]+/):[],prepare,prompt:'Jelaskan cara pakai dan dampak script '+entrypoint+(prepare?' lalu siapkan eksekusi untuk ID '+value:'. Jangan jalankan.'),requestId:crypto.randomUUID()});openTask(task);await refresh();};
 const inspectScript=button('Cari & Jelaskan Script',()=>wrap(()=>oneShotRequest(false),inspectScript),'','search');
 const prepareScript=button('Siapkan Eksekusi Script',()=>wrap(()=>oneShotRequest(true),prepareScript),'primary','play');
 const list=button('Periksa Credential',()=>wrap(async()=>{const result=await post('credentials',{id:crypto.randomUUID(),action:'list',projectId:project.value});if(!result.ok)throw new Error('Credential belum tersedia pada Agent.');metadata(result.credentials);},list));
 const save=button('Simpan Cookie · 1 jam',()=>wrap(async()=>{try{if(!selected()?.serviceTests?.some(item=>item.id===test.value))throw new Error('Pilih endpoint pengujian terdaftar sebelum menyimpan cookie.');const result=await post('credentials',{id:crypto.randomUUID(),action:'put',projectId:project.value,credentialId:cookieId.value,origin:new URL(selected().serviceTests.find(item=>item.id===test.value).url).origin,cookie:cookie.value,expiresAt:new Date(Date.now()+3600000).toISOString()});if(!result.ok)throw new Error('Cookie belum terkonfirmasi tersimpan. Periksa daftar sebelum mencoba ulang.');metadata(result.credentials);toast('Credential disimpan pada Agent.');}finally{cookie.value='';}},save),'primary','shield');
 const remove=button('Hapus Credential Terpilih',()=>wrap(async()=>{const id=credential.value.split('|')[0];if(!id)return;const result=await post('credentials',{id:crypto.randomUUID(),action:'delete',projectId:project.value,credentialId:id});if(!result.ok)throw new Error('Hasil penghapusan belum diketahui. Periksa daftar.');metadata(result.credentials);},remove),'danger');
 const run=button('Tinjau Pengujian Service',()=>wrap(async()=>{const [id,version]=credential.value.split('|');const task=await post('service-tests',{requestId:crypto.randomUUID(),projectId:project.value,testId:test.value,...(id?{credentialId:id,credentialVersion:version}:{})});openTask(task);await refresh();},run),'primary','play');
 body.append(el('label',{},'Project',project),el('h3',{},'Perbaikan kode'),el('label',{},'Target',script),issue,plan,
   el('h3',{},'Script sekali jalan'),filename,ids,el('p',{class:'hint'},'Codex membaca cara pakai; Agent mengeksekusi setelah approval. MVP mendukung Node/PHP dan ID numerik positional, maksimum 20 ID.'),inspectScript,prepareScript,el('h3',{},'Endpoint pengujian'),test,el('h3',{},'Credential pengujian'),el('p',{class:'hint'},'Masukkan cookie melalui form ini. Nilai tidak ditampilkan kembali atau dikirim ke Codex. Jika koneksi terputus, periksa daftar sebelum menyimpan ulang.'),cookieId,cookie,save,list,credential,remove,
   el('h3',{},'Uji service'),el('p',{class:'hint'},'Endpoint ditemukan dari health/source yang dapat dipastikan, atau konfigurasi tambahan. Tinjau target dan dampak sebelum request dikirim. Route dinamis belum tentu terdeteksi.'),run);
}
