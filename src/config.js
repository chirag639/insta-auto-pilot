const path = require('path');
const crypto = require('crypto');
const env = process.env;

function parseCloudinaryUrl(u) {
  // cloudinary://API_KEY:API_SECRET@CLOUD_NAME
  const m = /^cloudinary:\/\/([^:]+):([^@]+)@(.+)$/.exec(u || '');
  return m ? { apiKey: m[1], apiSecret: m[2], cloudName: m[3] } : null;
}

const fromUrl = parseCloudinaryUrl(env.CLOUDINARY_URL);
const cloudinary = {
  cloudName: env.CLOUDINARY_CLOUD_NAME || (fromUrl && fromUrl.cloudName) || '',
  apiKey: env.CLOUDINARY_API_KEY || (fromUrl && fromUrl.apiKey) || '',
  apiSecret: env.CLOUDINARY_API_SECRET || (fromUrl && fromUrl.apiSecret) || '',
  folder: env.CLOUDINARY_FOLDER || 'insta-autopilot',
};

const appPassword = env.APP_PASSWORD || '';
const secret = env.SESSION_SECRET || crypto.createHash('sha256').update('iap:' + appPassword + ':' + (env.MONGODB_URI || '')).digest('hex');

module.exports = {
  port: Number(env.PORT) || 3000,
  appPassword,
  secret,
  // ping key for /api/tick — auto-derived if CRON_KEY not set (shown in dashboard → Settings → System)
  cronKey: env.CRON_KEY || (appPassword ? crypto.createHmac('sha256', secret).update('cron').digest('hex').slice(0, 20) : ''),
  mongoUri: env.MONGODB_URI || '',
  dataDir: env.DATA_DIR || path.join(__dirname, '..', 'data'),
  publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, ''),
  storage: cloudinary.cloudName && cloudinary.apiKey && cloudinary.apiSecret ? 'cloudinary' : 'local',
  cloudinary,
  anthropicKey: env.ANTHROPIC_API_KEY || '',
  claudeModel: env.CLAUDE_MODEL || 'claude-sonnet-5-5',
  groqKey: env.GROQ_API_KEY || '',
  groqModel: env.GROQ_MODEL || 'qwen/qwen3.6-27b',
  groqSttModel: env.GROQ_STT_MODEL || 'whisper-large-v3-turbo',
  elevenKey: env.ELEVENLABS_API_KEY || '',
  sttModel: env.ELEVENLABS_STT_MODEL || 'scribe_v1',
  ig: {
    token: env.IG_ACCESS_TOKEN || '',
    userId: env.IG_USER_ID || '',
    host: env.IG_API_HOST || 'graph.instagram.com',
    version: env.IG_API_VERSION || 'v23.0',
  },
  ffmpeg: env.FFMPEG_PATH || 'ffmpeg',
  dryRun: env.DRY_RUN === 'true',
  tz: env.TIMEZONE || 'Asia/Kolkata',
};
