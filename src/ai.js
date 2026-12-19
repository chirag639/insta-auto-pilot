// AI brain: Claude writes title / caption / hashtags; ElevenLabs (optional) transcribes the voiceover.
const fs = require('fs');
const cfg = require('./config');
const storage = require('./storage');

// Provider: Claude (paid) if ANTHROPIC_API_KEY, otherwise Groq (free plan) if GROQ_API_KEY.
const provider = () => (cfg.anthropicKey ? 'claude' : cfg.groqKey ? 'groq' : null);
const maxFrames = () => (provider() === 'groq' ? 3 : 6);

async function claude({ system, content, maxTokens = 1500 }) {
  if (provider() === 'groq') return groq({ system, content, maxTokens });
  if (!cfg.anthropicKey) throw new Error('AI key set नहीं है (GROQ_API_KEY या ANTHROPIC_API_KEY)');
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': cfg.anthropicKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: cfg.claudeModel, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Claude: ' + ((j.error && j.error.message) || r.status));
  return (j.content || []).map((c) => c.text || '').join('');
}

async function groq({ system, content, maxTokens }) {
  const parts = content.map((b) => {
    if (b.type === 'text') return { type: 'text', text: b.text };
    const url = b.source.type === 'url' ? b.source.url : `data:${b.source.media_type};base64,${b.source.data}`;
    return { type: 'image_url', image_url: { url } };
  });
  const call = async (extra) => {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + cfg.groqKey, 'content-type': 'application/json' },
      body: JSON.stringify({ model: cfg.groqModel, max_completion_tokens: maxTokens + 800, temperature: 0.7, ...extra,
        messages: [{ role: 'system', content: system }, { role: 'user', content: parts }] }),
    });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok, j, status: r.status };
  };
  let res = await call({ reasoning_effort: 'none' });
  if (!res.ok && res.status === 400) res = await call({});
  if (!res.ok) throw new Error('Groq: ' + ((res.j.error && res.j.error.message) || res.status));
  const text = (res.j.choices && res.j.choices[0] && res.j.choices[0].message.content) || '';
  return text.replace(/<think>[\s\S]*?<\/think>/g, '');
}

function parseJson(text) {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) throw new Error('Claude ने JSON नहीं लौटाया');
  return JSON.parse(m[0]);
}

async function transcribe(v) {
  if (!cfg.elevenKey && !cfg.groqKey) return '';
  const src = await storage.audioSource(v).catch(() => null);
  if (!src) return '';
  let audio;
  if (src.url) {
    const r = await fetch(src.url);
    if (!r.ok) return '';
    audio = new Blob([await r.arrayBuffer()], { type: 'audio/mpeg' });
  } else {
    audio = new Blob([fs.readFileSync(src.file)], { type: 'audio/mpeg' });
    fs.rmSync(src.file, { force: true });
  }
  const fd = new FormData();
  fd.append('file', audio, 'audio.mp3');
  let r;
  if (cfg.elevenKey) {
    fd.append('model_id', cfg.sttModel);
    r = await fetch('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': cfg.elevenKey }, body: fd });
  } else {
    fd.append('model', cfg.groqSttModel);
    fd.append('response_format', 'json');
    r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', headers: { authorization: 'Bearer ' + cfg.groqKey }, body: fd });
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Speech-to-text: ' + JSON.stringify(j.detail || j.error || j).slice(0, 200));
  return (j.text || '').trim().slice(0, 3000);
}

const cleanTag = (t) => '#' + String(t).replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '').toLowerCase();

function normaliseHashtags(list, always, count) {
  const tags = [];
  const push = (t) => { const c = cleanTag(t); if (c.length > 2 && !tags.includes(c)) tags.push(c); };
  String(always || '').split(/[\s,]+/).filter(Boolean).forEach(push);
  (list || []).forEach(push);
  return tags.slice(0, Math.min(30, Math.max(count || 12, 3)));
}

function fallbackCaption(v, s) {
  const title = (v.originalName || 'New reel').replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    title,
    hook: `${title} 🔥`,
    body: 'Ye dekh ke bolo — kaisa laga? 👇',
    hashtags: normaliseHashtags([], s.alwaysHashtags, s.hashtagCount),
    summary: 'AI key nahi thi — basic caption bana.',
    fallback: true,
  };
}

async function generateCaption(v, s, ctx = {}) {
  if (!provider()) return fallbackCaption(v, s);

  let transcript = '';
  try { transcript = await transcribe(v); } catch (e) { ctx.warn && ctx.warn(e.message); }
  const frames = await storage.frameBlocks(v, maxFrames()).catch(() => []);

  const system = `You are the head of content for the Instagram account @${s.igUsername || 'the creator'}.
You write captions that make Reels go viral and get comments, in the creator's own voice.

ACCOUNT PROFILE
- Niche: ${s.niche}
- Voice: ${s.brandVoice}
- Caption language: ${s.language}
- Standard CTA: ${s.cta}
${s.profileAnalysis && s.profileAnalysis.summary ? '- What works on this account: ' + s.profileAnalysis.summary : ''}

RULES
- Look carefully at the video frames (and the voiceover transcript if given). Describe only what is really in the video; never invent facts, prices or claims.
- "title": 3-7 word title of the reel (used inside the app and as the first idea of the hook).
- "hook": first caption line, max 90 characters, scroll-stopping, 1 emoji max. This line is all people see before "more".
- "body": 2-4 short lines (use \\n between lines), adds context/value, ends with ONE question that invites comments. Then the CTA line. No hashtags in body.
- "hashtags": ${s.hashtagCount} hashtags WITHOUT the # sign, lowercase, no spaces. Mix: 3 broad, 5 medium, rest very specific to THIS video. No banned/spammy tags (no fyp, no follow4follow, no like4like). Don't repeat the always-used tags: ${s.alwaysHashtags}.
- Avoid repeating these recent titles/hooks: ${(ctx.recentTitles || []).join(' | ') || 'none'}.
- "summary": one line describing what the video shows (English).
Return ONLY a JSON object: {"title":"","hook":"","body":"","hashtags":[],"summary":""}`;

  const content = [
    ...frames,
    {
      type: 'text',
      text: `Video file name: ${v.originalName || '-'}
Duration: ${v.duration ? Math.round(v.duration) + 's' : 'unknown'}
${v.userNote ? 'Creator note about this video: ' + v.userNote : ''}
${transcript ? 'Voiceover transcript:\n' + transcript : 'No voiceover transcript available.'}
${ctx.examples && ctx.examples.length ? '\nBest performing past captions (match this style, not the words):\n- ' + ctx.examples.join('\n- ') : ''}

Write the caption package now.`,
    },
  ];

  const out = parseJson(await claude({ system, content, maxTokens: 1200 }));
  return {
    title: String(out.title || '').slice(0, 80) || fallbackCaption(v, s).title,
    hook: String(out.hook || '').slice(0, 150),
    body: String(out.body || '').slice(0, 1200),
    hashtags: normaliseHashtags(out.hashtags, s.alwaysHashtags, s.hashtagCount),
    summary: String(out.summary || '').slice(0, 300),
    transcript,
    fallback: false,
  };
}

function composeCaption(v, s) {
  const parts = [];
  if (v.hook) parts.push(v.hook);
  if (v.body) parts.push(v.body);
  if (s.cta && v.body && !v.body.includes(s.cta)) parts.push(s.cta);
  const tags = (v.hashtags || []).slice(0, 30).join(' ');
  let cap = parts.join('\n\n');
  if (tags) cap += '\n.\n.\n' + tags;
  return cap.slice(0, 2200);
}

async function analyzeAccount(stats, s) {
  const system = `You are a senior Instagram growth strategist for Indian creators. Reply in simple Hindi (Devanagari) for text fields, but keep hashtags/CTA as they would appear on Instagram.
Return ONLY JSON:
{"summary":"2-3 lines what the account is and what works","score":0-100,
 "problems":["..."],"actions":["..."],
 "brand":{"niche":"","brandVoice":"","language":"","cta":"","alwaysHashtags":"#a #b #c"},
 "bestHours":["HH:MM", "..."], "postsPerDay": number}`;
  const text = `Account stats (times in ${cfg.tz}):\n${JSON.stringify(stats, null, 1).slice(0, 12000)}\n\nCurrent settings: niche=${s.niche}; voice=${s.brandVoice}; cta=${s.cta}`;
  return parseJson(await claude({ system, content: [{ type: 'text', text }], maxTokens: 1500 }));
}

module.exports = { generateCaption, composeCaption, analyzeAccount, provider, hasKey: () => !!provider(), hasStt: () => !!(cfg.elevenKey || cfg.groqKey), modelName: () => (provider() === 'groq' ? 'Groq ' + cfg.groqModel : provider() === 'claude' ? 'Claude ' + cfg.claudeModel : '') };
