// Video storage: Cloudinary (recommended, works on Render free) or local disk.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync, spawn } = require('child_process');
const cfg = require('./config');

const mode = cfg.storage;
const C = cfg.cloudinary;
const uploadDir = path.join(cfg.dataDir, 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });

let cloudinary = null;
if (mode === 'cloudinary') {
  cloudinary = require('cloudinary').v2;
  cloudinary.config({ cloud_name: C.cloudName, api_key: C.apiKey, api_secret: C.apiSecret, secure: true });
}

const hasFfmpeg = (() => {
  try { return spawnSync(cfg.ffmpeg, ['-version']).status === 0; } catch { return false; }
})();

function run(bin, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args);
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => { if (code === 0) return resolve(err); const e = new Error(err.slice(-400)); e.full = err; reject(e); });
    p.on('error', reject);
  });
}

// ---------- Cloudinary ----------
function signUpload() {
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { folder: C.folder, timestamp };
  const toSign = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&');
  const signature = crypto.createHash('sha1').update(toSign + C.apiSecret).digest('hex');
  return { cloudName: C.cloudName, apiKey: C.apiKey, folder: C.folder, timestamp, signature };
}

const cdn = (tx, publicId, ext) => `https://res.cloudinary.com/${C.cloudName}/video/upload/${tx ? tx + '/' : ''}${publicId}.${ext}`;

// ---------- Local ----------
async function probeDuration(file) {
  if (!hasFfmpeg) return null;
  try { await run(cfg.ffmpeg, ['-i', file]); } catch (e) {
    const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(e.full || e.message);
    if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3];
  }
  return null;
}

async function localFramesBase64(file, duration, n) {
  if (!hasFfmpeg) return [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frames-'));
  const out = [];
  const d = duration || 10;
  const offsets = spread(d, n);
  for (let i = 0; i < offsets.length; i++) {
    const f = path.join(dir, `f${i}.jpg`);
    try {
      await run(cfg.ffmpeg, ['-y', '-ss', offsets[i].toFixed(2), '-i', file, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', f]);
      out.push(fs.readFileSync(f).toString('base64'));
    } catch { /* skip frame */ }
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

function spread(duration, n) {
  const pts = n <= 3 ? [0.1, 0.45, 0.8] : [0.04, 0.2, 0.38, 0.56, 0.74, 0.92].slice(0, n);
  return pts.map((p) => Math.max(0.3, Math.min(duration - 0.3, duration * p)));
}

// ---------- Public API ----------
module.exports = {
  mode,
  hasFfmpeg,
  signUpload,

  // Called after the browser finished a direct upload to Cloudinary
  fromCloudinary(r) {
    return {
      storage: 'cloudinary',
      publicId: r.public_id,
      sourceUrl: r.secure_url,
      format: r.format,
      duration: r.duration || null,
      bytes: r.bytes || null,
      width: r.width || null,
      height: r.height || null,
      originalName: r.original_filename || r.public_id,
    };
  },

  // Called by multer route in local mode
  async fromLocal(file) {
    const ext = path.extname(file.originalname).toLowerCase() || '.mp4';
    const name = crypto.randomUUID() + ext;
    const dest = path.join(uploadDir, name);
    fs.renameSync(file.path, dest);
    const duration = await probeDuration(dest);
    let thumb = null;
    if (hasFfmpeg) {
      const t = dest + '.jpg';
      try { await run(cfg.ffmpeg, ['-y', '-ss', '1', '-i', dest, '-frames:v', '1', '-vf', 'scale=400:-2', t]); thumb = name + '.jpg'; } catch {}
    }
    return {
      storage: 'local', fileName: name, thumbFile: thumb, format: ext.slice(1),
      duration, bytes: file.size, originalName: path.basename(file.originalname, ext),
    };
  },

  thumbUrl(v) {
    if (v.storage === 'cloudinary') return cdn('so_1,w_360,c_limit', v.publicId, 'jpg');
    return v.thumbFile ? `/media/${v.thumbFile}` : null;
  },

  previewUrl(v) {
    if (v.storage === 'cloudinary') return v.sourceUrl;
    return `/media/${v.fileName}`;
  },

  // URL Instagram's servers will download the reel from (must be public)
  instagramUrl(v) {
    if (v.storage === 'cloudinary') {
      if (['mp4', 'mov'].includes((v.format || '').toLowerCase())) return v.sourceUrl;
      return cdn('vc_h264,ac_aac', v.publicId, 'mp4');
    }
    if (!cfg.publicUrl) throw new Error('PUBLIC_URL set नहीं है — local storage में Instagram को video का public link चाहिए');
    return `${cfg.publicUrl}/media/${v.fileName}`;
  },

  // Claude image blocks for a few frames of the video
  async frameBlocks(v, n = 6) {
    if (v.storage === 'cloudinary') {
      const d = v.duration || 10;
      return spread(d, n).map((s) => ({ type: 'image', source: { type: 'url', url: cdn(`so_${s.toFixed(1)},w_640,c_limit`, v.publicId, 'jpg') } }));
    }
    const b64 = await localFramesBase64(path.join(uploadDir, v.fileName), v.duration, n);
    return b64.map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } }));
  },

  // audio for speech-to-text: { url } (cloudinary) or { file } (local mp3 path)
  async audioSource(v) {
    if (v.storage === 'cloudinary') return { url: cdn('', v.publicId, 'mp3') };
    if (!hasFfmpeg) return null;
    const out = path.join(os.tmpdir(), v._id + '.mp3');
    await run(cfg.ffmpeg, ['-y', '-i', path.join(uploadDir, v.fileName), '-vn', '-ac', '1', '-b:a', '64k', out]);
    return { file: out };
  },

  async remove(v) {
    try {
      if (v.storage === 'cloudinary' && v.publicId) await cloudinary.uploader.destroy(v.publicId, { resource_type: 'video', invalidate: true });
      if (v.storage === 'local') {
        for (const f of [v.fileName, v.thumbFile]) if (f) fs.rmSync(path.join(uploadDir, f), { force: true });
      }
    } catch (e) { /* ignore */ }
  },

  uploadDir,
};
