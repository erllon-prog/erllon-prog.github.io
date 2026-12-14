'use strict';
/* Reembolso de viagens — dados ficam só neste aparelho (IndexedDB). */

// ---------- utilitários ----------
const $ = (s, r = document) => r.querySelector(s);
const brl = n => (+n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const num = v => { if (typeof v === 'number') return v; const s = String(v ?? '').trim().replace(/\s/g, '').replace(/R\$/i, ''); if (!s) return 0; const n = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s; return parseFloat(n) || 0; };
const fdate = iso => iso ? iso.split('-').reverse().join('/') : '';
const fshort = iso => iso ? iso.split('-').reverse().slice(0, 2).join('/') : '';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const MEALS = ['Café da manhã', 'Almoço', 'Lanche', 'Jantar'];
const FUELS = ['Gasolina comum', 'Gasolina aditivada', 'Etanol', 'Diesel S10', 'Diesel comum', 'GNV'];
const SUBS = ['Pedágio', 'Estacionamento', 'Hospedagem', 'Transporte (app/táxi)', 'Outros'];
const TYPES = { refeicao: 'Refeição', combustivel: 'Combustível', outros: 'Outros' };

// ---------- configurações (localStorage) ----------
const defaults = { name: 'Erllon Valente', bossName: '', bossEmail: '', cc: '', plate: '', dept: '', mealLimit: 70, matricula: '', costCenter: '' };
const getS = () => { try { return { ...defaults, ...JSON.parse(localStorage.getItem('rb_settings') || '{}') }; } catch { return { ...defaults }; } };
const setS = (s, remote) => { localStorage.setItem('rb_settings', JSON.stringify(s)); if (!remote) { localStorage.setItem('rb_cfg_dirty', '1'); localStorage.setItem('rb_cfg_ms', Date.now()); if (typeof syncSoon === 'function') syncSoon(); } };

// ---------- login (mesmo Supabase dos outros apps; só liga a leitura por IA) ----------
const CFG = window.COMUM_CONFIG || null;
let sb = null, session = null;
const aiOn = () => !!session;
function initAuth() {
  if (!CFG || !window.supabase) return;
  sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' } });
  sb.auth.getSession().then(({ data }) => { session = data.session; if (session) syncSoon(); else setSync('idle'); });
  sb.auth.onAuthStateChange((_e, s) => { session = s; if (s) syncSoon(); else setSync('idle'); });
}

// ---------- IndexedDB ----------
let db;
const openDb = () => new Promise((res, rej) => {
  const r = indexedDB.open('reembolso', 1);
  r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('trips', { keyPath: 'id' }); d.createObjectStore('receipts', { keyPath: 'id' }).createIndex('tripId', 'tripId'); };
  r.onsuccess = () => { db = r.result; res(); };
  r.onerror = () => rej(r.error);
});
const req2p = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const dbAll = s => req2p(db.transaction(s).objectStore(s).getAll());
const dbGet = (s, id) => req2p(db.transaction(s).objectStore(s).get(id));
const dbPut = (s, o) => new Promise((res, rej) => { const t = db.transaction(s, 'readwrite'); t.objectStore(s).put(o); t.oncomplete = () => res(o); t.onerror = () => rej(t.error); });
const dbDel = (s, id) => new Promise((res, rej) => { const t = db.transaction(s, 'readwrite'); t.objectStore(s).delete(id); t.oncomplete = res; t.onerror = () => rej(t.error); });
const dbClear = s => new Promise((res, rej) => { const t = db.transaction(s, 'readwrite'); t.objectStore(s).clear(); t.oncomplete = res; t.onerror = () => rej(t.error); });

// ---------- estado e navegação ----------
let trips = [], receipts = [], view = { name: 'trips', tripId: null };
const urls = [];
const objUrl = b => { const u = URL.createObjectURL(b); urls.push(u); return u; };
async function load() { trips = await dbAll('trips'); receipts = await dbAll('receipts'); }
async function seed() {
  // limpeza única: viagem de exemplo antiga (id aleatório, sem notas) dá lugar à de id fixo, para não duplicar entre aparelhos
  let legacy = false;
  for (const t of trips) if (!t.synced && !t.seed && t.id !== 'viagem-ribeirao-preto-2026-12-14' && t.name === 'Ribeirão Preto' && t.start === '2026-12-14' && !receipts.some(r => r.tripId === t.id)) { await dbDel('trips', t.id); legacy = true; }
  trips = await dbAll('trips');
  if (trips.length || (localStorage.getItem('rb_seeded') && !legacy)) return;
  await dbPut('trips', { id: 'viagem-ribeirao-preto-2026-12-14', seed: true, dirty: true, updatedAt: 1, name: 'Ribeirão Preto', dest: 'Ribeirão Preto - SP', start: '2026-12-14', end: '2026-12-17', purpose: '', advance: 850, travelers: ['Erllon', 'Mario'], createdAt: Date.now() });
  localStorage.setItem('rb_seeded', '1');
}
const tripReceipts = id => receipts.filter(r => r.tripId === id).sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
const mealExcess = r => { if (r.type !== 'refeicao') return 0; const lim = num(getS().mealLimit) || 70, n = Math.max(1, num(r.people)); return Math.max(0, Math.round((num(r.total) - lim * n) * 100) / 100); };
function totals(list) {
  const t = { refeicao: 0, combustivel: 0, outros: 0, all: 0, liters: 0, excess: 0 };
  list.forEach(r => { const v = num(r.total); t[r.type] += v; t.all += v; t.excess += mealExcess(r); if (r.type === 'combustivel') t.liters += num(r.liters); });
  t.excess = Math.round(t.excess * 100) / 100;
  return t;
}
// acerto final: adiantamento, saldo e excesso das refeições (a devolver)
function settle(t, rs) {
  const tt = totals(rs), adv = num(t.advance), saldo = adv - tt.all, net = adv > 0 ? saldo + tt.excess : -(tt.all - tt.excess);
  return { tt, adv, saldo, excess: tt.excess, net, hasAdv: adv > 0 }; // net > 0: devolver à empresa; net < 0: reembolsar ao colaborador
}

// ---------- visualizador de fotos ----------
function openViewer(blob, cap) { const v = $('#viewer'); $('#vimg').src = objUrl(blob); $('#vcap').textContent = cap || ''; v.hidden = false; }
$('#viewer').onclick = () => { $('#viewer').hidden = true; $('#vimg').removeAttribute('src'); };

// ---------- sheet (modal) ----------
const sheet = $('#sheet'), sheetbg = $('#sheetbg');
function openSheet(html) { sheet.innerHTML = html; sheet.style.display = sheetbg.style.display = 'block'; sheet.scrollTop = 0; }
function closeSheet() { sheet.style.display = sheetbg.style.display = 'none'; sheet.innerHTML = ''; }
sheetbg.onclick = () => closeSheet();

// ---------- sincronização com o Supabase (tabelas reemb_*; fotos no bucket privado "reembolso") ----------
const pend = () => { try { return JSON.parse(localStorage.getItem('rb_pdel') || '[]'); } catch { return []; } };
const setPend = q => localStorage.setItem('rb_pdel', JSON.stringify(q));
const stamp = o => { o.updatedAt = Date.now(); o.dirty = true; return o; };
let syncing = false, syncTimer = null, syncState = 'idle', syncErr = '';
const syncSoon = () => { clearTimeout(syncTimer); syncTimer = setTimeout(syncAll, 700); };
async function save(store, o) { await dbPut(store, stamp(o)); syncSoon(); return o; }
async function remove(store, id) {
  const o = await dbGet(store, id); await dbDel(store, id);
  if (o && o.synced) setPend([...pend(), { s: store, id, fp: o.fotoPath, pp: o.painelPath }]);
  syncSoon();
}
const nz = v => (v === '' || v == null || Number.isNaN(v) || v === 0) ? null : v;
const tripToRow = t => ({ id: t.id, nome: t.name, destino: t.dest || null, inicio: t.start, fim: t.end, motivo: t.purpose || null, adiantamento: num(t.advance), viajantes: t.travelers || [], enviado_em: t.sentAt || null, atualizado_ms: t.updatedAt || Date.now() });
const rowToTrip = r => ({ id: r.id, name: r.nome, dest: r.destino || '', start: r.inicio, end: r.fim, purpose: r.motivo || '', advance: Number(r.adiantamento) || 0, travelers: r.viajantes || [], sentAt: r.enviado_em || undefined, updatedAt: Number(r.atualizado_ms), dirty: false, synced: true });
const recToRow = r => ({ id: r.id, viagem_id: r.tripId, tipo: r.type, data: r.date, hora: r.time || null, refeicao: r.type === 'refeicao' ? (r.meal || null) : null, pessoas: r.type === 'refeicao' ? Math.max(1, num(r.people)) : null, quem: r.type === 'refeicao' ? (r.who || []) : null, extras: r.type === 'refeicao' ? (num(r.extra) || 0) : null, convidados: r.guests || null, nomes: r.names || null, estabelecimento: r.place || null, cnpj: r.cnpj || null, total: num(r.total), litros: r.type === 'combustivel' ? nz(num(r.liters)) : null, preco_litro: r.type === 'combustivel' ? nz(num(r.priceL)) : null, combustivel: r.type === 'combustivel' ? (r.fuel || null) : null, placa: r.plate || null, km: nz(Math.round(num(r.km))), descricao: r.desc || null, categoria: r.type === 'outros' ? (r.sub || null) : null, obs: r.notes || null, foto_path: r.fotoPath || null, painel_path: r.painelPath || null, atualizado_ms: r.updatedAt || Date.now() });
const rowToRec = r => ({ id: r.id, tripId: r.viagem_id, type: r.tipo, date: r.data, time: r.hora || '', meal: r.refeicao || '', people: r.pessoas || 1, who: r.quem || [], extra: r.extras || 0, guests: r.convidados || '', names: r.nomes || '', place: r.estabelecimento || '', cnpj: r.cnpj || '', total: Number(r.total), liters: r.litros == null ? '' : Number(r.litros), priceL: r.preco_litro == null ? '' : Number(r.preco_litro), fuel: r.combustivel || 'Gasolina comum', plate: r.placa || '', km: r.km == null ? '' : r.km, desc: r.descricao || '', sub: r.categoria || 'Outros', notes: r.obs || '', fotoPath: r.foto_path || null, painelPath: r.painel_path || null, updatedAt: Number(r.atualizado_ms), dirty: false, synced: true });
const chk = async p => { const { error, data } = await p; if (error) throw new Error(error.message); return data; };
function setSync(st, err) { syncState = st; syncErr = err || ''; const e = document.getElementById('syncline'); if (e) e.innerHTML = syncLabel(); }
function syncLabel() {
  if (!sb) return '';
  if (!session) return '<span style="color:var(--warn)">⚠︎ Só neste aparelho. Entre em Ajustes para salvar na sua conta e sincronizar.</span>';
  const n = trips.filter(x => x.dirty).length + receipts.filter(x => x.dirty).length;
  if (syncState === 'sync') return '☁︎ Sincronizando…';
  if (syncState === 'err') return `<span style="color:var(--danger)">☁︎ Não sincronizou (${esc(syncErr)}). ${n} item(ns) pendente(s); tento de novo sozinho.</span>`;
  return n ? `☁︎ ${n} item(ns) aguardando sincronizar` : '<span style="color:var(--accent)">☁︎ Salvo na sua conta</span>';
}
async function syncAll() {
  if (!sb || !session || syncing || !navigator.onLine) return;
  syncing = true; setSync('sync'); let changed = false;
  try {
    const uidU = session.user.id, bucket = sb.storage.from('reembolso');
    // 1) exclusões feitas aqui
    const rest = [];
    for (const d of pend()) {
      try { await chk(sb.from(d.s === 'trips' ? 'reemb_viagens' : 'reemb_notas').delete().eq('id', d.id)); const ps = [d.fp, d.pp].filter(Boolean); if (ps.length) await bucket.remove(ps); } catch { rest.push(d); }
    }
    setPend(rest);
    // 2) viagens: baixar o que mudou e subir o que foi alterado aqui
    const remoteTrips = await chk(sb.from('reemb_viagens').select('*'));
    await load();
    const rT = new Map(remoteTrips.map(x => [x.id, x]));
    for (const row of remoteTrips) { const l = trips.find(x => x.id === row.id); if (!l || (l.seed && !l.synced) || (!l.dirty && Number(row.atualizado_ms) > (l.updatedAt || 0))) { await dbPut('trips', rowToTrip(row)); changed = true; } }
    for (const l of trips) if (!rT.has(l.id) && l.synced && !l.dirty) { await dbDel('trips', l.id); changed = true; }
    await load();
    for (const l of trips.filter(x => x.dirty || !x.synced)) {
      await chk(sb.from('reemb_viagens').upsert(tripToRow(l)));
      const cur = await dbGet('trips', l.id); if (cur) await dbPut('trips', { ...cur, synced: true, seed: false, dirty: cur.updatedAt !== l.updatedAt }); changed = true;
    }
    // 3) notas e fotos
    const remoteRecs = await chk(sb.from('reemb_notas').select('*'));
    await load();
    const rR = new Map(remoteRecs.map(x => [x.id, x]));
    for (const row of remoteRecs) {
      const l = receipts.find(x => x.id === row.id);
      if (!l || (!l.dirty && Number(row.atualizado_ms) > (l.updatedAt || 0)) || (l && !l.photo && row.foto_path) || (l && !l.panel && row.painel_path && !l.dirty)) {
        const n = { ...(l && l.dirty ? l : rowToRec(row)), photo: l?.photo || null, panel: l?.panel || null };
        if (row.foto_path && !n.photo) { const { data } = await bucket.download(row.foto_path); if (data) n.photo = data; }
        if (row.painel_path && !n.panel) { const { data } = await bucket.download(row.painel_path); if (data) n.panel = data; }
        await dbPut('receipts', n); changed = true;
      }
    }
    for (const l of receipts) if (!rR.has(l.id) && l.synced && !l.dirty) { await dbDel('receipts', l.id); changed = true; }
    await load();
    for (const l of receipts.filter(x => x.dirty || !x.synced)) {
      const r = { ...l };
      if (r.photo && (!r.fotoPath || r.photoNew)) { r.fotoPath = `${uidU}/${r.id}-nota.jpg`; await chk(bucket.upload(r.fotoPath, r.photo, { upsert: true, contentType: 'image/jpeg' })); }
      if (r.panel && (!r.painelPath || r.panelNew)) { r.painelPath = `${uidU}/${r.id}-painel.jpg`; await chk(bucket.upload(r.painelPath, r.panel, { upsert: true, contentType: 'image/jpeg' })); }
      await chk(sb.from('reemb_notas').upsert(recToRow(r)));
      const cur = await dbGet('receipts', l.id);
      if (cur) await dbPut('receipts', { ...cur, fotoPath: r.fotoPath, painelPath: r.painelPath, photoNew: cur.photoNew && cur.updatedAt !== l.updatedAt, panelNew: cur.panelNew && cur.updatedAt !== l.updatedAt, synced: true, dirty: cur.updatedAt !== l.updatedAt });
      changed = true;
    }
    // 4) ajustes (nome, e-mail do chefe, limite...)
    const cf = (await chk(sb.from('reemb_config').select('*').eq('user_id', uidU).maybeSingle()));
    const lms = +localStorage.getItem('rb_cfg_ms') || 0;
    if (localStorage.getItem('rb_cfg_dirty')) { const ms = Date.now(); await chk(sb.from('reemb_config').upsert({ user_id: uidU, dados: getS(), atualizado_ms: ms })); localStorage.setItem('rb_cfg_ms', ms); localStorage.removeItem('rb_cfg_dirty'); }
    else if (cf && Number(cf.atualizado_ms) > lms) { localStorage.setItem('rb_settings', JSON.stringify(cf.dados || {})); localStorage.setItem('rb_cfg_ms', cf.atualizado_ms); changed = true; }
    await load(); setSync('ok');
  } catch (e) { console.warn('sync', e); setSync('err', e.message || 'erro'); }
  finally { syncing = false; }
  if (changed && sheet.style.display !== 'block') render();
}
window.addEventListener('online', syncSoon);
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncSoon(); });

// ---------- telas ----------
function render() {
  urls.splice(0).forEach(u => URL.revokeObjectURL(u));
  const app = $('#app');
  if (view.name === 'trips') return renderTrips(app);
  return renderTrip(app);
}

function renderTrips(app) {
  const list = [...trips].sort((a, b) => b.start.localeCompare(a.start));
  app.innerHTML = `
  <header class="top"><h1>Viagens</h1><button class="ib" data-act="settings" aria-label="Ajustes">⚙︎</button></header>
  <div class="muted" id="syncline">${syncLabel()}</div>
  ${list.length ? '' : '<div class="empty">Nenhuma viagem ainda.<br>Toque em “Nova viagem”.</div>'}
  ${list.map(t => { const rs = tripReceipts(t.id), tt = totals(rs); return `
    <div class="card click" data-act="open" data-id="${t.id}">
      <div class="row"><div class="sp"><b>${esc(t.name)}</b><div class="muted">${fdate(t.start)} a ${fdate(t.end)}${t.purpose ? ' · ' + esc(t.purpose) : ''}</div></div>
      <div style="text-align:right"><div class="big">${brl(tt.all)}</div><div class="muted">${rs.length} nota${rs.length === 1 ? '' : 's'}</div></div></div>
      ${num(t.advance) > 0 ? `<div class="muted">Saldo do adiantamento: <b>${brl(num(t.advance) - tt.all)}</b></div>` : ''}${tt.excess > 0 ? `<div class="muted" style="color:var(--danger)">Excesso de refeições a devolver: <b>${brl(tt.excess)}</b></div>` : ''}
      ${t.sentAt ? `<span class="tag ok">Relatório enviado em ${fdate(t.sentAt)}</span>` : ''}
    </div>`; }).join('')}
  <button class="btn primary fab" data-act="newTrip">+ Nova viagem</button>`;
}

function renderTrip(app) {
  const t = trips.find(x => x.id === view.tripId);
  if (!t) { view = { name: 'trips' }; return render(); }
  const rs = tripReceipts(t.id), tt = totals(rs);
  const label = r => r.type === 'refeicao' ? `${r.meal || 'Refeição'}${num(r.people) > 1 ? ` · ${r.people} pessoas` : ''}` : r.type === 'combustivel' ? `${r.fuel || 'Combustível'}${num(r.liters) ? ` · ${String(r.liters).replace('.', ',')} L` : ''}` : (r.sub || 'Outros');
  const warn = r => r.date < t.start || r.date > t.end;
  const tab = view.tab || 'lista';
  const photos = []; rs.forEach(r => { if (r.photo) photos.push({ r, k: 'nota', b: r.photo }); if (r.panel) photos.push({ r, k: 'painel', b: r.panel }); });
  const thumbs = r => `<div class="thumbs">${r.photo ? `<img class="thumb${r.panel ? ' sm' : ''}" data-act="viewPhoto" data-id="${r.id}" data-k="nota" src="${objUrl(r.photo)}" alt="">` : '<div class="thumb"></div>'}${r.panel ? `<img class="thumb sm" data-act="viewPhoto" data-id="${r.id}" data-k="painel" src="${objUrl(r.panel)}" alt="">` : ''}</div>`;
  app.innerHTML = `
  <header class="top"><button class="ib" data-act="back" aria-label="Voltar">‹</button><h1>${esc(t.name)}</h1><button class="ib" data-act="editTrip" aria-label="Editar viagem">✎</button></header>
  <div class="muted">${fdate(t.start)} a ${fdate(t.end)}${t.purpose ? ' · ' + esc(t.purpose) : ''}</div>
  ${(t.travelers || []).length ? `<div class="muted">Viajantes: ${esc(t.travelers.join(', '))}</div>` : ''}
  <div class="sums">
    <div><b>${brl(tt.refeicao)}</b><span>Refeições</span></div>
    <div><b>${brl(tt.combustivel)}</b><span>Combustível${tt.liters ? ' · ' + tt.liters.toFixed(1).replace('.', ',') + ' L' : ''}</span></div>
    <div><b>${brl(tt.outros)}</b><span>Outros</span></div>
  </div>
  ${(() => { const z = settle(t, rs), col = v => v > 0 ? 'var(--danger)' : 'var(--accent)'; return `<div class="card">
    ${z.hasAdv ? `<div class="row"><div class="sp muted">Adiantamento recebido</div><b>${brl(z.adv)}</b></div>` : ''}
    <div class="row" style="margin-top:4px"><div class="sp muted">Gasto até agora</div><b>${brl(z.tt.all)}</b></div>
    ${z.hasAdv ? `<div class="bar" style="margin:8px 0"><i style="width:${Math.min(100, z.tt.all / z.adv * 100)}%;background:${z.saldo < 0 ? 'var(--danger)' : 'var(--accent)'}"></i></div>
    <div class="row"><div class="sp"><b>${z.saldo >= 0 ? 'Saldo restante do adiantamento' : 'Gasto acima do adiantamento'}</b></div><b>${brl(Math.abs(z.saldo))}</b></div>` : ''}
    <div class="row" style="margin-top:4px"><div class="sp muted">Excesso de refeições (limite ${brl(num(getS().mealLimit) || 70)}/pessoa)</div><b style="color:${z.excess > 0 ? 'var(--danger)' : 'inherit'}">${brl(z.excess)}</b></div>
    <div class="row" style="margin-top:10px;border-top:1px solid var(--border);padding-top:10px"><div class="sp"><b>${z.net > 0 ? 'Devolver à empresa' : z.net < 0 ? 'Empresa reembolsa você' : 'Acerto'}</b></div><div class="big" style="color:${col(z.net)}">${brl(Math.abs(z.net))}</div></div>
  </div>`; })()}
  ${rs.length ? `<button class="btn primary" style="width:100%" data-act="report">Relatório para o chefe</button>` : ''}
  ${rs.length ? `<div class="seg" style="margin:14px 0 4px"><button data-act="tab" data-tab="lista" class="${tab === 'lista' ? 'on' : ''}">Notas (${rs.length})</button><button data-act="tab" data-tab="fotos" class="${tab === 'fotos' ? 'on' : ''}">Fotos (${photos.length})</button></div>` : '<div class="empty">Nenhuma nota nesta viagem.<br>Toque em “+ Nota” e tire a foto do cupom.</div>'}
  ${tab === 'fotos' && rs.length ? (photos.length ? `<div class="gal">${photos.map(p => `<figure data-act="viewPhoto" data-id="${p.r.id}" data-k="${p.k}"><img src="${objUrl(p.b)}" alt=""><figcaption><b>${p.k === 'painel' ? 'Painel' : TYPES[p.r.type]}</b> · ${fshort(p.r.date)}${p.r.time ? ' ' + p.r.time : ''}<br>${p.k === 'painel' ? (p.r.km ? p.r.km.toLocaleString('pt-BR') + ' km' : '') : brl(num(p.r.total))}</figcaption></figure>`).join('')}</div>` : '<div class="empty">Nenhuma foto ainda.</div>') : rs.map(r => `
    <div class="card click row" data-act="editReceipt" data-id="${r.id}">
      ${thumbs(r)}
      <div class="sp"><b>${esc(label(r))}</b>
        <div class="muted">${fshort(r.date)}${r.time ? ' ' + r.time : ''} · ${esc(r.place || 'sem nome')}</div>
        ${r.type === 'combustivel' ? `<div class="muted">${r.plate ? esc(r.plate) : 'sem placa'} · ${num(r.km) ? num(r.km).toLocaleString('pt-BR') + ' km' : 'sem KM'}</div>` : ''}
        ${warn(r) ? '<span class="tag warn">data fora da viagem</span> ' : ''}${mealExcess(r) > 0 ? `<span class="tag" style="color:var(--danger);border-color:var(--danger)">excede ${brl(mealExcess(r))} · devolver</span>` : ''}</div>
      <b>${brl(num(r.total))}</b></div>`).join('')}
  <button class="btn primary fab" data-act="newReceipt">+ Nota</button>`;
}

// ---------- viagem: criar/editar ----------
function tripSheet(t) {
  const isNew = !t;
  t = t || { name: '', dest: '', start: todayIso(), end: todayIso(), purpose: '', travelers: [(getS().name || '').split(' ')[0]].filter(Boolean) };
  openSheet(`<h2>${isNew ? 'Nova viagem' : 'Editar viagem'}</h2>
    <label>Nome da viagem</label><input id="t_name" value="${esc(t.name)}" placeholder="Ex.: Ribeirão Preto">
    <label>Destino</label><input id="t_dest" value="${esc(t.dest)}" placeholder="Cidade - UF">
    <div class="g2"><div><label>Ida</label><input type="date" id="t_start" value="${t.start}"></div><div><label>Volta</label><input type="date" id="t_end" value="${t.end}"></div></div>
    <label>Quem viaja (separe por vírgula, inclua você)</label><input id="t_trav" value="${esc((t.travelers || []).join(', '))}" placeholder="Erllon, Mario">
    <label>Adiantamento recebido da empresa (R$)</label><input id="t_adv" inputmode="decimal" value="${t.advance ? String(t.advance).replace('.', ',') : ''}" placeholder="0,00">
    <label>Motivo da viagem (aparece no relatório)</label><textarea id="t_purpose" placeholder="Ex.: Reunião com fornecedor, visita técnica…">${esc(t.purpose)}</textarea>
    <div class="acts">${isNew ? '' : '<button class="btn danger" data-sa="delTrip">Excluir</button>'}<button class="btn" data-sa="close">Cancelar</button><button class="btn primary" data-sa="saveTrip">Salvar</button></div>`);
  sheet.onclick = async e => {
    const a = e.target.closest('[data-sa]')?.dataset.sa; if (!a) return;
    if (a === 'close') return closeSheet();
    if (a === 'delTrip') {
      if (!confirm('Excluir esta viagem e todas as notas dela?')) return;
      for (const r of tripReceipts(t.id)) await remove('receipts', r.id);
      await remove('trips', t.id); await load(); view = { name: 'trips' }; closeSheet(); return render();
    }
    if (a === 'saveTrip') {
      const o = { ...t, id: t.id || uid(), name: $('#t_name').value.trim(), dest: $('#t_dest').value.trim(), start: $('#t_start').value, end: $('#t_end').value, purpose: $('#t_purpose').value.trim(), advance: num($('#t_adv').value), travelers: $('#t_trav').value.split(',').map(x => x.trim()).filter(Boolean) };
      if (!o.name) o.name = o.dest || 'Viagem';
      if (!o.dest) o.dest = o.name;
      if (!o.start || !o.end || o.end < o.start) return alert('Confira as datas de ida e volta.');
      await save('trips', o); await load(); closeSheet(); render();
    }
  };
}

// ---------- imagem e OCR ----------
function loadImg(file) { return new Promise((res, rej) => { const u = URL.createObjectURL(file), i = new Image(); i.onload = () => { URL.revokeObjectURL(u); res(i); }; i.onerror = rej; i.src = u; }); }
async function shrink(file, max = 2000) {
  const img = await loadImg(file);
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.78));
  return { blob, canvas: c };
}
function enhance(c) { // tons de cinza + contraste, ajuda no OCR de cupom térmico
  const o = document.createElement('canvas'); o.width = c.width; o.height = c.height;
  const x = o.getContext('2d'); x.drawImage(c, 0, 0);
  const d = x.getImageData(0, 0, o.width, o.height), p = d.data, hist = new Uint32Array(256);
  for (let i = 0; i < p.length; i += 4) { const g = (p[i] * .299 + p[i + 1] * .587 + p[i + 2] * .114) | 0; p[i] = g; hist[g]++; }
  const n = p.length / 4; let a = 0, lo = 0, hi = 255;
  for (let g = 0; g < 256; g++) { a += hist[g]; if (a > n * .02) { lo = g; break; } }
  a = 0; for (let g = 255; g >= 0; g--) { a += hist[g]; if (a > n * .15) { hi = g; break; } }
  const span = Math.max(40, hi - lo);
  for (let i = 0; i < p.length; i += 4) { const v = Math.max(0, Math.min(255, ((p[i] - lo) * 255 / span) | 0)); p[i] = p[i + 1] = p[i + 2] = v; }
  x.putImageData(d, 0, 0); return o;
}
let worker, onProg = null;
async function getWorker() {
  if (worker) return worker;
  const base = new URL('vendor/', location.href).href;
  worker = await Tesseract.createWorker('por', 1, { workerPath: base + 'worker.min.js', corePath: base, langPath: base + 'lang', logger: m => onProg && onProg(m) });
  await worker.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '4' });
  return worker;
}
// 2ª passada: foto em resolução maior e modo "bloco de texto" — acha hora/data/CNPJ que a 1ª perde (cupom inclinado, letra miúda)
async function ocrDeep(file) {
  const w = await getWorker();
  try { await w.setParameters({ tessedit_pageseg_mode: '6' }); const c = await shrink(file, 2576); const { data } = await w.recognize(enhance(c.canvas)); return data.text || ''; }
  finally { await w.setParameters({ tessedit_pageseg_mode: '4' }); }
}
async function ocr(canvas) { const w = await getWorker(); const { data } = await w.recognize(canvas); return data.text || ''; }

const MONEY = /(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})(?!\d)/g;
const moneyVals = s => [...s.matchAll(MONEY)].map(m => num(m[0]));
function parseReceipt(text) {
  const out = {}; const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const dm = text.match(/(\d{2})[\/.\-](\d{2})[\/.\-](\d{4}|\d{2})(?!\d)/);
  if (dm) { let y = dm[3].length === 2 ? '20' + dm[3] : dm[3]; const mo = +dm[2], d = +dm[1]; if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) out.date = `${y}-${dm[2]}-${dm[1]}`; }
  const tm = text.match(/\d{2}[\/.\-]\d{2}[\/.\-]\d{2,4}\s*[·\-,|]?\s*(?:às\s*)?([01]\d|2[0-3])[:hH]([0-5]\d)(?::[0-5]\d)?(?!\d)/i) || text.match(/(?:^|\D)([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?!\d)/); if (tm) out.time = `${tm[1]}:${tm[2]}`;
  // total: prioriza linhas com "total / valor a pagar"
  let cand = [];
  lines.forEach(l => { if (/total|a pagar|valor pago|vl\.?\s*pago|valor final/i.test(l) && !/desconto|troco|tribut|imposto|aprox/i.test(l)) cand.push(...moneyVals(l)); });
  if (cand.length) out.total = Math.max(...cand);
  else { const all = moneyVals(text).filter(v => v < 5000); if (all.length) out.total = Math.max(...all); }
  const cnpj = text.match(/\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/) || text.match(/CN?PJ\W{0,3}(\d{14})\b/i); if (cnpj) out.cnpj = cnpj[1] || cnpj[0];
  const nameLine = lines.slice(0, 8).find(l => (l.match(/[A-Za-zÀ-ÿ]/g) || []).length >= 5 && !/cnpj|cupom|nota fiscal|danfe|nfc-?e|documento|^\d/i.test(l));
  if (nameLine) out.place = nameLine.replace(/[^A-Za-zÀ-ÿ0-9 .&'\-\/]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  const pl = text.match(/placa\W{0,4}([A-Z]{3}[- ]?\d[A-Z0-9]\d{2})/i) || text.match(/\b([A-Z]{3}-?\d[A-Z]\d{2})\b/);
  if (pl) out.plate = pl[1].toUpperCase().replace(/[^A-Z0-9]/g, '');
  const kmm = text.match(/(?:\bkm\b|od[oô]metro|hod[oô]metro|quilometragem)\W{0,4}(\d{1,3}(?:[.,]\d{3})+|\d{3,7})(?![\d,]*\d{2}\b[,.]\d)/i);
  if (kmm) { const k = parseInt(kmm[1].replace(/[.,]/g, ''), 10); if (k >= 100 && k < 2000000) out.km = k; }
  const fuel = text.match(/gasolina\s*(aditivada|comum)?|etanol|[aá]lcool|diesel\s*(s-?10|comum)?|\bgnv\b/i);
  if (fuel) {
    out.type = 'combustivel';
    const f = fuel[0].toLowerCase();
    out.fuel = /aditiv/.test(f) ? 'Gasolina aditivada' : /gasolina/.test(f) ? 'Gasolina comum' : /etanol|alcool|álcool/.test(f) ? 'Etanol' : /gnv/.test(f) ? 'GNV' : /s-?10/.test(f) ? 'Diesel S10' : 'Diesel comum';
    const lm = text.match(/(\d{1,3}[.,]\d{2,3})\s*(?:l\b|lt\b|litros?)/i) || text.match(/(?:qtd|quant\w*|volume)\D{0,12}(\d{1,3}[.,]\d{2,3})/i);
    if (lm) out.liters = num(lm[1].replace(/\.(?=\d{3}$)/, ',').replace('.', ','));
    const pm = text.match(/(?:pre[cç]o|valor)\s*(?:unit\w*|\/\s*l|por\s*l)\D{0,10}(\d[.,]\d{2,3})/i) || text.match(/(\d[.,]\d{2,3})\s*\/\s*l/i);
    if (pm) out.priceL = num(pm[1]);
    if (out.total && out.liters && !out.priceL) out.priceL = +(out.total / out.liters).toFixed(3);
  } else out.type = 'refeicao';
  return out;
}
const mealByTime = t => { if (!t) return ''; const h = +t.slice(0, 2) + (+t.slice(3, 5)) / 60; return h < 5 ? 'Jantar' : h < 10.5 ? 'Café da manhã' : h < 16.5 ? 'Almoço' : 'Jantar'; }; // até 10:30 café, 10:30–16:30 almoço, depois jantar

// ---------- combustível: só compõe o relatório do adiantamento (sem cálculo de média) ----------
const fN = (n, d = 2) => (+n).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const fuelDesc = r => (r.desc && r.desc.trim()) || `Abastecimento ${r.fuel || 'combustível'}${num(r.liters) ? ' ' + fN(num(r.liters), 3) + ' L' : ''}${r.plate ? ' - Placa ' + r.plate : ''}${num(r.km) ? ' - KM ' + num(r.km).toLocaleString('pt-BR') : ''}`;

// ---------- leitura por IA (mesma função ler-foto do Média Flex / Contas) ----------
const toB64 = b => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(String(f.result).split(',')[1]); f.onerror = () => rej(new Error('falha ao ler a foto')); f.readAsDataURL(b); });
async function prepAi(blob) {
  const img = await loadImg(blob), w = img.naturalWidth, h = img.naturalHeight;
  for (const [lado, q] of [[1280, .8], [1024, .7], [800, .6]]) {
    const sc = Math.min(1, lado / Math.max(w, h)), c = document.createElement('canvas'); c.width = Math.round(w * sc); c.height = Math.round(h * sc);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const b = await new Promise(r => c.toBlob(r, 'image/jpeg', q)); c.width = c.height = 0;
    if (b && b.size <= 900 * 1024) return b;
  }
  throw new Error('foto grande demais');
}
async function lerFoto(tipo, blob, extra = {}) {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 45000);
  try {
    const b = await prepAi(blob), imagem = await toB64(b);
    const { data: { session: s } } = await sb.auth.getSession();
    const r = await fetch(CFG.supabaseUrl + '/functions/v1/ler-foto', { method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey, Authorization: 'Bearer ' + (s?.access_token || '') }, body: JSON.stringify({ tipo, imagem, mime: 'image/jpeg', ...extra }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { erro: r.status === 401 ? 'sessão expirou, entre de novo em Ajustes' : /limite/.test(j.erro || '') ? 'limite grátis da IA, aguarde 1 min' : (j.erro || 'erro ' + r.status) };
    return j;
  } catch (e) { return { erro: e.name === 'AbortError' ? 'demorou demais' : 'sem conexão com a IA' }; }
  finally { clearTimeout(timer); }
}
function mergeAi(o, a) {
  if (!a || a.erro) return a?.erro || null;
  if (a.estabelecimento) o.place = String(a.estabelecimento);
  const c = String(a.cnpj || '').replace(/\D/g, ''); if (c.length === 14) o.cnpj = c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  if (num(a.valorTotal) > 0) o.total = num(a.valorTotal);
  if (/^\d{4}-\d{2}-\d{2}$/.test(a.data || '')) o.date = a.data;
  const fuelish = a.categoria === 'combustivel' || num(a.litros) > 0;
  if (fuelish) {
    o.type = 'combustivel'; if (num(a.litros) > 0) o.liters = num(a.litros);
    const guess = { gasolina: 'Gasolina comum', etanol: 'Etanol', diesel: 'Diesel S10', gnv: 'GNV' }[a.combustivel];
    if (guess && (!o.fuel || (a.combustivel === 'etanol') !== (o.fuel === 'Etanol'))) o.fuel = guess;
    if (o.total && o.liters) o.priceL = +(o.total / o.liters).toFixed(3);
  } else if (['restaurante', 'lanche', 'padaria', 'mercado'].includes(a.categoria)) o.type = 'refeicao';
  else if (a.categoria && a.categoria !== 'outros') o.type = 'outros';
  return null;
}

// ---------- nota: criar/editar ----------
const pickFile = () => new Promise(res => { const f = $('#file'); f.value = ''; f.onchange = () => res(f.files[0] || null); f.click(); });

async function receiptSheet(tripId, rid, file) {
  const S = getS(), trip = trips.find(t => t.id === tripId), trav = trip.travelers || [];
  let r = rid ? { ...(await dbGet('receipts', rid)) } : { id: uid(), tripId, type: 'refeicao', date: (todayIso() >= trip.start && todayIso() <= trip.end) ? todayIso() : trip.start, time: '', meal: '', people: trav.length || 1, who: trav.slice(), extra: 0, names: '', place: '', cnpj: '', total: '', notes: '', fuel: 'Gasolina comum', liters: '', priceL: '', km: '', plate: S.plate, desc: '', sub: 'Pedágio', photo: null, panel: null };
  let ocrCanvas = null, descTouched = !!r.desc;
  if (file) { const s = await shrink(file); r.photo = s.blob; r.photoNew = true; ocrCanvas = s.canvas; }
  const isNew = !rid, imgSrc = b => b ? `src="${objUrl(b)}"` : 'hidden';
  openSheet(`<h2>${isNew ? 'Nova nota' : 'Editar nota'}</h2>
    <div class="tiles">
      <div class="tile"><b>Nota fiscal</b><img id="img_nota" class="timg" ${imgSrc(r.photo)} alt=""><div class="tst" id="st_nota"></div>
        <button class="btn" data-sa="pickNota">${r.photo ? 'Trocar foto' : '📷 Foto da nota'}</button>${r.photo ? '<button class="btn" data-sa="reocr" style="margin-top:6px">Reler nota</button>' : ''}</div>
      <div class="tile" id="tile_painel"><b>Painel (KM)</b><img id="img_painel" class="timg" ${imgSrc(r.panel)} alt=""><div class="tst" id="st_painel"></div>
        <button class="btn" data-sa="pickPainel">${r.panel ? 'Trocar foto' : '📷 Foto do painel'}</button></div>
    </div>
    <div class="status" id="r_status" style="display:none"></div>
    <label>Tipo</label>
    <div class="seg" id="r_type">${Object.entries(TYPES).map(([k, v]) => `<button type="button" data-t="${k}" class="${r.type === k ? 'on' : ''}">${v}</button>`).join('')}</div>
    <div class="g2"><div><label>Data</label><input type="date" id="r_date" value="${r.date}"></div><div><label>Hora</label><input type="time" id="r_time" value="${r.time || ''}"></div></div>
    <label id="l_place">Estabelecimento</label><input id="r_place" value="${esc(r.place)}">
    <label>CNPJ do estabelecimento (opcional)</label><input id="r_cnpj" inputmode="numeric" value="${esc(r.cnpj || '')}" placeholder="00.000.000/0000-00">
    <label>Valor total (R$)</label><input id="r_total" inputmode="decimal" value="${r.total === '' ? '' : String(r.total).replace('.', ',')}" placeholder="0,00">
    <div id="b_refeicao">
      <label>Refeição</label><select id="r_meal">${MEALS.map(m => `<option ${r.meal === m ? 'selected' : ''}>${m}</option>`).join('')}</select>
      ${trav.length ? `<label>Quem participou</label><div class="chips" id="r_who">${trav.map(n => `<label class="chk"><input type="checkbox" value="${esc(n)}" ${(r.who || trav).includes(n) ? 'checked' : ''}> ${esc(n)}</label>`).join('')}</div>` : ''}
      <div class="g2"><div><label>${trav.length ? 'Convidados / outras pessoas' : 'Quantas pessoas'}</label><input id="r_extra" type="number" min="0" inputmode="numeric" value="${trav.length ? (r.extra || 0) : (r.people || 1)}"></div>
      <div><label>Total de pessoas</label><input id="r_people" readonly value="${r.people || 1}"></div></div>
      <div class="muted" id="r_pp" style="margin-top:6px"></div>
      <label>${trav.length ? 'Nome dos convidados (opcional)' : 'Quem estava junto (opcional)'}</label><input id="r_names" value="${esc(r.guests ?? (trav.length ? '' : r.names))}" placeholder="Nomes / cargo / empresa">
    </div>
    <div id="b_combustivel">
      <div class="g2"><div><label>Combustível</label><select id="r_fuel">${FUELS.map(m => `<option ${r.fuel === m ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
      <div><label>Placa</label><input id="r_plate" value="${esc(r.plate)}" placeholder="ABC1D23"></div></div>
      <div class="g2"><div><label>Litros</label><input id="r_liters" inputmode="decimal" value="${r.liters === '' ? '' : String(r.liters).replace('.', ',')}"></div>
      <div><label>Preço por litro</label><input id="r_priceL" inputmode="decimal" value="${r.priceL === '' ? '' : String(r.priceL).replace('.', ',')}"></div></div>
      <label>KM do painel</label><input id="r_km" inputmode="numeric" value="${r.km ?? ''}" placeholder="Ex.: 84210">
      <label>Descrição (vai no relatório: placa e KM)</label><textarea id="r_desc"></textarea>
    </div>
    <div id="b_outros"><label>Categoria</label><select id="r_sub">${SUBS.map(m => `<option ${r.sub === m ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
    <label>Observações (opcional)</label><textarea id="r_notes">${esc(r.notes)}</textarea>
    <div class="acts">${isNew ? '' : '<button class="btn danger" data-sa="del">Excluir</button>'}<button class="btn" data-sa="close">Cancelar</button><button class="btn primary" data-sa="save">Salvar</button></div>`);

  const $v = id => $('#' + id);
  const stTile = (k, msg, cls) => { const e = $v('st_' + k); e.textContent = msg || ''; e.className = 'tst ' + (cls || ''); };
  const status = (msg, pct) => { const s = $v('r_status'); s.style.display = msg ? 'block' : 'none'; s.innerHTML = msg ? esc(msg) + (pct != null ? `<div class="bar"><i style="width:${Math.round(pct * 100)}%"></i></div>` : '') : ''; };
  const people = () => { const ex = Math.max(0, num($v('r_extra').value)), ch = document.querySelectorAll('#r_who input:checked').length; return Math.max(1, trav.length ? ch + ex : ex); };
  const autoDesc = () => fuelDesc({ fuel: $v('r_fuel').value, liters: num($v('r_liters').value) || '', plate: $v('r_plate').value.trim().toUpperCase(), km: num($v('r_km').value) || '' });
  const pp = () => {
    $v('r_people').value = people();
    const n = Math.max(1, num($v('r_people').value)), v = num($v('r_total').value), lim = num(getS().mealLimit) || 70, ex = Math.max(0, Math.round((v - lim * n) * 100) / 100);
    const el = $v('r_pp'); if (r.type === 'refeicao' && v) el.innerHTML = `${brl(v / n)} por pessoa · limite ${brl(lim)}/pessoa (${brl(lim * n)})` + (ex > 0 ? `<div style="color:var(--danger);font-weight:700;margin-top:4px">Excede em ${brl(ex)} → devolver à empresa</div>` : '<div style="color:var(--accent)">Dentro do limite</div>'); else el.innerHTML = '';
    if (r.type === 'combustivel') {
      if (!descTouched) $v('r_desc').value = autoDesc();
    }
  };
  const setType = t => {
    r.type = t;
    document.querySelectorAll('#r_type button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
    ['refeicao', 'combustivel', 'outros'].forEach(k => $v('b_' + k).style.display = k === t ? '' : 'none');
    $v('tile_painel').style.display = t === 'combustivel' ? '' : 'none';
    $v('l_place').textContent = t === 'combustivel' ? 'Posto' : t === 'refeicao' ? 'Restaurante / estabelecimento' : 'Descrição / local';
    pp();
  };
  const fill = o => {
    if (o.type) setType(o.type);
    if (o.date) $v('r_date').value = o.date;
    if (o.time) { $v('r_time').value = o.time; if (!$v('r_meal').dataset.touched) $v('r_meal').value = mealByTime(o.time); }
    if (o.place) $v('r_place').value = o.place;
    if (o.cnpj) $v('r_cnpj').value = o.cnpj;
    if (o.total) $v('r_total').value = String(o.total.toFixed(2)).replace('.', ',');
    if (o.fuel) $v('r_fuel').value = o.fuel;
    if (o.liters) $v('r_liters').value = String(o.liters).replace('.', ',');
    if (o.priceL) $v('r_priceL').value = String(o.priceL).replace('.', ',');
    if (o.plate) $v('r_plate').value = o.plate; else if (!$v('r_plate').value && S.plate) $v('r_plate').value = S.plate;
    if (o.km && !$v('r_km').dataset.painel) $v('r_km').value = o.km;
    pp();
  };
  const lastKm = () => Math.max(...receipts.filter(x => x.tripId === tripId && x.id !== r.id).map(x => num(x.km)), 0) || undefined;

  const readNota = async () => {
    if (!ocrCanvas && r.photo) ocrCanvas = (await shrink(r.photo)).canvas;
    if (!ocrCanvas) return;
    const ai = aiOn();
    stTile('nota', ai ? 'lendo (IA + aparelho)…' : 'lendo no aparelho…', 'busy'); status(ai ? 'Lendo a nota…' : 'Lendo a nota no aparelho… (na 1ª vez baixa o idioma)', 0);
    onProg = m => { if (m.status === 'recognizing text') status(ai ? 'Lendo a nota…' : 'Lendo a nota no aparelho…', m.progress); };
    const tess = ocr(enhance(ocrCanvas)).then(async t => {
      let o = parseReceipt(t);
      if ((!o.time || !o.date || !o.cnpj) && r.photo) { try { const t2 = await ocrDeep(r.photo), o2 = parseReceipt(t2); t += '\n' + t2; for (const k of ['time', 'date', 'cnpj']) if (!o[k] && o2[k]) o[k] = o2[k]; } catch (_) {} }
      r.ocrText = t; return o;
    }).catch(() => ({}));
    const aiP = ai ? lerFoto('conta', r.photo) : Promise.resolve(null);
    const [o, a] = await Promise.all([tess, aiP]); onProg = null;
    const aiErr = mergeAi(o, a);
    fill(o);
    const got = ['date', 'time', 'total', 'place'].filter(k => o[k]).length;
    const semHora = !o.time && (o.type || 'refeicao') === 'refeicao' ? ' Não consegui ler a HORA: digite a hora da nota para classificar café/almoço/jantar.' : '';
    status((aiErr ? `IA indisponível (${aiErr}). Usei só a leitura do aparelho; confira os campos.` : got >= 3 ? 'Pronto! Confira os campos e ajuste o que precisar.' : 'Li só uma parte. Complete os campos que faltam.') + semHora);
    stTile('nota', o.total ? 'lida ✓' : 'confira os campos', o.total ? 'ok' : 'err');
    if (o.type === 'combustivel') { if (!r.panel) stTile('painel', 'tire a foto do painel para ler o KM', ''); if (o.plate || o.km) status(($v('r_status').textContent || '') + ` Da nota: ${o.plate ? 'placa ' + o.plate : ''}${o.plate && o.km ? ', ' : ''}${o.km ? 'KM ' + o.km : ''}.`); }
  };
  const readPainel = async () => {
    if (!r.panel) return;
    if (!aiOn()) { stTile('painel', 'entre em Ajustes para ler sozinho; digite o KM', 'err'); $v('r_km').focus(); return; }
    stTile('painel', 'lendo o KM…', 'busy');
    const a = await lerFoto('painel', r.panel, { ultimoKm: lastKm() });
    if (a.erro) return stTile('painel', a.erro, 'err');
    const km = Math.round(num(a.km));
    if (!km) return stTile('painel', 'KM não encontrado, digite', 'err');
    const nk = num($v('r_km').value); $v('r_km').value = km; $v('r_km').dataset.painel = '1';
    const prev = lastKm();
    stTile('painel', `${km.toLocaleString('pt-BR')} km${a.confianca === 'baixa' ? ' · confira' : ''}${prev && km < prev ? ' · menor que o anterior!' : nk && Math.abs(nk - km) > 50 ? ` · a nota dizia ${nk}` : ''}`, a.confianca === 'baixa' || (prev && km < prev) ? 'err' : 'ok');
    pp();
  };
  const setPhoto = async (kind, f) => {
    if (!f) return; const s = await shrink(f);
    if (kind === 'nota') { r.photo = s.blob; r.photoNew = true; ocrCanvas = s.canvas; } else { r.panel = s.blob; r.panelNew = true; }
    const im = $v('img_' + (kind === 'nota' ? 'nota' : 'painel')); im.src = objUrl(s.blob); im.hidden = false;
    kind === 'nota' ? readNota() : readPainel();
  };

  setType(r.type);
  if (r.type === 'combustivel') $v('r_desc').value = r.desc || autoDesc();
  $v('r_type').onclick = e => { const b = e.target.closest('button'); if (b) setType(b.dataset.t); };
  $v('r_meal').onchange = () => $v('r_meal').dataset.touched = '1';
  $v('r_desc').oninput = () => { descTouched = true; };
  ['r_extra', 'r_total', 'r_liters', 'r_km', 'r_plate', 'r_priceL', 'r_date', 'r_time'].forEach(id => $v(id).oninput = pp);
  $v('r_fuel').onchange = pp;
  document.querySelectorAll('#r_who input').forEach(i => i.onchange = pp);
  const calc = () => { const t = num($v('r_total').value), l = num($v('r_liters').value); if (t && l && !$v('r_priceL').value) $v('r_priceL').value = (t / l).toFixed(3).replace('.', ','); pp(); };
  $v('r_liters').onblur = calc; $v('r_total').onblur = calc;
  if (isNew && !r.meal) $v('r_meal').value = '';
  if (r.meal) $v('r_meal').value = r.meal;

  sheet.onclick = async e => {
    const a = e.target.closest('[data-sa]')?.dataset.sa; if (!a) return;
    if (a === 'close') return closeSheet();
    if (a === 'pickNota') return setPhoto('nota', await pickFile());
    if (a === 'pickPainel') return setPhoto('painel', await pickFile());
    if (a === 'reocr') return readNota();
    if (a === 'del') { if (!confirm('Excluir esta nota?')) return; await remove('receipts', r.id); await load(); closeSheet(); return render(); }
    if (a === 'save') {
      const total = num($v('r_total').value);
      if (!total) return alert('Informe o valor total da nota.');
      if (!$v('r_date').value) return alert('Informe a data.');
      if (r.type === 'refeicao' && !$v('r_time').value && !confirm('Sem a HORA a refeição não é classificada (café/almoço/jantar). Salvar assim mesmo?')) return;
      if (r.type === 'combustivel' && (!$v('r_plate').value.trim() || !num($v('r_km').value)) && !confirm('Falta a placa ou o KM do painel. Salvar assim mesmo?')) return;
      Object.assign(r, { date: $v('r_date').value, time: $v('r_time').value, place: $v('r_place').value.trim(), cnpj: $v('r_cnpj').value.trim(), total, notes: $v('r_notes').value.trim() });
      if (r.type === 'refeicao') Object.assign(r, { meal: $v('r_meal').value || mealByTime(r.time) || 'Refeição', people: people(), who: [...document.querySelectorAll('#r_who input:checked')].map(i => i.value), extra: trav.length ? Math.max(0, num($v('r_extra').value)) : 0, guests: $v('r_names').value.trim(), names: [...[...document.querySelectorAll('#r_who input:checked')].map(i => i.value), ...($v('r_names').value.trim() ? [$v('r_names').value.trim()] : [])].join(', ') });
      if (r.type === 'combustivel') {
        Object.assign(r, { fuel: $v('r_fuel').value, plate: $v('r_plate').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''), liters: num($v('r_liters').value), priceL: num($v('r_priceL').value), km: num($v('r_km').value) || '', desc: descTouched ? $v('r_desc').value.trim() : '' });
        if (r.plate && !S.plate) setS({ ...S, plate: r.plate });
      }
      if (r.type === 'outros') r.sub = $v('r_sub').value;
      await save('receipts', r); await load(); closeSheet(); render();
    }
  };
  if (file) readNota(); else if (r.panel && false) readPainel();
}

// ---------- relatório ----------
function summaryText(t, rs, S) {
  const tt = totals(rs), L = [];
  L.push(`Viagem: ${t.dest || t.name}  (${fdate(t.start)} a ${fdate(t.end)})`);
  if ((t.travelers || []).length) L.push(`Viajantes: ${t.travelers.join(', ')}`);
  if (t.purpose) L.push(`Motivo: ${t.purpose}`);
  L.push('');
  const ref = rs.filter(r => r.type === 'refeicao');
  if (ref.length) { L.push(`REFEIÇÕES — ${brl(tt.refeicao)}`); ref.forEach(r => L.push(`  ${fshort(r.date)} ${r.time || '--:--'}  ${r.meal || 'Refeição'}, ${r.people || 1} pessoa(s), ${r.place || '-'}: ${brl(num(r.total))}${mealExcess(r) > 0 ? ` (excede ${brl(mealExcess(r))})` : ''}`)); L.push(''); }
  const fu = rs.filter(r => r.type === 'combustivel');
  if (fu.length) { L.push(`COMBUSTÍVEL — ${brl(tt.combustivel)} (${tt.liters.toFixed(2).replace('.', ',')} L)`); fu.forEach(r => L.push(`  ${fshort(r.date)} ${r.place || '-'}, ${r.fuel}${num(r.liters) ? ', ' + String(r.liters).replace('.', ',') + ' L' : ''}${r.km ? ', ' + r.km + ' km' : ''}: ${brl(num(r.total))}`)); L.push(''); }
  const ou = rs.filter(r => r.type === 'outros');
  if (ou.length) { L.push(`OUTROS — ${brl(tt.outros)}`); ou.forEach(r => L.push(`  ${fshort(r.date)} ${r.sub}${r.place ? ' - ' + r.place : ''}: ${brl(num(r.total))}`)); L.push(''); }
  const z = settle(t, rs);
  L.push(`TOTAL GASTO: ${brl(tt.all)}`);
  if (z.hasAdv) { L.push(`Adiantamento recebido: ${brl(z.adv)}`); L.push(`${z.saldo >= 0 ? 'Saldo restante do adiantamento' : 'Gasto acima do adiantamento'}: ${brl(Math.abs(z.saldo))}`); }
  L.push(`Excesso de refeições (limite ${brl(num(S.mealLimit) || 70)}/pessoa, a devolver): ${brl(z.excess)}`);
  L.push(z.net > 0 ? `TOTAL A DEVOLVER À EMPRESA: ${brl(z.net)}` : z.net < 0 ? `TOTAL A REEMBOLSAR AO COLABORADOR: ${brl(-z.net)}` : 'Sem diferenças a acertar.');
  return L.join('\n');
}
let lastPdf = null;
function reportSheet(t) {
  const S = getS(), rs = tripReceipts(t.id), tt = totals(rs);
  lastPdf = null;
  const subj = `Reembolso de viagem - ${t.dest || t.name} (${fdate(t.start)} a ${fdate(t.end)}) - ${S.name}`;
  const body = `${S.bossName ? 'Prezado(a) ' + S.bossName + ',' : 'Prezado(a),'}\n\nSegue o relatório de despesas da viagem para aprovação (PDF com as notas fiscais em anexo).\n\n${summaryText(t, rs, S)}\n\nAtenciosamente,\n${S.name}${S.dept ? '\n' + S.dept : ''}`;
  openSheet(`<h2>Relatório · ${esc(t.name)}</h2>
    <div class="card row"><div class="sp muted">Total (${rs.length} notas)</div><div class="big">${brl(tt.all)}</div></div>
    ${S.bossEmail ? `<div class="muted">Para: ${esc(S.bossEmail)}${S.cc ? ' · Cc: ' + esc(S.cc) : ''}</div>` : '<div class="status">Cadastre o e-mail do chefe em ⚙︎ Ajustes para preencher o destinatário automaticamente.</div>'}
    <h3 class="sec">Texto do e-mail</h3><pre class="mail">${esc(body)}</pre>
    <div class="status" id="p_status" style="display:none"></div>
    <div class="acts"><button class="btn primary" data-sa="pdf">1. Gerar PDF com as fotos</button></div>
    <div class="acts"><button class="btn" data-sa="share" disabled>2. Compartilhar PDF</button><button class="btn" data-sa="dl" disabled>Baixar PDF</button></div>
    <div class="acts"><button class="btn primary" data-sa="eml" disabled>Rascunho para o Outlook (.eml)</button></div>
    <div class="acts"><button class="btn" data-sa="mail">Abrir e-mail (texto)</button><button class="btn" data-sa="sent">Marcar como enviado</button></div>
    <div class="muted" style="margin-top:10px">Dica: no iPhone, “Compartilhar PDF” → Mail anexa o arquivo e já copia o e-mail do chefe: é só colar no campo Para (o iOS não deixa o app preencher o destinatário junto com o anexo). “Abrir e-mail” já preenche destinatário e texto, mas sem anexo.</div>
    <div class="acts"><button class="btn" data-sa="close">Fechar</button></div>`);
  const st = m => { const s = $('#p_status'); s.style.display = m ? 'block' : 'none'; s.textContent = m || ''; };
  const fname = `Reembolso ${t.name} ${t.start}.pdf`.replace(/[^\w .\-À-ÿ]/g, '');
  sheet.onclick = async e => {
    const a = e.target.closest('[data-sa]')?.dataset.sa; if (!a) return;
    if (a === 'close') return closeSheet();
    if (a === 'pdf') {
      st('Gerando PDF…');
      try { lastPdf = await buildPdf(t, rs, S); st(`PDF pronto (${(lastPdf.size / 1024 / 1024).toFixed(1)} MB).`); sheet.querySelectorAll('[data-sa=share],[data-sa=dl],[data-sa=eml]').forEach(b => b.disabled = false); }
      catch (err) { st('Erro ao gerar o PDF: ' + err.message); console.error(err); }
    }
    if (a === 'eml' && lastPdf) {
      const b64 = async blob => { const u = await blobToDataUrl(blob); return u.slice(u.indexOf(',') + 1).replace(/(.{76})/g, '$1\r\n'); };
      const enc = str => '=?UTF-8?B?' + btoa(unescape(encodeURIComponent(str))) + '?=';
      const bd = '----=_reemb_' + Date.now();
      const eml = [
        'X-Unsent: 1', 'MIME-Version: 1.0',
        'To: ' + (S.bossEmail || '').replace(/\s*;\s*/g, ', '), S.cc ? 'Cc: ' + S.cc.replace(/\s*;\s*/g, ', ') : null,
        'Subject: ' + enc(subj), `Content-Type: multipart/mixed; boundary="${bd}"`, '',
        '--' + bd, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
        btoa(unescape(encodeURIComponent(body))).replace(/(.{76})/g, '$1\r\n'), '',
        '--' + bd, `Content-Type: application/pdf; name="${enc(fname)}"`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${enc(fname)}"`, '',
        await b64(lastPdf), '', '--' + bd + '--', ''
      ].filter(x => x !== null).join('\r\n');
      const x = document.createElement('a'); x.href = URL.createObjectURL(new Blob([eml], { type: 'message/rfc822' })); x.download = fname.replace(/\.pdf$/i, '') + '.eml'; document.body.appendChild(x); x.click(); x.remove();
      st('Rascunho baixado: abra o arquivo .eml (clique duplo) e o Outlook abre com Para, Cc, texto e PDF anexado.');
    }
    if (a === 'dl' && lastPdf) { const x = document.createElement('a'); x.href = URL.createObjectURL(lastPdf); x.download = fname; document.body.appendChild(x); x.click(); x.remove(); }
    if (a === 'share' && lastPdf) {
      const f = new File([lastPdf], fname, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [f] })) { try { if (S.bossEmail && navigator.clipboard) { try { await navigator.clipboard.writeText(S.bossEmail + (S.cc ? '; ' + S.cc : '')); st('E-mail do chefe copiado: no Mail, cole no campo Para.'); } catch (_) {} } await navigator.share({ files: [f], title: subj, text: body }); } catch (err) { if (err.name !== 'AbortError') st('Não foi possível compartilhar: ' + err.message); } }
      else st('Este navegador não compartilha arquivos. Use “Baixar PDF” e anexe no e-mail.');
    }
    if (a === 'mail') {
      const q = `subject=${encodeURIComponent(subj)}&body=${encodeURIComponent(body)}${S.cc ? '&cc=' + encodeURIComponent(S.cc) : ''}`;
      location.href = `mailto:${encodeURIComponent(S.bossEmail || '')}?${q}`;
    }
    if (a === 'sent') { t.sentAt = todayIso(); await save('trips', t); await load(); st('Marcado como enviado.'); render(); }
  };
}

async function blobToDataUrl(b) { return new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); }); }
async function buildPdf(t, rs, S) {
  const { jsPDF } = window.jspdf, doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = 210, M = 14, CW = W - 2 * M; let y = M;
  const text = (s, x, yy, o = {}) => doc.text(Array.isArray(s) ? s.map(String) : String(s), x, yy, o);
  const need = h => { if (y + h > 280) { doc.addPage(); y = M; } };
  const clean = v => String(v ?? '').replace(/[^\x20-\x7EÀ-ÿ\n]/g, ' ').replace(/[ \t]+/g, ' ').trim();
  const wd = iso => new Date(iso + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '');
  const z = settle(t, rs), tt = z.tt;
  const days = Math.round((new Date(t.end) - new Date(t.start)) / 86400000) + 1;

  // ----- cabeçalho -----
  doc.setFont('helvetica', 'bold'); doc.setFontSize(16); text('Relatório de reembolso de despesas de viagem', M, y + 5);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(110); text('Documento para conferência e aprovação do gestor', M, y + 10.5); doc.setTextColor(0); y += 17;
  doc.setFontSize(10);
  const kv = (k, v) => { if (!v) return; need(6); doc.setFont('helvetica', 'bold'); text(k + ':', M, y); doc.setFont('helvetica', 'normal'); const ls = doc.splitTextToSize(clean(v), CW - 38); text(ls, M + 38, y); y += 5.2 * ls.length; };
  kv('Colaborador', S.name + (S.matricula ? '  (matrícula ' + S.matricula + ')' : '')); kv('Setor / cargo', S.dept); kv('Centro de custo', S.costCenter);
  kv('Destino', t.dest || t.name); kv('Período', `${fdate(t.start)} a ${fdate(t.end)}  (${days} dia${days > 1 ? 's' : ''})`);
  kv('Viajantes', (t.travelers || []).join(', ')); kv('Motivo da viagem', t.purpose);
  kv('Veículo (placa)', [...new Set(rs.filter(r => r.type === 'combustivel' && r.plate).map(r => r.plate))].join(', '));
  kv('Emitido em', fdate(todayIso())); y += 2;

  // ----- tabela genérica -----
  const table = (title, cols, rows, totalLabel, totalValue) => {
    need(26); doc.setFont('helvetica', 'bold'); doc.setFontSize(11); text(title, M, y); y += 2.5;
    const head = () => { doc.setFillColor(230, 236, 242); doc.rect(M, y, CW, 6.5, 'F'); doc.setFontSize(8.5); doc.setFont('helvetica', 'bold'); let x = M; cols.forEach(c => { c.a === 'r' ? text(c.h, x + c.w - 1.5, y + 4.4, { align: 'right' }) : text(c.h, x + 1.5, y + 4.4); x += c.w; }); y += 6.5; };
    head(); doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
    rows.forEach(r => {
      const cells = cols.map(c => doc.splitTextToSize(clean(c.v(r)), c.w - 3).slice(0, 4)); const h = Math.max(...cells.map(c => c.length)) * 3.8 + 2.6;
      if (y + h > 280) { doc.addPage(); y = M; head(); doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); }
      let x = M; cols.forEach((c, i) => { cells[i].forEach((ln, k) => { c.a === 'r' ? text(ln, x + c.w - 1.5, y + 4 + k * 3.8, { align: 'right' }) : text(ln, x + 1.5, y + 4 + k * 3.8); }); x += c.w; });
      doc.setDrawColor(220); doc.line(M, y + h, M + CW, y + h); y += h;
    });
    if (totalLabel) { need(8); doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); text(totalLabel, M + CW - 42, y + 5, { align: 'right' }); text(totalValue, M + CW - 1.5, y + 5, { align: 'right' }); y += 11; } else y += 6;
  };

  // ----- resumo financeiro -----
  const lines = [['Refeições', brl(tt.refeicao)], ['Combustível' + (tt.liters ? ` (${tt.liters.toFixed(2).replace('.', ',')} L)` : ''), brl(tt.combustivel)], ['Outras despesas', brl(tt.outros)], ['TOTAL GASTO', brl(tt.all), 1]];
  if (z.hasAdv) lines.push(['Adiantamento recebido da empresa', brl(z.adv)], [z.saldo >= 0 ? 'Saldo restante do adiantamento' : 'Gasto acima do adiantamento', brl(Math.abs(z.saldo))]);
  lines.push([`Excesso de refeições (limite ${brl(num(S.mealLimit) || 70)} por pessoa) - a devolver`, brl(z.excess)]);
  lines.push([z.net > 0 ? 'TOTAL A DEVOLVER À EMPRESA' : z.net < 0 ? 'TOTAL A REEMBOLSAR AO COLABORADOR' : 'SEM DIFERENÇA A ACERTAR', brl(Math.abs(z.net)), 2]);
  need(lines.length * 7 + 16); doc.setFont('helvetica', 'bold'); doc.setFontSize(11); text('Resumo financeiro', M, y); y += 3;
  doc.setFillColor(236, 247, 240); doc.rect(M, y, CW, lines.length * 7 + 2, 'F');
  lines.forEach((l, i) => { doc.setFont('helvetica', l[2] ? 'bold' : 'normal'); doc.setFontSize(l[2] === 2 ? 11.5 : 10); text(l[0], M + 3, y + 6 + i * 7); text(l[1], M + CW - 3, y + 6 + i * 7, { align: 'right' }); });
  y += lines.length * 7 + 9;

  // ----- resumo por dia -----
  const byDay = {}; rs.forEach(r => { (byDay[r.date] = byDay[r.date] || []).push(r); });
  const dayRows = Object.keys(byDay).sort().map(d => ({ d, ...totals(byDay[d]) }));
  table('Resumo por dia', [{ h: 'Data', w: 50, v: r => `${fdate(r.d)} (${wd(r.d)})` }, { h: 'Refeições', w: 33, a: 'r', v: r => brl(r.refeicao) }, { h: 'Combustível', w: 33, a: 'r', v: r => brl(r.combustivel) }, { h: 'Outros', w: 33, a: 'r', v: r => brl(r.outros) }, { h: 'Total do dia', w: 33, a: 'r', v: r => brl(r.all) }], dayRows, 'Total geral', brl(tt.all));

  // ----- detalhamento -----
  const place = r => (r.place || '-') + (r.cnpj ? '\nCNPJ ' + r.cnpj : '');
  const ref = rs.filter(r => r.type === 'refeicao');
  if (ref.length) table('Refeições - detalhamento', [
    { h: 'Data', w: 20, v: r => fdate(r.date) }, { h: 'Hora', w: 13, v: r => r.time || '' }, { h: 'Refeição', w: 20, v: r => r.meal || '' }, { h: 'Estabelecimento', w: 42, v: place },
    { h: 'Pess.', w: 10, a: 'r', v: r => r.people || 1 }, { h: 'Participantes', w: 24, v: r => r.names || '' }, { h: 'Valor', w: 23, a: 'r', v: r => brl(num(r.total)) },
    { h: 'A devolver', w: 30, a: 'r', v: r => mealExcess(r) > 0 ? brl(mealExcess(r)) + '\n(limite ' + brl((num(S.mealLimit) || 70) * Math.max(1, num(r.people))) + ')' : '-' }], ref, 'Total refeições', brl(tt.refeicao));
  const fu = rs.filter(r => r.type === 'combustivel');
  if (fu.length) {
    table('Combustível - detalhamento', [
      { h: 'Data', w: 20, v: r => fdate(r.date) + (r.time ? '\n' + r.time : '') }, { h: 'Posto', w: 34, v: place }, { h: 'Descrição', w: 44, v: fuelDesc },
      { h: 'Placa', w: 18, v: r => r.plate || '' }, { h: 'KM', w: 18, a: 'r', v: r => num(r.km) ? num(r.km).toLocaleString('pt-BR') : '' }, { h: 'Litros', w: 18, a: 'r', v: r => num(r.liters) ? fN(num(r.liters), 3) : '' },
      { h: 'Valor', w: 30, a: 'r', v: r => brl(num(r.total)) }], fu, 'Total combustível', brl(tt.combustivel));
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); text(`Litros abastecidos no total: ${fN(tt.liters)} L`, M, y - 2); y += 4;
  }
  const ou = rs.filter(r => r.type === 'outros');
  if (ou.length) table('Outras despesas - detalhamento', [
    { h: 'Data', w: 20, v: r => fdate(r.date) }, { h: 'Categoria', w: 40, v: r => r.sub || '' }, { h: 'Descrição / local', w: 92, v: place }, { h: 'Valor', w: 30, a: 'r', v: r => brl(num(r.total)) }], ou, 'Total outras', brl(tt.outros));
  const obs = rs.filter(r => r.notes);
  if (obs.length) { need(14); doc.setFont('helvetica', 'bold'); doc.setFontSize(11); text('Observações', M, y); y += 5; doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
    obs.forEach(r => { const ls = doc.splitTextToSize(clean(`${fdate(r.date)} - ${r.type === 'refeicao' ? (r.meal || 'Refeição') : TYPES[r.type]} (${r.place || '-'}): ${r.notes}`), CW); need(ls.length * 4 + 2); text(ls, M, y); y += ls.length * 4 + 1.5; }); y += 4; }

  // ----- declaração e assinaturas -----
  need(80);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11); text('Declaração e aprovação', M, y); y += 7;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5);
  const dec = doc.splitTextToSize('Declaro que as despesas relacionadas neste relatório foram realizadas a serviço da empresa, durante a viagem acima descrita, e que os comprovantes originais seguem anexos a este documento.', CW);
  text(dec, M, y); y += dec.length * 4.6 + 12;
  const colW = (CW - 14) / 2, x2 = M + colW + 14;
  doc.setDrawColor(60); doc.line(M, y, M + colW, y); doc.line(x2, y, x2 + colW, y);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); text(S.name, M, y + 5); text(S.bossName || 'Gestor', x2, y + 5);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); text('Colaborador' + (S.matricula ? ' - matrícula ' + S.matricula : ''), M, y + 9.5); text('Gestor responsável - aprovação', x2, y + 9.5);
  text('Data: ____ / ____ / ________', M, y + 17); text('Data: ____ / ____ / ________', x2, y + 17); y += 28;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); text('Parecer do gestor:', x2, y);
  doc.setFont('helvetica', 'normal'); [['Aprovado', 0], ['Aprov. parcial', 22], ['Reprovado', 50]].forEach(([l, dx]) => { doc.setDrawColor(60); doc.rect(x2 + dx, y + 3.2, 3.6, 3.6); doc.setFontSize(8.5); text(l, x2 + dx + 5, y + 6.1); });
  doc.setFontSize(8.5); text('Observações do gestor: ________________________________________________', M, y + 15, { maxWidth: CW }); y += 22;

  // ----- anexos: fotos das notas e do painel -----
  const groups = rs.filter(r => r.photo || r.panel).map(r => [r.photo && { r, blob: r.photo, kind: 'Nota fiscal' }, r.panel && { r, blob: r.panel, kind: 'Painel (KM)' }].filter(Boolean));
  const pages = []; let cur = [];
  groups.forEach(g => { if (g.length === 2) { if (cur.length) { pages.push(cur); cur = []; } pages.push(g); } else { cur.push(g[0]); if (cur.length === 2) { pages.push(cur); cur = []; } } });
  if (cur.length) pages.push(cur);
  let seq = 0;
  for (const pg of pages) {
    doc.addPage(); doc.setFont('helvetica', 'bold'); doc.setFontSize(11); text('Anexos - comprovantes (notas fiscais e painel)', M, M + 3);
    for (let j = 0; j < pg.length; j++) {
      const it = pg[j], r = it.r, x = M + j * (CW / 2 + 2), bw = pg.length === 1 ? CW : CW / 2 - 2; seq++;
      const url = await blobToDataUrl(it.blob), img = await loadImg(it.blob);
      let w = bw, h = w * img.naturalHeight / img.naturalWidth; if (h > 215) { h = 215; w = h * img.naturalWidth / img.naturalHeight; }
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5);
      const det = it.kind.startsWith('Painel') ? `${r.plate ? 'Placa ' + r.plate + ' - ' : ''}${num(r.km) ? 'KM ' + num(r.km).toLocaleString('pt-BR') : ''}` : `${r.place || ''}${r.cnpj ? ' - CNPJ ' + r.cnpj : ''}\nValor: ${brl(num(r.total))}`;
      const cap = clean(`Anexo ${seq} - ${it.kind} - ${fdate(r.date)}${r.time ? ' ' + r.time : ''} - ${TYPES[r.type]}${r.type === 'refeicao' ? ' (' + (r.meal || '') + ', ' + (r.people || 1) + ' pess.)' : ''}\n${det}`);
      const cl = doc.splitTextToSize(cap, bw).slice(0, 6); cl.forEach((ln, k) => text(ln, x, M + 11 + k * 3.8));
      doc.addImage(url, 'JPEG', x, M + 11 + cl.length * 3.8 + 2, w, h, undefined, 'FAST');
    }
  }
  const n = doc.getNumberOfPages(); for (let p = 1; p <= n; p++) { doc.setPage(p); doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(120); text(`${S.name} · ${t.dest || t.name} · ${fdate(t.start)} a ${fdate(t.end)} · página ${p}/${n}`, W / 2, 291, { align: 'center' }); doc.setTextColor(0); }
  return doc.output('blob');
}

// ---------- ajustes e backup ----------
function settingsSheet() {
  const S = getS();
  openSheet(`<h2>Ajustes</h2>
    <label>Seu nome (no relatório)</label><input id="s_name" value="${esc(S.name)}">
    <label>Matrícula (opcional)</label><input id="s_mat" value="${esc(S.matricula)}">
    <label>Setor / cargo (opcional)</label><input id="s_dept" value="${esc(S.dept)}">
    <label>Centro de custo (opcional)</label><input id="s_cc_custo" value="${esc(S.costCenter)}">
    <label>Nome do chefe</label><input id="s_boss" value="${esc(S.bossName)}">
    <label>E-mail do chefe</label><input id="s_email" type="email" inputmode="email" value="${esc(S.bossEmail)}">
    <label>Cópia (Cc, opcional)</label><input id="s_cc" type="email" value="${esc(S.cc)}">
    <label>Limite de refeição por pessoa (R$)</label><input id="s_lim" inputmode="decimal" value="${String(S.mealLimit).replace('.', ',')}">
    <label>Placa padrão do veículo</label><input id="s_plate" value="${esc(S.plate)}">
    <h3 class="sec">Conta, sincronização e leitura por IA</h3>
    ${session ? `<div class="muted">Conectado: ${esc(session.user.email)}. Viagens, notas e fotos ficam salvas na sua conta e sincronizam entre os aparelhos; a IA lê a nota e o KM do painel.</div><div class="muted" id="syncline2" style="margin-top:6px">${syncLabel()}</div><div class="acts"><button class="btn" data-sa="syncnow">Sincronizar agora</button><button class="btn" data-sa="logout">Sair da conta</button></div>` : sb ? `<div class="muted">Entre com a mesma conta do Contas / Média Flex para salvar tudo na sua conta (sincroniza entre aparelhos) e ler nota e painel com IA. Sem entrar, os dados ficam só neste aparelho.</div>
      <div class="acts"><button class="btn" data-sa="google">Entrar com Google</button></div>
      <label>E-mail</label><input id="l_mail" type="email" autocomplete="username"><label>Senha</label><input id="l_pass" type="password" autocomplete="current-password">
      <div class="acts"><button class="btn" data-sa="login">Entrar com e-mail e senha</button></div><div class="status" id="l_err" style="display:none"></div>` : '<div class="muted">Login indisponível agora (sem conexão).</div>'}
    <h3 class="sec">Backup</h3>
    <div class="muted">Com login, tudo fica salvo na sua conta. Sem login, os dados ficam só neste aparelho. O backup é uma cópia extra em arquivo.</div>
    <div class="acts"><button class="btn" data-sa="export">Exportar backup</button><button class="btn" data-sa="import">Importar backup</button></div>
    <div class="acts"><button class="btn" data-sa="close">Cancelar</button><button class="btn primary" data-sa="save">Salvar</button></div>`);
  sheet.onclick = async e => {
    const a = e.target.closest('[data-sa]')?.dataset.sa; if (!a) return;
    if (a === 'close') return closeSheet();
    if (a === 'google') { const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: 'select_account' } } }); if (error) { const e2 = $('#l_err'); e2.style.display = 'block'; e2.textContent = 'Não deu para entrar: ' + error.message; } return; }
    if (a === 'login') { const { data, error } = await sb.auth.signInWithPassword({ email: $('#l_mail').value.trim(), password: $('#l_pass').value }); if (error) { const e2 = $('#l_err'); e2.style.display = 'block'; e2.textContent = 'E-mail ou senha incorretos.'; return; } session = data.session; return settingsSheet(); }
    if (a === 'syncnow') { await syncAll(); return settingsSheet(); }
    if (a === 'logout') { await sb.auth.signOut(); session = null; return settingsSheet(); }
    if (a === 'save') { setS({ name: $('#s_name').value.trim() || defaults.name, dept: $('#s_dept').value.trim(), matricula: $('#s_mat').value.trim(), costCenter: $('#s_cc_custo').value.trim(), bossName: $('#s_boss').value.trim(), bossEmail: $('#s_email').value.trim(), cc: $('#s_cc').value.trim(), plate: $('#s_plate').value.trim().toUpperCase(), mealLimit: num($('#s_lim').value) || 70 }); closeSheet(); }
    if (a === 'export') {
      const data = { v: 1, settings: getS(), trips, receipts: await Promise.all(receipts.map(async r => ({ ...r, photo: r.photo ? await blobToDataUrl(r.photo) : null, panel: r.panel ? await blobToDataUrl(r.panel) : null }))) };
      const x = document.createElement('a'); x.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' })); x.download = `backup-reembolso-${todayIso()}.json`; document.body.appendChild(x); x.click(); x.remove();
    }
    if (a === 'import') {
      const f = await pickFile(); if (!f) return;
      try {
        const d = JSON.parse(await f.text()); if (!d.trips || !d.receipts) throw new Error('arquivo inválido');
        if (!confirm('Importar vai adicionar/atualizar as viagens e notas do arquivo neste aparelho. Continuar?')) return;
        for (const t of d.trips) await dbPut('trips', stamp({ ...t }));
        for (const r of d.receipts) await dbPut('receipts', stamp({ ...r, photoNew: !!r.photo, panelNew: !!r.panel, photo: r.photo ? await (await fetch(r.photo)).blob() : null, panel: r.panel ? await (await fetch(r.panel)).blob() : null }));
        syncSoon();
        if (d.settings) setS(d.settings);
        await load(); closeSheet(); render();
      } catch (err) { alert('Não consegui importar: ' + err.message); }
    }
  };
}

// ---------- eventos globais ----------
document.addEventListener('click', async e => {
  const el = e.target.closest('#app [data-act]'); if (!el) return;
  const a = el.dataset.act, id = el.dataset.id;
  if (a === 'open') { view = { name: 'trip', tripId: id, tab: 'lista' }; render(); scrollTo(0, 0); }
  if (a === 'tab') { view.tab = el.dataset.tab; render(); }
  if (a === 'viewPhoto') { const r = receipts.find(x => x.id === id), k = el.dataset.k, b = k === 'painel' ? r?.panel : r?.photo; if (b) openViewer(b, `${k === 'painel' ? 'Painel' : TYPES[r.type]} · ${fdate(r.date)}${r.time ? ' ' + r.time : ''}${r.place ? ' · ' + r.place : ''}`); }
  if (a === 'back') { view = { name: 'trips' }; render(); }
  if (a === 'newTrip') tripSheet(null);
  if (a === 'editTrip') tripSheet(trips.find(t => t.id === view.tripId));
  if (a === 'settings') settingsSheet();
  if (a === 'report') reportSheet(trips.find(t => t.id === view.tripId));
  if (a === 'editReceipt') receiptSheet(view.tripId, id, null);
  if (a === 'newReceipt') { const f = await pickFile(); receiptSheet(view.tripId, null, f); }
});

(async () => {
  initAuth(); await openDb(); await load(); await seed(); await load(); render();
  if (navigator.storage?.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
})();
