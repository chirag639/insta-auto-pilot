// Instagram Graph API — Reels publishing (Instagram API with Instagram Login, or Facebook Login)
const cfg = require('./config');

function creds(s) {
  return {
    token: s.igToken || cfg.ig.token,
    userId: s.igUserId || cfg.ig.userId,
    host: s.igHost || cfg.ig.host,
    version: cfg.ig.version,
  };
}

async function api(c, method, path, params = {}) {
  if (!c.token) throw new Error('Instagram access token set नहीं है (Settings → Instagram)');
  const url = new URL(`https://${c.host}/${c.version}/${path.replace(/^\//, '')}`);
  const body = new URLSearchParams({ ...params, access_token: c.token });
  let r;
  if (method === 'GET') {
    for (const [k, v] of body) url.searchParams.set(k, v);
    r = await fetch(url);
  } else {
    r = await fetch(url, { method, body });
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) {
    const e = j.error || {};
    const err = new Error(`Instagram: ${e.error_user_msg || e.message || r.status}`);
    err.code = e.code; err.subcode = e.error_subcode;
    throw err;
  }
  return j;
}

const DRY = () => cfg.dryRun;
const dryStore = new Map();

module.exports = {
  creds,
  isConfigured: (s) => !!creds(s).token,

  async profile(s) {
    const c = creds(s);
    if (DRY() && !c.token) return { id: 'dry', username: s.igUsername || 'demo_account', followers_count: 0, media_count: 0 };
    const fields = c.host.includes('facebook')
      ? 'id,username,name,followers_count,follows_count,media_count,profile_picture_url'
      : 'user_id,username,name,account_type,followers_count,follows_count,media_count,profile_picture_url';
    const me = await api(c, 'GET', c.host.includes('facebook') ? c.userId : 'me', { fields });
    return { ...me, id: me.user_id || me.id };
  },

  async media(s, limit = 50) {
    const c = creds(s);
    if (DRY() && !c.token) return [];
    const id = c.userId || (await module.exports.profile(s)).id;
    const out = [];
    let after = null;
    while (out.length < limit) {
      const params = { fields: 'id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count,thumbnail_url', limit: 50 };
      if (after) params.after = after;
      const j = await api(c, 'GET', `${id}/media`, params);
      out.push(...(j.data || []));
      after = j.paging && j.paging.cursors && j.paging.next ? j.paging.cursors.after : null;
      if (!after) break;
    }
    return out.slice(0, limit);
  },

  async reelViews(s, mediaId) {
    try {
      const j = await api(creds(s), 'GET', `${mediaId}/insights`, { metric: 'views,reach,saved,shares' });
      const o = {};
      (j.data || []).forEach((m) => (o[m.name] = m.values && m.values[0] ? m.values[0].value : m.total_value && m.total_value.value));
      return o;
    } catch { return null; }
  },

  async createReel(s, { videoUrl, caption, shareToFeed = true }) {
    const c = creds(s);
    if (DRY()) { const id = 'dry_' + Date.now(); dryStore.set(id, Date.now()); return id; }
    const id = c.userId || (await module.exports.profile(s)).id;
    const j = await api(c, 'POST', `${id}/media`, { media_type: 'REELS', video_url: videoUrl, caption, share_to_feed: String(shareToFeed) });
    return j.id;
  },

  // -> IN_PROGRESS | FINISHED | ERROR | EXPIRED | PUBLISHED
  async containerStatus(s, containerId) {
    if (DRY()) return { status_code: Date.now() - (dryStore.get(containerId) || 0) > 20000 ? 'FINISHED' : 'IN_PROGRESS' };
    return api(creds(s), 'GET', containerId, { fields: 'status_code,status' });
  },

  async publish(s, containerId) {
    if (DRY()) return { id: 'dry_media_' + Date.now(), permalink: 'https://www.instagram.com/reel/DRY-RUN/' };
    const c = creds(s);
    const id = c.userId || (await module.exports.profile(s)).id;
    const j = await api(c, 'POST', `${id}/media_publish`, { creation_id: containerId });
    let permalink = null, thumb = null;
    try { const m = await api(c, 'GET', j.id, { fields: 'permalink,thumbnail_url' }); permalink = m.permalink; thumb = m.thumbnail_url; } catch {}
    return { id: j.id, permalink, thumb };
  },

  async publishingLimit(s) {
    if (DRY()) return { used: 0, total: 100 };
    try {
      const c = creds(s);
      const id = c.userId || (await module.exports.profile(s)).id;
      const j = await api(c, 'GET', `${id}/content_publishing_limit`, { fields: 'config,quota_usage' });
      const d = (j.data || [])[0] || {};
      return { used: d.quota_usage || 0, total: (d.config && d.config.quota_total) || null };
    } catch { return null; }
  },

  // Instagram-Login long-lived tokens last 60 days; refresh keeps them alive.
  async refreshToken(s) {
    const c = creds(s);
    if (DRY() || !c.token || c.host.includes('facebook')) return null;
    const r = await fetch(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(c.token)}`);
    const j = await r.json();
    if (!r.ok || !j.access_token) throw new Error('Token refresh failed: ' + JSON.stringify(j.error || j).slice(0, 200));
    return j.access_token;
  },
};
