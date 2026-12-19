# 🚀 Insta AutoPilot

Bulk में videos डालो → **AI (Groq free / Claude) हर video देखकर title, caption, hashtags लिखता है** → app खुद **1–2 घंटे के random gap** पर Instagram Reels post करता रहता है।

## क्या-क्या करता है

| Feature | कैसे |
|---|---|
| Bulk upload | एक साथ 50+ videos, phone से भी (drag-drop / gallery से चुनो) |
| AI caption | AI video के frames देखता है + voiceover सुनता है → hook, caption, सवाल, CTA, 12 hashtags |
| Smart schedule | हर post के बीच min–max के बीच random gap (default 60–120 min), सिर्फ़ posting window में (default 8 AM – 11:30 PM IST), दिन की max limit |
| Auto post | Instagram Graph API से Reel publish, फेल हुआ तो 15 min बाद 3 बार retry |
| Control | Pause/Live, caption edit, खुद का time pin करना, ↑↓ order, "अभी post", AI से दोबारा लिखवाना, Review mode |
| Account analysis | followers, avg likes/comments, किस घंटे engagement ज़्यादा, top hashtags, top posts + **Claude strategy** → एक click में caption style apply |
| Token auto-refresh | Instagram token हर 15 दिन में अपने-आप refresh (60 दिन में expire नहीं होगा) |
| Storage साफ़ | post होने के बाद video Cloudinary से delete (setting से बंद कर सकते हो) |

---

## Setup (एक बार, ~30 मिनट)

### 1) Instagram token (सबसे ज़रूरी)
आपका account Professional (Creator/Business) होना चाहिए।

1. [developers.facebook.com](https://developers.facebook.com) → **My Apps → Create App** → type **Business**.
2. App में **Instagram** product add करो → **API setup with Instagram login**.
3. **App roles → Roles → Instagram Testers** में अपना Instagram username add करो → Instagram app में *Settings → Website permissions → Apps and websites → Tester invites* में **Accept** करो।
4. वापस *API setup with Instagram login* → **Generate token** → अपने account से login → permissions में `instagram_business_basic` और **`instagram_business_content_publish`** ज़रूर हों।
5. जो token मिले (`IGAA...` से शुरू) उसे copy कर लो। साथ में दिखने वाला Instagram **User ID** भी।

> आपका Facebook Page वाला पुराना setup (EAA… token) हो तो वो भी चलेगा — Settings में API "Facebook Login" चुनो और IG User ID डालो।

### 2) Cloudinary (videos रखने की जगह — free)
[cloudinary.com](https://cloudinary.com) पर free account → Dashboard पर **API environment variable** (`cloudinary://...`) copy करो।
Free plan में एक video **100MB** तक। Reels आमतौर पर इससे छोटी होती हैं।

### 3) MongoDB Atlas
जो आपके पास पहले से है, उसमें नया connection string (`mongodb+srv://...`) ले लो। Database अपने-आप `insta_autopilot` बनेगा।

### 4) AI key — FREE (Groq)
[console.groq.com](https://console.groq.com) → Google से login → **API Keys → Create** → `GROQ_API_KEY` में डालो।
Groq free में video के frames देखकर caption लिखता है **और voiceover भी सुनता है** (Whisper)। कोई पैसा नहीं।

### 5) (Optional, paid) Claude
`ANTHROPIC_API_KEY` डालोगे तो Groq की जगह Claude captions लिखेगा (~₹2–3 per caption)।

### 6) Render पर deploy
1. ये पूरा folder अपने GitHub पर नया repo बनाकर upload करो (जैसे `insta-autopilot`)।
2. Render → **New → Web Service** → repo चुनो। Build: `npm install`, Start: `npm start`।
3. **Environment** में `.env.example` वाली सारी values भरो।
4. Deploy → `https://आपका-app.onrender.com` खोलो → password डालकर login।

### 7) Scheduler को 24×7 जगाए रखो (Render free सो जाता है)
[cron-job.org](https://cron-job.org) पर free account → नया cron job:
- URL: `https://आपका-app.onrender.com/api/tick?key=आपका_CRON_KEY`
- Schedule: **हर 5 मिनट**

ये app को जगाए भी रखता है और due posts भी निकालता है।

---

## रोज़ का काम (बस 2 मिनट)
1. **Upload** tab → videos चुनो (optional note: "ये सब anime fights हैं")।
2. Claude caption लिखता है → video अपने-आप queue में schedule।
3. **Home** पर countdown दिखता है — अगला post कब और कौन सा।
4. कुछ बदलना हो → **Queue** → ✎ Edit।

पहली बार: **Analysis → Data लाओ → ✦ AI Strategy → "ये style captions में लगाओ"** — इससे captions आपके account के हिसाब से बनेंगे।

## Test mode
`DRY_RUN=true` रखोगे तो सब कुछ चलेगा पर Instagram पर सच में post नहीं होगा — पहले इसी से check कर लो।

## ध्यान रखने वाली बातें (Instagram की limits)
- API से **Instagram की library वाला trending music नहीं लगता** — जो audio video में है वही जाएगा। Music editing के वक़्त ही video में डाल दो।
- Video: MP4/MOV, H.264, 3 sec – 15 min, 9:16 best।
- 24 घंटे में API posts की limit है — Analysis tab में `API posts (24h)` दिखता है।
- Copyrighted characters/clips पर Instagram reach कम कर सकता है या हटा सकता है।

## अपने computer पर चलाना
```bash
npm install
cp .env.example .env   # values भरो
npm start              # http://localhost:3000
```
