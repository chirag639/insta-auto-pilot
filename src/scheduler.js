// Smart scheduler + publisher. tick() runs every minute (node-cron) and on /api/tick (external cron ping).
const { DateTime } = require('luxon');
const cfg = require('./config');
const db = require('./db');
const ai = require('./ai');
const ig = require('./instagram');
const storage = require('./storage');

const rand = (a, b) => Math.round(a + Math.random() * Math.max(0, b - a));
const toDT = (iso) => DateTime.fromISO(iso, { zone: cfg.tz });
const nowDT = () => DateTime.now().setZone(cfg.tz);

function hm(str, def) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(str || '');
  return m ? { hour: +m[1], minute: +m[2] } : def;
}

// Move a candidate time into the posting window and under the daily cap.
function fit(dt, s, dayCounts) {
  const ws = hm(s.windowStart, { hour: 8, minute: 0 });
  const we = hm(s.windowEnd, { hour: 23, minute: 30 });
  for (let i = 0; i < 60; i++) {
    const start = dt.set({ ...ws, second: 0, millisecond: 0 });
    const end = dt.set({ ...we, second: 0, millisecond: 0 });
    if (dt < start) dt = start.plus({ minutes: rand(0, 12) });
    else if (dt > end) { dt = start.plus({ days: 1, minutes: rand(0, 12) }); continue; }
    const key = dt.toISODate();
    if ((dayCounts[key] || 0) >= (s.dailyCap || 10)) { dt = start.plus({ days: 1, minutes: rand(0, 12) }); continue; }
    return dt;
  }
  return dt;
}

function countPerDay(videos) {
  const c = {};
  for (const v of videos) {
    const t = v.status === 'posted' ? v.postedAt : (v.status === 'scheduled' || v.status === 'publishing') ? v.scheduledAt : null;
    if (t) { const k = toDT(t).toISODate(); c[k] = (c[k] || 0) + 1; }
  }
  return c;
}

const byQueue = (a, b) => (a.queuePos || 0) - (b.queuePos || 0);

// Re-plan every scheduled video (keeps queue order, respects manually pinned times)
async function replan() {
  const s = await db.settings.get();
  const all = await db.videos.all();
  const queue = all.filter((v) => v.status === 'scheduled' && !v.pinned).sort(byQueue);
  const fixed = all.filter((v) => (v.status === 'scheduled' && v.pinned) || v.status === 'posted' || v.status === 'publishing');
  const counts = countPerDay(fixed);
  let prev = s.lastPostedAt ? toDT(s.lastPostedAt) : null;
  const publishing = all.find((v) => v.status === 'publishing');
  if (publishing) prev = nowDT();
  const earliest = nowDT().plus({ minutes: 2 });
  for (const v of queue) {
    let cand = prev ? prev.plus({ minutes: rand(s.minGapMin, s.maxGapMin) }) : earliest;
    if (cand < earliest) cand = earliest;
    cand = fit(cand, s, counts);
    counts[cand.toISODate()] = (counts[cand.toISODate()] || 0) + 1;
    await db.videos.update(v._id, { scheduledAt: cand.toUTC().toISO() });
    prev = cand;
  }
  return queue.length;
}

// Put one newly-ready video at the end of the queue
async function appendToQueue(id) {
  const s = await db.settings.get();
  const all = await db.videos.all();
  const scheduled = all.filter((v) => v.status === 'scheduled' && v._id !== id).map((v) => toDT(v.scheduledAt));
  if (s.lastPostedAt) scheduled.push(toDT(s.lastPostedAt));
  const last = scheduled.length ? DateTime.max(...scheduled) : null;
  const earliest = nowDT().plus({ minutes: 2 });
  let cand = last ? last.plus({ minutes: rand(s.minGapMin, s.maxGapMin) }) : earliest;
  if (cand < earliest) cand = earliest;
  cand = fit(cand, s, countPerDay(all.filter((v) => v._id !== id)));
  return db.videos.update(id, { status: 'scheduled', scheduledAt: cand.toUTC().toISO() });
}

// ---------- AI analysis queue (one at a time) ----------
let chain = Promise.resolve();
function queueAnalysis(id) {
  chain = chain.then(() => analyze(id)).catch(() => {});
  return chain;
}

async function analyze(id) {
  const v = await db.videos.get(id);
  if (!v) return;
  await db.videos.update(id, { status: 'analyzing', analyzeStartedAt: new Date().toISOString(), aiError: null });
  const s = await db.settings.get();
  const all = await db.videos.all();
  const recentTitles = all.filter((x) => x.title && x._id !== id).slice(0, 12).map((x) => x.title);
  const examples = ((s.profileAnalysis && s.profileAnalysis.topCaptions) || []).slice(0, 4);
  let pkg, aiError = null;
  try {
    pkg = await ai.generateCaption(v, s, { recentTitles, examples, warn: (m) => db.logs.add('warn', m, id) });
  } catch (e) {
    aiError = e.message;
    pkg = { title: v.originalName, hook: v.originalName, body: '', hashtags: [], summary: '' };
    await db.logs.add('error', `AI caption failed for "${v.originalName}": ${e.message}`, id);
  }
  await db.videos.update(id, { ...pkg, aiError, status: 'review' });
  if (!aiError && s.autoApprove) {
    await appendToQueue(id);
    await db.logs.add('info', `✨ Caption ready + scheduled: "${pkg.title}"`, id);
  } else {
    await db.logs.add('info', `📝 Review needed: "${pkg.title}"`, id);
  }
}

// ---------- Tick ----------
let busy = false;
let lastTick = null;

async function tick(source = 'cron') {
  if (busy) return { skipped: true };
  busy = true;
  lastTick = new Date().toISOString();
  const result = { source, at: lastTick, actions: [] };
  try {
    const s = await db.settings.get();

    // 1) keep the Instagram token alive (refresh every 15 days)
    if (s.igToken && (!s.tokenUpdatedAt || Date.now() - Date.parse(s.tokenUpdatedAt) > 15 * 864e5)) {
      try {
        const t = await ig.refreshToken(s);
        if (t) { await db.settings.set({ igToken: t, tokenUpdatedAt: new Date().toISOString() }); await db.logs.add('info', '🔑 Instagram token refreshed'); }
      } catch (e) { await db.logs.add('error', e.message); }
    }

    const all = await db.videos.all();

    // 2) restart analysis that got stuck (server restarted mid-way)
    for (const v of all.filter((x) => x.status === 'analyzing' && Date.now() - Date.parse(x.analyzeStartedAt || x.updatedAt) > 15 * 60e3)) {
      queueAnalysis(v._id);
      result.actions.push('reanalyze ' + v._id);
    }

    // 3) containers being processed by Instagram
    const pub = all.find((v) => v.status === 'publishing');
    if (pub) {
      await stepPublishing(pub, s, result);
      return result;
    }

    if (s.paused) return result;

    // 4) start the next due video
    const due = all.filter((v) => v.status === 'scheduled' && v.scheduledAt && Date.parse(v.scheduledAt) <= Date.now())
      .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
    if (!due.length) return result;

    // Avoid bursts after downtime: respect at least ~half the min gap
    if (source !== 'post-now' && !due[0].pinned && s.lastPostedAt && Date.now() - Date.parse(s.lastPostedAt) < s.minGapMin * 0.5 * 60e3) {
      await replan();
      result.actions.push('replanned (too soon after last post)');
      return result;
    }

    const v = due[0];
    try {
      const caption = ai.composeCaption(v, s);
      const containerId = await ig.createReel(s, { videoUrl: storage.instagramUrl(v), caption, shareToFeed: s.shareToFeed });
      await db.videos.update(v._id, { status: 'publishing', containerId, publishStartedAt: new Date().toISOString(), finalCaption: caption });
      await db.logs.add('info', `🚀 Uploading to Instagram: "${v.title}"`, v._id);
      result.actions.push('container ' + containerId);
      if (due.length > 1) await replan();
    } catch (e) {
      await failOrRetry(v, e.message);
    }
    return result;
  } catch (e) {
    await db.logs.add('error', 'Tick error: ' + e.message);
    result.error = e.message;
    return result;
  } finally {
    busy = false;
  }
}

async function stepPublishing(v, s, result) {
  try {
    const st = await ig.containerStatus(s, v.containerId);
    const code = st.status_code;
    if (code === 'FINISHED') {
      const m = await ig.publish(s, v.containerId);
      const postedAt = new Date().toISOString();
      await db.videos.update(v._id, { status: 'posted', postedAt, mediaId: m.id, permalink: m.permalink, igThumb: m.thumb || null });
      await db.settings.set({ lastPostedAt: postedAt });
      await db.logs.add('success', `✅ Posted: "${v.title}" ${m.permalink || ''}`, v._id);
      result.actions.push('published ' + m.id);
      if (s.deleteAfterPost) { await storage.remove(v); await db.videos.update(v._id, { fileDeleted: true }); }
      // if the queue fell behind, spread it out again
      const all = await db.videos.all();
      if (all.some((x) => x.status === 'scheduled' && Date.parse(x.scheduledAt) < Date.now() + s.minGapMin * 60e3 * 0.5)) await replan();
    } else if (code === 'ERROR' || code === 'EXPIRED') {
      await failOrRetry(v, `Instagram processing ${code}: ${st.status || ''}`);
    } else if (code === 'PUBLISHED') {
      await db.videos.update(v._id, { status: 'posted', postedAt: new Date().toISOString() });
    } else if (Date.now() - Date.parse(v.publishStartedAt) > 45 * 60e3) {
      await failOrRetry(v, 'Instagram processing timeout (45 min)');
    } else {
      result.actions.push('waiting ' + code);
    }
  } catch (e) {
    await failOrRetry(v, e.message);
  }
}

async function failOrRetry(v, msg) {
  const attempts = (v.attempts || 0) + 1;
  if (attempts < 3) {
    const next = new Date(Date.now() + 15 * 60e3).toISOString();
    await db.videos.update(v._id, { status: 'scheduled', attempts, lastError: msg, scheduledAt: next, containerId: null });
    await db.logs.add('warn', `⚠️ Retry ${attempts}/3 in 15 min — "${v.title}": ${msg}`, v._id);
  } else {
    await db.videos.update(v._id, { status: 'failed', attempts, lastError: msg, containerId: null });
    await db.logs.add('error', `❌ Failed: "${v.title}": ${msg}`, v._id);
  }
}

module.exports = { tick, replan, appendToQueue, queueAnalysis, analyze, lastTick: () => lastTick };
