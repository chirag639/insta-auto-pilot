/* Insta AutoPilot — dashboard */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let S = null; // last /api/state
let qFilter = 'active';
const TZ = 'Asia/Kolkata';

async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { 'content-type': 'application/json' }, credentials: 'same-origin', ...opts, body: opts.body && typeof opts.body !== 'string' && !(opts.body instanceof FormData) ? JSON.stringify(opts.body) : opts.body });
  if (r.status === 401 && !path.includes('login')) { showLogin(); throw new Error('login'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.className = 'toast show' + (bad ? ' bad' : ''); clearTimeout(t._t); t._t = setTimeout(() => (t.className = 'toast'), 2800); }

const fmtTime = (iso) => iso ? new Date(iso).toLocaleString('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }) : '';
function fmtWhen(iso) {
  if (!iso) return '';
  const d = new Date(iso), now = new Date();
  const day = (x) => x.toLocaleDateString('en-CA', { timeZone: TZ });
  const tm = fmtTime(iso);
  if (day(d) === day(now)) return 'आज ' + tm;
  if (day(d) === day(new Date(now.getTime() + 864e5))) return 'कल ' + tm;
  if (day(d) === day(new Date(now.getTime() - 864e5))) return 'कल (बीता) ' + tm;
  return d.toLocaleDateString('en-IN', { timeZone: TZ, day: 'numeric', month: 'short' }) + ', ' + tm;
}
function countdown(iso) {
  let s = Math.max(0, Math.floor((Date.parse(iso) - Date.now()) / 1000));
  const h = Math.floor(s / 3600); s %= 3600; const m = Math.floor(s / 60); s %= 60;
  return [h, m, s].map((x) => String(x).padStart(2, '0')).join(':');
}
const STATUS = { analyzing: 'AI लिख रहा', review: 'Review', scheduled: 'Scheduled', publishing: 'Posting…', posted: 'Posted', failed: 'Failed' };

// ---------------- auth ----------------
function showLogin() { $('#login').classList.remove('hidden'); $('#app').classList.add('hidden'); }
$('#loginBtn').onclick = async () => {
  try { await api('/api/login', { method: 'POST', body: { password: $('#pw').value } }); $('#login').classList.add('hidden'); boot(); }
  catch (e) { $('#loginErr').textContent = e.message; }
};
$('#pw').addEventListener('keydown', (e) => e.key === 'Enter' && $('#loginBtn').click());
$('#logoutBtn').onclick = async () => { await api('/api/logout', { method: 'POST' }); location.reload(); };

// ---------------- tabs ----------------
function go(tab) {
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + tab));
  if (tab === 'analysis' && !$('#insights').innerHTML) renderInsights(S && S.settings.lastInsights);
  if (tab === 'settings') fillSettings();
  window.scrollTo({ top: 0 });
}
$$('#tabs button').forEach((b) => (b.onclick = () => go(b.dataset.tab)));
document.addEventListener('click', (e) => { const g = e.target.closest('[data-goto]'); if (g) go(g.dataset.goto); });

// ---------------- state ----------------
async function refresh() {
  try { S = await api('/api/state'); render(); } catch (e) { if (e.message !== 'login') console.warn(e); }
}
function render() {
  const { stats, settings: st, system: sys } = S;
  $('#acct').textContent = st.igUsername ? '@' + st.igUsername : 'Instagram connect करो';
  $('#dryBadge').classList.toggle('hidden', !sys.dryRun);
  $('#pauseBtn').classList.toggle('paused', st.paused);
  $('#pauseTxt').textContent = st.paused ? 'Paused' : 'Live';
  $('#qCount').textContent = stats.scheduled + stats.review || '';
  renderHero(); renderStats(); renderTimeline(); renderLogs(); renderHealth(); renderQueue(); renderPosted();
}

function renderHero() {
  const next = S.videos.filter((v) => v.status === 'scheduled').sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))[0];
  const pub = S.videos.find((v) => v.status === 'publishing');
  const h = $('#hero');
  if (pub) {
    h.innerHTML = `<img class="thumb" src="${esc(pub.thumbUrl || '')}" onerror="this.style.opacity=0"><div><div class="k">अभी Instagram पर जा रहा है</div><div class="count"><span class="spin"></span> Posting…</div><div class="t">${esc(pub.title)}</div></div>`;
  } else if (next) {
    h.innerHTML = `<img class="thumb" src="${esc(next.thumbUrl || '')}" onerror="this.style.opacity=0"><div><div class="k">${S.settings.paused ? 'Paused — अगला post' : 'अगला post'} • ${fmtWhen(next.scheduledAt)}</div><div class="count" data-cd="${next.scheduledAt}">${countdown(next.scheduledAt)}</div><div class="t">${esc(next.title)}</div></div>`;
  } else {
    h.innerHTML = `<div class="drop-icon">⇪</div><div><div class="k">Queue खाली है</div><div class="t" style="font-size:18px">Videos upload करो — बाकी सब AutoPilot करेगा</div><button class="btn primary sm" data-goto="upload" style="margin-top:10px">Upload करो</button></div>`;
  }
}
setInterval(() => $$('[data-cd]').forEach((el) => (el.textContent = countdown(el.dataset.cd))), 1000);

function renderStats() {
  const s = S.stats;
  const items = [['c1', s.scheduled, 'Queue में'], ['c2', s.analyzing + s.review, 'AI / Review'], ['c3', s.postedToday, 'आज posted'], ['c4', s.posted, 'कुल posted'], ['c5', s.failed, 'Failed']];
  $('#stats').innerHTML = items.map(([c, n, l]) => `<div class="glass stat ${c}"><b>${n}</b><span>${l}</span></div>`).join('');
}

function renderTimeline() {
  const list = S.videos.filter((v) => v.status === 'scheduled').sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt)).slice(0, 8);
  $('#timeline').innerHTML = list.length ? list.map((v) => `<div class="tl"><time>${fmtWhen(v.scheduledAt).replace(/^आज /, '')}</time><img src="${esc(v.thumbUrl || '')}" onerror="this.style.opacity=0"><div class="tt">${esc(v.title)}</div></div>`).join('')
    + (S.stats.queueEndsAt ? `<p class="muted sm" style="margin-top:8px">Queue ${fmtWhen(S.stats.queueEndsAt)} तक चलेगी</p>` : '')
    : '<p class="muted sm">कोई post scheduled नहीं।</p>';
}

function renderLogs() {
  $('#logs').innerHTML = S.logs.map((l) => `<div class="log ${l.level}"><time>${fmtTime(l.at)}</time><span>${esc(l.msg)}</span></div>`).join('') || '<p class="muted sm">अभी कोई activity नहीं।</p>';
}

function chip(ok, label, mid) { return `<span class="hchip ${ok ? 'ok' : mid ? 'mid' : ''}"><i></i>${label}</span>`; }
function renderHealth() {
  const y = S.system;
  const html = [
    chip(y.instagram, y.instagram ? 'Instagram connected' : 'Instagram token नहीं'),
    chip(y.claude, y.claude ? 'AI: ' + y.claudeModel : 'AI key नहीं (basic captions)', !y.claude),
    chip(y.stt, y.stt ? 'Voiceover भी सुन रहा' : 'Voiceover off', !y.stt),
    chip(y.storage === 'cloudinary' || y.publicUrl, 'Storage: ' + y.storage, y.storage === 'local' && !y.publicUrl),
    chip(y.db === 'mongo', 'DB: ' + y.db, y.db !== 'mongo'),
    chip(!!S.lastTick, 'Scheduler: ' + (S.lastTick ? fmtTime(S.lastTick) : '—')),
  ].join('');
  $('#health').innerHTML = html;
  $('#sysInfo').innerHTML = html + (y.pingUrl ? `<div style="width:100%;margin-top:6px"><label class="lbl">cron-job.org में ये URL डालो (हर 5 min):</label><input readonly value="${esc(y.pingUrl)}" onclick="this.select()"></div>` : '');
}

// ---------------- queue ----------------
$$('#qFilter .chip').forEach((c) => (c.onclick = () => { qFilter = c.dataset.f; $$('#qFilter .chip').forEach((x) => x.classList.toggle('on', x === c)); renderQueue(); }));
function renderQueue() {
  let list = S.videos.filter((v) => v.status !== 'posted');
  if (qFilter !== 'active') list = list.filter((v) => v.status === qFilter);
  const rank = { publishing: 0, review: 1, analyzing: 2, scheduled: 3, failed: 4 };
  list.sort((a, b) => rank[a.status] - rank[b.status] || Date.parse(a.scheduledAt || a.createdAt) - Date.parse(b.scheduledAt || b.createdAt));
  $('#queue').innerHTML = list.length ? list.map(vcard).join('') : '<div class="empty glass">यहाँ कुछ नहीं है। <a href="#" data-goto="upload">Videos upload करो →</a></div>';
}
function vcard(v) {
  const t = v.thumbUrl ? `style="background-image:url('${esc(v.thumbUrl)}')"` : '';
  const acts = [];
  if (v.status === 'review') acts.push(`<button class="btn primary sm" data-a="approve">✓ Approve</button>`);
  if (['scheduled', 'review', 'failed'].includes(v.status)) acts.push(`<button class="btn sm" data-a="edit">✎ Edit</button>`, `<button class="btn sm" data-a="now">🚀 अभी post</button>`);
  if (v.status === 'scheduled' && !v.pinned) acts.push(`<button class="btn ghost sm" data-a="up">↑</button><button class="btn ghost sm" data-a="down">↓</button>`);
  if (v.status === 'scheduled' && v.pinned) acts.push(`<button class="btn ghost sm" data-a="unpin">📌 Auto time</button>`);
  if (v.status === 'failed') acts.push(`<button class="btn sm" data-a="retry">↻ Retry</button>`);
  if (v.status !== 'publishing') acts.push(`<button class="btn ghost sm danger" data-a="del">🗑</button>`);
  return `<div class="glass vcard" data-id="${v._id}">
    <div class="th" ${t} data-a="edit">${v.thumbUrl ? '' : '▶'}</div>
    <div class="bd">
      <div class="meta"><span class="badge ${v.status}">${v.status === 'analyzing' || v.status === 'publishing' ? '<span class="spin"></span> ' : ''}${STATUS[v.status] || v.status}</span>
        ${v.scheduledAt && v.status === 'scheduled' ? `<span class="when">${v.pinned ? '📌 ' : ''}${fmtWhen(v.scheduledAt)}</span>` : ''}</div>
      <div class="ti">${esc(v.title || v.originalName)}</div>
      ${v.hook ? `<div class="hk">${esc(v.hook)}</div>` : v.status === 'analyzing' ? '<div class="hk muted">Claude video देख कर caption लिख रहा है…</div>' : ''}
      ${v.hashtags && v.hashtags.length ? `<div class="tags">${esc(v.hashtags.join(' '))}</div>` : ''}
      ${v.aiError ? `<div class="err">AI: ${esc(v.aiError)}</div>` : ''}${v.lastError ? `<div class="err">${esc(v.lastError)}</div>` : ''}
      <div class="acts">${acts.join('')}</div>
    </div></div>`;
}
$('#queue').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-a]'); if (!b) return;
  const id = b.closest('[data-id]').dataset.id; const a = b.dataset.a;
  try {
    if (a === 'edit') return openEdit(id);
    if (a === 'approve') { await api(`/api/videos/${id}/approve`, { method: 'POST' }); toast('Scheduled ✓'); }
    if (a === 'now') { if (!confirm('ये video अभी Instagram पर post करें?')) return; await api(`/api/videos/${id}/post-now`, { method: 'POST' }); toast('Instagram पर भेज रहा हूँ…'); }
    if (a === 'up' || a === 'down') await api(`/api/videos/${id}/move`, { method: 'POST', body: { dir: a } });
    if (a === 'unpin') await api(`/api/videos/${id}/unpin`, { method: 'POST' });
    if (a === 'retry') { await api(`/api/videos/${id}/retry`, { method: 'POST' }); toast('फिर से queue में'); }
    if (a === 'del') { if (!confirm('Video delete करें?')) return; await api(`/api/videos/${id}`, { method: 'DELETE' }); toast('Deleted'); }
    refresh();
  } catch (err) { toast(err.message, true); }
});
$('#replanBtn').onclick = async () => { const r = await api('/api/queue/replan', { method: 'POST' }); toast(`${r.replanned} posts फिर से schedule हुए`); refresh(); };

// ---------------- edit sheet ----------------
function localInput(iso) { if (!iso) return ''; const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); }
function composed(v) {
  const parts = [v.hook, v.body, S.settings.cta && v.body && !v.body.includes(S.settings.cta) ? S.settings.cta : ''].filter(Boolean);
  return parts.join('\n\n') + ((v.hashtags || []).length ? '\n.\n.\n' + v.hashtags.join(' ') : '');
}
function openEdit(id) {
  const v = S.videos.find((x) => x._id === id); if (!v) return;
  $('#sheet').innerHTML = `
    <div class="card-h"><h3>${esc(v.title || v.originalName)}</h3><button class="btn ghost sm" id="mClose">✕</button></div>
    ${v.previewUrl ? `<video src="${esc(v.previewUrl)}" controls playsinline preload="metadata"></video>` : ''}
    ${v.summary ? `<p class="muted sm">AI ने देखा: ${esc(v.summary)}</p>` : ''}
    <div><label class="lbl">Title</label><input id="e_title" value="${esc(v.title)}"></div>
    <div><label class="lbl">Hook (पहली line)</label><input id="e_hook" value="${esc(v.hook)}"></div>
    <div><label class="lbl">Caption body</label><textarea id="e_body" rows="4">${esc(v.body)}</textarea></div>
    <div><label class="lbl">Hashtags</label><textarea id="e_tags" rows="2">${esc((v.hashtags || []).join(' '))}</textarea></div>
    <div><label class="lbl">Post time (खुद set करो — 📌 pin हो जाएगा)</label><input type="datetime-local" id="e_time" value="${localInput(v.scheduledAt)}"></div>
    <div><label class="lbl">AI के लिए note (regenerate पर use होगा)</label><input id="e_note" value="${esc(v.userNote)}" placeholder="जैसे: ये Naruto vs Goku fight है, funny tone"></div>
    <label class="lbl">Instagram पर ऐसा दिखेगा</label><div class="cap-prev" id="e_prev">${esc(composed(v))}</div>
    <div class="row" style="flex-wrap:wrap">
      <button class="btn primary" id="e_save">Save</button>
      <button class="btn" id="e_regen">✦ AI से दोबारा लिखो</button>
    </div>`;
  $('#modal').classList.remove('hidden');
  const upd = () => { $('#e_prev').textContent = composed({ hook: $('#e_hook').value, body: $('#e_body').value, hashtags: $('#e_tags').value.split(/[\s,]+/).filter(Boolean).map((t) => '#' + t.replace(/^#+/, '')) }); };
  ['e_hook', 'e_body', 'e_tags'].forEach((i) => $('#' + i).addEventListener('input', upd));
  $('#mClose').onclick = closeModal;
  $('#e_save').onclick = async () => {
    const body = { title: $('#e_title').value, hook: $('#e_hook').value, body: $('#e_body').value, hashtags: $('#e_tags').value, userNote: $('#e_note').value };
    const t = $('#e_time').value; if (t && localInput(v.scheduledAt) !== t) body.scheduledAt = new Date(t).toISOString();
    try { await api(`/api/videos/${id}`, { method: 'PATCH', body }); toast('Saved ✓'); closeModal(); refresh(); } catch (e) { toast(e.message, true); }
  };
  $('#e_regen').onclick = async () => { await api(`/api/videos/${id}/regenerate`, { method: 'POST', body: { note: $('#e_note').value } }); toast('Claude फिर से लिख रहा है…'); closeModal(); refresh(); };
}
function closeModal() { $('#modal').classList.add('hidden'); $('#sheet').innerHTML = ''; }
$('#modal').onclick = (e) => { if (e.target.id === 'modal') closeModal(); };

// ---------------- posted ----------------
function renderPosted() {
  const list = S.videos.filter((v) => v.status === 'posted').sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));
  $('#posted').innerHTML = list.length ? list.map((v) => `<div class="glass pc"><div class="im" style="${v.thumbUrl ? `background-image:url('${esc(v.thumbUrl)}')` : ''}"></div>
    <div class="in"><b>${esc(v.title)}</b><span class="muted">${fmtWhen(v.postedAt)}</span>${v.permalink ? `<a href="${esc(v.permalink)}" target="_blank" rel="noopener">Instagram पर देखो ↗</a>` : ''}</div></div>`).join('')
    : '<div class="empty glass" style="grid-column:1/-1">अभी तक कोई post नहीं हुआ।</div>';
}

// ---------------- upload ----------------
const drop = $('#drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => handleFiles([...e.dataTransfer.files]));
$('#fileIn').onchange = (e) => { handleFiles([...e.target.files]); e.target.value = ''; };

async function handleFiles(files) {
  files = files.filter((f) => f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm)$/i.test(f.name));
  if (!files.length) return toast('Video files चुनो', true);
  const note = $('#batchNote').value.trim();
  const sign = await api('/api/upload/sign');
  const rows = files.map((f) => {
    const el = document.createElement('div');
    el.className = 'glass up';
    el.innerHTML = `<div class="r"><span class="nm">${esc(f.name)}</span><span class="st muted">${(f.size / 1048576).toFixed(1)} MB</span></div><div class="bar"><i></i></div>`;
    $('#uploads').prepend(el);
    if (sign.mode === 'cloudinary' && f.size > 100 * 1048576) { el.querySelector('.st').textContent = '⚠ 100MB से बड़ी — Cloudinary free में नहीं जाएगी'; }
    return { f, el };
  });
  let i = 0;
  const worker = async () => {
    while (i < rows.length) {
      const r = rows[i++];
      try {
        if (sign.mode === 'cloudinary') await upCloudinary(r, note); else await upLocal(r, note);
        r.el.querySelector('.st').textContent = '✓ AI को भेज दिया'; r.el.querySelector('.bar i').style.width = '100%';
      } catch (e) { r.el.querySelector('.st').textContent = '✕ ' + e.message; r.el.querySelector('.st').style.color = 'var(--bad)'; }
      refresh();
    }
  };
  await Promise.all([worker(), worker()]);
  toast(`${rows.length} videos upload हुईं — Claude captions लिख रहा है`);
}
function xhr(url, fd, el) {
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest(); x.open('POST', url); x.withCredentials = url.startsWith('/');
    x.upload.onprogress = (e) => { if (e.lengthComputable) { el.querySelector('.bar i').style.width = (e.loaded / e.total * 100).toFixed(0) + '%'; el.querySelector('.st').textContent = (e.loaded / e.total * 100).toFixed(0) + '%'; } };
    x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch {} x.status < 300 ? res(j) : rej(new Error((j.error && (j.error.message || j.error)) || x.status)); };
    x.onerror = () => rej(new Error('network'));
    x.send(fd);
  });
}
async function upCloudinary({ f, el }, note) {
  const s = await api('/api/upload/sign');
  const fd = new FormData();
  fd.append('file', f); fd.append('api_key', s.apiKey); fd.append('timestamp', s.timestamp); fd.append('signature', s.signature); fd.append('folder', s.folder);
  const result = await xhr(`https://api.cloudinary.com/v1_1/${s.cloudName}/video/upload`, fd, el);
  result.original_filename = f.name.replace(/\.[^.]+$/, '');
  await api('/api/videos/cloudinary', { method: 'POST', body: { result, note } });
}
async function upLocal({ f, el }, note) {
  const fd = new FormData(); fd.append('videos', f); fd.append('note', note);
  await xhr('/api/videos/local', fd, el);
}

// ---------------- pause / tick ----------------
$('#pauseBtn').onclick = async () => { const p = !S.settings.paused; await api('/api/settings', { method: 'POST', body: { paused: p } }); toast(p ? 'AutoPilot paused ⏸' : 'AutoPilot live ▶'); refresh(); };
$('#tickBtn').onclick = async () => { await api('/api/tick', { method: 'POST' }); refresh(); };

// ---------------- analysis ----------------
$('#insBtn').onclick = async () => {
  $('#insights').innerHTML = '<div class="glass card"><span class="spin"></span> Instagram से data ला रहा हूँ…</div>';
  try { renderInsights(await api('/api/insights')); } catch (e) { $('#insights').innerHTML = `<div class="glass card err">${esc(e.message)}</div>`; }
};
$('#aiBtn').onclick = async () => {
  $('#aiOut').innerHTML = '<div class="glass card"><span class="spin"></span> Claude account analyse कर रहा है…</div>';
  try { renderAI(await api('/api/insights/ai', { method: 'POST' })); refresh(); } catch (e) { $('#aiOut').innerHTML = `<div class="glass card err">${esc(e.message)}</div>`; }
};
function renderInsights(d) {
  if (!d) { $('#insights').innerHTML = '<div class="glass card muted">"Data लाओ" दबाओ — followers, best time, hashtags सब दिखेगा।</div>'; if (S && S.settings.profileAnalysis) renderAI(S.settings.profileAnalysis); return; }
  const p = d.profile || {};
  const max = Math.max(1, ...d.hours.map((h) => h.avgEng));
  const best = [...d.hours].filter((h) => h.posts).sort((a, b) => b.avgEng - a.avgEng).slice(0, 3).map((h) => h.hour);
  $('#insights').innerHTML = `
  <div class="glass card">
    <div class="prof">${p.picture ? `<img src="${esc(p.picture)}">` : '<div class="av"></div>'}<div><b style="font-size:18px">@${esc(p.username || '')}</b><div class="muted sm">${d.analysedPosts} posts analysed${d.at ? ' • ' + fmtWhen(d.at) : ''}</div></div></div>
    <div class="mgrid">
      <div class="m"><b>${p.followers ?? '—'}</b><span>Followers</span></div>
      <div class="m"><b>${d.avgLikes}</b><span>Avg likes</span></div>
      <div class="m"><b>${d.avgComments}</b><span>Avg comments</span></div>
      <div class="m"><b>${d.engagementRate ?? '—'}%</b><span>Engagement</span></div>
      <div class="m"><b>${d.postsPerDay}</b><span>Posts / day</span></div>
      <div class="m"><b>${d.avgHashtags}</b><span>Avg hashtags</span></div>
      <div class="m"><b>${d.captionNoText}</b><span>बिना text वाले captions</span></div>
      <div class="m"><b>${d.publishingLimit ? `${d.publishingLimit.used}/${d.publishingLimit.total ?? '?'}` : '—'}</b><span>API posts (24h)</span></div>
    </div>
  </div>
  <div class="glass card"><h3>किस घंटे पर engagement ज़्यादा (IST)</h3>
    <div class="hours">${d.hours.map((h) => `<div class="${best.includes(h.hour) ? 'on' : ''}" style="height:${Math.max(3, (h.avgEng / max) * 100)}%" title="${h.hour}:00 — ${h.posts} posts, avg ${h.avgEng}"></div>`).join('')}</div>
    <div class="hlab"><span>12am</span><span>6am</span><span>12pm</span><span>6pm</span><span>11pm</span></div>
    ${best.length ? `<p class="muted sm" style="margin-top:8px">Best: ${best.map((h) => h + ':00').join(', ')}</p>` : ''}
  </div>
  <div class="glass card"><h3>सबसे ज़्यादा use हुए hashtags</h3><div class="tagcloud">${d.topTags.map((t) => `<span>${esc(t.tag)} ×${t.count}</span>`).join('') || '<span>—</span>'}</div></div>
  <div class="glass card"><h3>Top posts</h3>${d.topPosts.map((t) => `<div class="tl"><time>❤ ${t.likes} 💬 ${t.comments}</time><div class="tt">${esc(t.caption || '(no caption)')}</div>${t.permalink ? `<a href="${esc(t.permalink)}" target="_blank">↗</a>` : ''}</div>`).join('')}</div>`;
  if (S && S.settings.profileAnalysis && !$('#aiOut').innerHTML) renderAI(S.settings.profileAnalysis);
}
function renderAI(a) {
  if (!a) return;
  const sc = a.score ?? 0; const col = sc > 70 ? 'var(--ok)' : sc > 40 ? 'var(--warn)' : 'var(--bad)';
  const b = a.brand || {};
  $('#aiOut').innerHTML = `<div class="glass card ai">
    <div class="row" style="gap:14px;align-items:flex-start"><div class="score" style="background:conic-gradient(${col} ${sc * 3.6}deg,rgba(255,255,255,.08) 0)"><div style="background:#11111b;width:60px;height:60px;border-radius:50%;display:grid;place-items:center">${sc}</div></div>
    <div><h3 style="margin-bottom:4px">✦ Claude Strategy</h3><p>${esc(a.summary)}</p></div></div>
    <h4 style="margin-top:14px">दिक्कतें</h4><ul>${(a.problems || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
    <h4>क्या करना है</h4><ul>${(a.actions || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
    ${a.bestHours ? `<p class="muted sm">Suggested posting times: ${esc(a.bestHours.join(', '))} • ${esc(a.postsPerDay)} posts/day</p>` : ''}
    <h4 style="margin-top:12px">Captions के लिए suggested style</h4>
    <div class="cap-prev">Niche: ${esc(b.niche)}\nVoice: ${esc(b.brandVoice)}\nLanguage: ${esc(b.language)}\nCTA: ${esc(b.cta)}\nHashtags: ${esc(b.alwaysHashtags)}</div>
    <button class="btn primary sm" id="applyBrand" style="margin-top:10px">ये style captions में लगाओ</button></div>`;
  $('#applyBrand').onclick = async () => { await api('/api/insights/apply', { method: 'POST' }); toast('Caption style update ✓'); refresh(); };
}

// ---------------- settings ----------------
const SKEYS = ['minGapMin', 'maxGapMin', 'windowStart', 'windowEnd', 'dailyCap', 'autoApprove', 'deleteAfterPost', 'shareToFeed', 'language', 'niche', 'brandVoice', 'cta', 'alwaysHashtags', 'hashtagCount'];
function fillSettings() {
  if (!S) return;
  for (const k of SKEYS) { const el = $('#s_' + k); if (!el) continue; el.type === 'checkbox' ? (el.checked = !!S.settings[k]) : (el.value = S.settings[k] ?? ''); }
  $('#igStatus').innerHTML = S.system.instagram ? `✅ Connected${S.settings.igUsername ? ' as <b>@' + esc(S.settings.igUsername) + '</b>' : ''} • token ${esc(S.settings.igToken)}${S.settings.tokenUpdatedAt ? ' • refreshed ' + fmtWhen(S.settings.tokenUpdatedAt) : ''}` : '❌ अभी connect नहीं है';
  $('#igHost').value = S.settings.igHost || 'graph.instagram.com';
}
$('#saveSettings').onclick = async () => {
  const body = {};
  for (const k of SKEYS) { const el = $('#s_' + k); if (el) body[k] = el.type === 'checkbox' ? el.checked : el.value; }
  try { await api('/api/settings', { method: 'POST', body }); toast('Settings saved ✓ — queue re-schedule हो गई'); refresh(); } catch (e) { toast(e.message, true); }
};
$('#igConnect').onclick = async () => {
  try {
    const r = await api('/api/instagram/connect', { method: 'POST', body: { token: $('#igToken').value, host: $('#igHost').value, userId: $('#igUserId').value } });
    toast(`Connected: @${r.username} ✓`); $('#igToken').value = ''; await refresh(); fillSettings();
  } catch (e) { toast(e.message, true); }
};

// ---------------- boot ----------------
async function boot() {
  try { S = await api('/api/state'); } catch { return; }
  $('#app').classList.remove('hidden');
  render();
  setInterval(refresh, 8000);
}
boot();
