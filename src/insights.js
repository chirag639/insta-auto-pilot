// Turns the account's recent posts into numbers: best hours, engagement, hashtags, caption habits.
const { DateTime } = require('luxon');
const cfg = require('./config');

function compute(profile, media) {
  const posts = media.map((m) => {
    const t = DateTime.fromISO(m.timestamp).setZone(cfg.tz);
    const caption = m.caption || '';
    const tags = caption.match(/#[\p{L}\p{N}_]+/gu) || [];
    const text = caption.replace(/#[\p{L}\p{N}_]+/gu, '').trim();
    return {
      id: m.id, permalink: m.permalink, type: m.media_product_type || m.media_type, thumb: m.thumbnail_url || null,
      at: t.toISO(), hour: t.hour, weekday: t.weekdayShort,
      likes: m.like_count || 0, comments: m.comments_count || 0,
      eng: (m.like_count || 0) + 3 * (m.comments_count || 0),
      tags: tags.map((x) => x.toLowerCase()), textLen: text.length, caption: caption.slice(0, 300),
    };
  });

  const n = posts.length || 1;
  const avg = (k) => +(posts.reduce((a, p) => a + p[k], 0) / n).toFixed(1);

  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, posts: 0, avgEng: 0 }));
  posts.forEach((p) => { hours[p.hour].posts++; hours[p.hour].avgEng += p.eng; });
  hours.forEach((h) => (h.avgEng = h.posts ? +(h.avgEng / h.posts).toFixed(1) : 0));

  const tagCount = {};
  posts.forEach((p) => p.tags.forEach((t) => (tagCount[t] = (tagCount[t] || 0) + 1)));
  const topTags = Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([tag, count]) => ({ tag, count }));

  const days = posts.length > 1 ? Math.max(1, (Date.parse(posts[0].at) - Date.parse(posts[posts.length - 1].at)) / 864e5) : 1;
  const top = [...posts].sort((a, b) => b.eng - a.eng).slice(0, 5);

  return {
    profile: profile ? { username: profile.username, followers: profile.followers_count, following: profile.follows_count, mediaCount: profile.media_count, picture: profile.profile_picture_url || null } : null,
    analysedPosts: posts.length,
    postsPerDay: +(posts.length / days).toFixed(1),
    avgLikes: avg('likes'), avgComments: avg('comments'),
    engagementRate: profile && profile.followers_count ? +((avg('likes') + avg('comments')) / profile.followers_count * 100).toFixed(2) : null,
    captionNoText: posts.filter((p) => p.textLen < 10).length,
    avgHashtags: +(posts.reduce((a, p) => a + p.tags.length, 0) / n).toFixed(1),
    hours, topTags,
    topPosts: top.map((p) => ({ permalink: p.permalink, likes: p.likes, comments: p.comments, caption: p.caption, thumb: p.thumb, at: p.at })),
    recent: posts.slice(0, 12).map((p) => ({ at: p.at, likes: p.likes, comments: p.comments, caption: p.caption.slice(0, 120), permalink: p.permalink, thumb: p.thumb })),
  };
}

module.exports = { compute };
