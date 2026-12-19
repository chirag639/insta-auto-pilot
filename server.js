require('dotenv').config();
const express = require('express');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const cron = require('node-cron');
const multer = require('multer');

const cfg = require('./src/config');
const db = require('./src/db');
const storage = require('./src/storage');
const sched = require('./src/scheduler');
const ig = require('./src/instagram');
const ai = require('./src/ai');
const insights = require('./src/insights');

const app = express();
app.use(express.json({ limit: '2mb' }));

// ---------- auth ----------
const SESSION = crypto.createHmac('sha256', cfg.secret).update('session-v1').digest('hex');
const getCookie = (req, name) => ((req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(name + '=')) || '').split('=')[1];
const authed = (req) => getCookie(req, 'iap') === SESSION;

app.post('/api/login', (req, res) => {
  if (!cfg.appPassword) return res.status(503).json({ error: 'Render → Environment में APP_PASSWORD set करो, फिर login करो' });
  const ok = req.body && typeof req.body.password === 'string' &&
    crypto.timingSafeEqual(crypto.createHash('sha256').update(req.body.password).digest(), crypto.createHash('sha256').update(cfg.appPassword).digest());
  if (!ok) return res.status(401).json({ error: 'गलत password' });
  res.setHeader('Set-Cookie', `iap=${SESSION}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 60}${req.secure || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`);
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => { res.setHeader('Set-Cookie', 'iap=; Path=/; Max-Age=0'); res.json({ ok: true }); });

// external cron ping (keeps Render free instance awake + runs the scheduler)
app.all('/api/tick', async (req, res) => {
  if (!authed(req) && (!cfg.cronKey || req.query.key !== cfg.cronKey)) return res.status(401).json({ error: 'bad key' });
  res.json(await sched.tick(authed(req) ? 'manual' : 'ping'));
});
app.get('/healthz', (req, res) => res.json({ ok: true, at: new Date().toISOString() }));

// local-storage videos must be publicly reachable for Instagram to download them (random UUID names)
app.use('/media', express.static(storage.uploadDir, { maxAge: '1h' }));
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', (req, res, next) => (authed(req) ? next() : res.status(401).json({ error: 'login required' })));

const wrap = (fn) => (req, res) => fn(req, res).catch((e) => { console.error(e); res.status(500).json({ error: e.message }); });

// ---------- state ----------
function present(v) {
  return {
    ...v,
    thumbUrl: v.igThumb || (v.fileDeleted ? null : storage.thumbUrl(v)),
    previewUrl: v.fileDeleted ? null : storage.previewUrl(v),
    captionPreview: undefined,
  };
}

app.get('/api/state', wrap(async (req, res) => {
  const [videos, s, logs] = await Promise.all([db.videos.all(), db.settings.get(), db.logs.recent(40)]);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: cfg.tz });
  const dayOf = (iso) => iso && new Date(iso).toLocaleDateString('en-CA', { timeZone: cfg.tz });
  const scheduled = videos.filter((v) => v.status === 'scheduled').sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
  const stats = {
    total: videos.length,
    analyzing: videos.filter((v) => v.status === 'analyzing').length,
    review: videos.filter((v) => v.status === 'review').length,
    scheduled: scheduled.length,
    publishing: videos.filter((v) => v.status === 'publishing').length,
    posted: videos.filter((v) => v.status === 'posted').length,
    failed: videos.filter((v) => v.status === 'failed').length,
    postedToday: videos.filter((v) => v.status === 'posted' && dayOf(v.postedAt) === today).length,
    nextPostAt: scheduled[0] ? scheduled[0].scheduledAt : null,
    queueEndsAt: scheduled.length ? scheduled[scheduled.length - 1].scheduledAt : null,
  };
  const safe = { ...s, igToken: s.igToken ? '••••' + s.igToken.slice(-6) : '' };
  res.json({
    videos: videos.map(present), settings: safe, stats, logs, lastTick: sched.lastTick(),
    system: {
      db: db.mode(), storage: storage.mode, ffmpeg: storage.hasFfmpeg, claude: ai.hasKey(), claudeModel: ai.modelName(),
      stt: ai.hasStt(), instagram: ig.isConfigured(s), dryRun: cfg.dryRun, tz: cfg.tz, cronKey: !!cfg.cronKey, publicUrl: cfg.publicUrl, pingUrl: cfg.cronKey ? `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}/api/tick?key=${cfg.cronKey}` : '',
    },
  });
}));

// ---------- upload ----------
app.get('/api/upload/sign', (req, res) => {
  if (storage.mode !== 'cloudinary') return res.json({ mode: 'local' });
  res.json({ mode: 'cloudinary', ...storage.signUpload() });
});

let posCounter = Date.now();
async function addVideo(fields, note) {
  const v = await db.videos.insert({ ...fields, userNote: note || '', status: 'analyzing', analyzeStartedAt: new Date().toISOString(), queuePos: posCounter++ });
  await db.logs.add('info', `📥 Uploaded: ${v.originalName}`, v._id);
  sched.queueAnalysis(v._id);
  return v;
}

app.post('/api/videos/cloudinary', wrap(async (req, res) => {
  const r = req.body.result;
  if (!r || !r.public_id) return res.status(400).json({ error: 'missing upload result' });
  const v = await addVideo(storage.fromCloudinary(r), req.body.note);
  res.json(present(v));
}));

const upload = multer({ dest: os.tmpdir(), limits: { fileSize: 1024 * 1024 * 1024 } });
app.post('/api/videos/local', upload.array('videos', 50), wrap(async (req, res) => {
  const out = [];
  for (const f of req.files || []) out.push(present(await addVideo(await storage.fromLocal(f), req.body.note)));
  res.json(out);
}));

// ---------- queue actions ----------
app.patch('/api/videos/:id', wrap(async (req, res) => {
  const allowed = ['title', 'hook', 'body', 'hashtags', 'userNote'];
  const patch = {};
  for (const k of allowed) if (k in req.body) patch[k] = req.body[k];
  if (typeof patch.hashtags === 'string') patch.hashtags = patch.hashtags.split(/[\s,]+/).filter(Boolean).map((t) => '#' + t.replace(/^#+/, ''));
  if (req.body.scheduledAt) { patch.scheduledAt = new Date(req.body.scheduledAt).toISOString(); patch.pinned = true; }
  res.json(present(await db.videos.update(req.params.id, patch)));
}));

app.post('/api/videos/:id/approve', wrap(async (req, res) => {
  const v = await sched.appendToQueue(req.params.id);
  await db.logs.add('info', `👍 Approved + scheduled: "${v.title}"`, v._id);
  res.json(present(v));
}));

app.post('/api/videos/:id/regenerate', wrap(async (req, res) => {
  if (req.body && typeof req.body.note === 'string') await db.videos.update(req.params.id, { userNote: req.body.note });
  await db.videos.update(req.params.id, { status: 'analyzing', analyzeStartedAt: new Date().toISOString() });
  sched.queueAnalysis(req.params.id);
  res.json({ ok: true });
}));

app.post('/api/videos/:id/post-now', wrap(async (req, res) => {
  await db.videos.update(req.params.id, { status: 'scheduled', scheduledAt: new Date(Date.now() - 864e5).toISOString(), pinned: true, attempts: 0 });
  const r = await sched.tick('post-now');
  res.json(r);
}));

app.post('/api/videos/:id/unpin', wrap(async (req, res) => {
  await db.videos.update(req.params.id, { pinned: false });
  await sched.replan();
  res.json({ ok: true });
}));

app.post('/api/videos/:id/retry', wrap(async (req, res) => {
  await db.videos.update(req.params.id, { attempts: 0, lastError: null });
  res.json(present(await sched.appendToQueue(req.params.id)));
}));

app.post('/api/videos/:id/move', wrap(async (req, res) => {
  const dir = req.body.dir === 'up' ? -1 : 1;
  const q = (await db.videos.all()).filter((v) => v.status === 'scheduled' && !v.pinned).sort((a, b) => a.queuePos - b.queuePos);
  const i = q.findIndex((v) => v._id === req.params.id);
  const j = i + dir;
  if (i >= 0 && j >= 0 && j < q.length) {
    await db.videos.update(q[i]._id, { queuePos: q[j].queuePos });
    await db.videos.update(q[j]._id, { queuePos: q[i].queuePos });
    await sched.replan();
  }
  res.json({ ok: true });
}));

app.delete('/api/videos/:id', wrap(async (req, res) => {
  const v = await db.videos.get(req.params.id);
  if (v) { await storage.remove(v); await db.videos.remove(v._id); await sched.replan(); }
  res.json({ ok: true });
}));

app.post('/api/queue/replan', wrap(async (req, res) => res.json({ replanned: await sched.replan() })));

// ---------- settings ----------
const NUM = ['minGapMin', 'maxGapMin', 'dailyCap', 'hashtagCount'];
const BOOL = ['paused', 'autoApprove', 'deleteAfterPost', 'shareToFeed'];
const STR = ['windowStart', 'windowEnd', 'language', 'niche', 'brandVoice', 'cta', 'alwaysHashtags'];
app.post('/api/settings', wrap(async (req, res) => {
  const p = {};
  for (const k of NUM) if (k in req.body) p[k] = Math.max(0, Number(req.body[k]) || 0);
  for (const k of BOOL) if (k in req.body) p[k] = !!req.body[k];
  for (const k of STR) if (k in req.body) p[k] = String(req.body[k]).slice(0, 600);
  if (p.minGapMin != null && p.maxGapMin != null && p.maxGapMin < p.minGapMin) p.maxGapMin = p.minGapMin;
  const s = await db.settings.set(p);
  if (['minGapMin', 'maxGapMin', 'dailyCap', 'windowStart', 'windowEnd'].some((k) => k in p)) await sched.replan();
  if ('paused' in p) await db.logs.add('info', p.paused ? '⏸️ Autopilot paused' : '▶️ Autopilot resumed');
  res.json({ ok: true, paused: s.paused });
}));

app.post('/api/instagram/connect', wrap(async (req, res) => {
  const token = String(req.body.token || '').trim();
  const host = req.body.host === 'graph.facebook.com' ? 'graph.facebook.com' : 'graph.instagram.com';
  const userId = String(req.body.userId || '').trim();
  if (!token) return res.status(400).json({ error: 'token चाहिए' });
  const trial = { igToken: token, igHost: host, igUserId: userId };
  const p = await ig.profile(trial);
  await db.settings.set({ ...trial, igUserId: userId || p.id, igUsername: p.username, tokenUpdatedAt: new Date().toISOString() });
  await db.logs.add('success', `🔗 Instagram connected: @${p.username}`);
  res.json({ ok: true, username: p.username, followers: p.followers_count });
}));

// ---------- account analysis ----------
app.get('/api/insights', wrap(async (req, res) => {
  const s = await db.settings.get();
  const [profile, media, limit] = await Promise.all([ig.profile(s), ig.media(s, 60), ig.publishingLimit(s)]);
  const out = insights.compute(profile, media);
  out.publishingLimit = limit;
  await db.settings.set({ lastInsights: { at: new Date().toISOString(), ...out } });
  res.json(out);
}));

app.post('/api/insights/ai', wrap(async (req, res) => {
  const s = await db.settings.get();
  const stats = s.lastInsights || insights.compute(await ig.profile(s), await ig.media(s, 60));
  const a = await ai.analyzeAccount(stats, s);
  a.topCaptions = (stats.topPosts || []).map((p) => p.caption).filter((c) => c && c.replace(/#\S+/g, '').trim().length > 15).slice(0, 4);
  a.at = new Date().toISOString();
  await db.settings.set({ profileAnalysis: a });
  res.json(a);
}));

app.post('/api/insights/apply', wrap(async (req, res) => {
  const s = await db.settings.get();
  const b = (s.profileAnalysis && s.profileAnalysis.brand) || {};
  const p = {};
  for (const k of ['niche', 'brandVoice', 'language', 'cta', 'alwaysHashtags']) if (b[k]) p[k] = b[k];
  await db.settings.set(p);
  res.json({ ok: true, applied: p });
}));

app.get('/api/logs', wrap(async (req, res) => res.json(await db.logs.recent(200))));

// ---------- boot ----------
(async () => {
  const mode = await db.init();
  const s = await db.settings.get();
  if (cfg.ig.token && !s.igToken) {
    await db.settings.set({ igToken: cfg.ig.token, igUserId: cfg.ig.userId, igHost: cfg.ig.host, tokenUpdatedAt: new Date().toISOString() });
  }
  cron.schedule('* * * * *', () => sched.tick('cron'));
  app.listen(cfg.port, () => {
    console.log(`Insta AutoPilot on :${cfg.port} | db=${mode} | storage=${storage.mode} | claude=${ai.hasKey()} | dryRun=${cfg.dryRun}`);
  });
})();
