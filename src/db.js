// Storage layer: MongoDB (production) or a local JSON file (if MONGODB_URI is empty).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cfg = require('./config');

const DEFAULT_SETTINGS = {
  _id: 'main',
  // schedule
  minGapMin: 60,
  maxGapMin: 120,
  windowStart: '08:00',
  windowEnd: '23:30',
  dailyCap: 10,
  paused: false,
  autoApprove: true,
  deleteAfterPost: true,
  shareToFeed: true,
  // brand / caption style
  language: 'Hinglish (Roman Hindi + English)',
  niche: 'AI anime & cinematic AI videos (Higgsfield, Claude, AI tools)',
  brandVoice: 'Energetic, curious, short punchy lines, 1-3 emojis, ends with a question to get comments',
  cta: 'Follow for daily AI videos 🔥',
  alwaysHashtags: '#ai #aivideo #higgsfield',
  hashtagCount: 12,
  profileAnalysis: null,
  // instagram credentials (can be set from dashboard; env is fallback)
  igToken: '',
  igUserId: '',
  igUsername: '',
  igHost: '',
  tokenUpdatedAt: null,
  lastPostedAt: null,
};

let mode = 'json';
let mongo = null; // { videos, settings, logs }
let state = { videos: [], settings: { ...DEFAULT_SETTINGS }, logs: [] };
let file;
let saveTimer = null;

function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  }, 150);
}

async function init() {
  if (cfg.mongoUri) {
    const { MongoClient } = require('mongodb');
    const client = new MongoClient(cfg.mongoUri);
    await client.connect();
    const d = client.db(process.env.MONGODB_DB || 'insta_autopilot');
    mongo = { videos: d.collection('videos'), settings: d.collection('settings'), logs: d.collection('logs') };
    await mongo.videos.createIndex({ status: 1, scheduledAt: 1 });
    await mongo.logs.createIndex({ at: -1 });
    mode = 'mongo';
  } else {
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    file = path.join(cfg.dataDir, 'db.json');
    if (fs.existsSync(file)) {
      const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
      state = { videos: loaded.videos || [], logs: loaded.logs || [], settings: { ...DEFAULT_SETTINGS, ...(loaded.settings || {}) } };
    }
  }
  return mode;
}

const clone = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));

const videos = {
  async all() {
    if (mode === 'mongo') return mongo.videos.find({}).sort({ createdAt: -1 }).toArray();
    return clone(state.videos).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  },
  async get(id) {
    if (mode === 'mongo') return mongo.videos.findOne({ _id: id });
    return clone(state.videos.find((v) => v._id === id));
  },
  async insert(doc) {
    const now = new Date().toISOString();
    const v = { _id: crypto.randomUUID(), createdAt: now, updatedAt: now, ...doc };
    if (mode === 'mongo') await mongo.videos.insertOne(v);
    else { state.videos.push(v); saveSoon(); }
    return clone(v);
  },
  async update(id, patch) {
    patch = { ...patch, updatedAt: new Date().toISOString() };
    if (mode === 'mongo') {
      const r = await mongo.videos.findOneAndUpdate({ _id: id }, { $set: patch }, { returnDocument: 'after' });
      return r && (r.value !== undefined ? r.value : r);
    }
    const v = state.videos.find((x) => x._id === id);
    if (!v) return null;
    Object.assign(v, patch);
    saveSoon();
    return clone(v);
  },
  async remove(id) {
    if (mode === 'mongo') return mongo.videos.deleteOne({ _id: id });
    state.videos = state.videos.filter((v) => v._id !== id);
    saveSoon();
  },
};

const settings = {
  async get() {
    if (mode === 'mongo') {
      const s = await mongo.settings.findOne({ _id: 'main' });
      return { ...DEFAULT_SETTINGS, ...(s || {}) };
    }
    return clone(state.settings);
  },
  async set(patch) {
    delete patch._id;
    if (mode === 'mongo') {
      await mongo.settings.updateOne({ _id: 'main' }, { $set: patch }, { upsert: true });
      return settings.get();
    }
    Object.assign(state.settings, patch);
    saveSoon();
    return clone(state.settings);
  },
};

const logs = {
  async add(level, msg, videoId) {
    const entry = { _id: crypto.randomUUID(), at: new Date().toISOString(), level, msg: String(msg).slice(0, 1000), videoId: videoId || null };
    console.log(`[${level}] ${entry.msg}`);
    if (mode === 'mongo') {
      await mongo.logs.insertOne(entry);
    } else {
      state.logs.unshift(entry);
      state.logs = state.logs.slice(0, 500);
      saveSoon();
    }
  },
  async recent(n = 100) {
    if (mode === 'mongo') return mongo.logs.find({}).sort({ at: -1 }).limit(n).toArray();
    return clone(state.logs.slice(0, n));
  },
};

module.exports = { init, videos, settings, logs, mode: () => mode, DEFAULT_SETTINGS };
