/**
 * Records the evaluation walkthrough of SentiMed as video clips, one per section, against the
 * running app (frontend :5173 -> backend -> real model service :8000) and the seeded demo accounts.
 *
 *   cd backend && npm run demo:reset -- --apply      # fresh demo data first (every run changes it)
 *   cd e2e && node demo/record-demo.js                # all sections
 *   node demo/record-demo.js --only 02,03             # selected sections
 *
 * Output: e2e/artifacts/demo/<nn>-<section>.mp4 (+ .webm originals) and sections.json with the
 * clip lengths. 1920x1080, every action followed by a ~700 ms beat, visible typing, a drawn mouse
 * cursor (headless recordings have none). The voice section feeds a WAV file to Chrome's fake
 * microphone, so the real recorder -> Whisper -> SoulScribe + WavLM -> fusion path runs.
 *
 * Plain JS with playwright-core and the installed Chrome, like the other e2e scripts.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright-core');

const FRONTEND = process.env.DEMO_FRONTEND_URL || 'http://localhost:5173';
const MODEL = process.env.DEMO_MODEL_URL || 'http://localhost:8000';
const OUT = path.resolve(__dirname, '..', 'artifacts', 'demo');
const PROFILES = path.join(OUT, '_profiles');
const CLIPS = path.resolve(__dirname, 'clips');
const STEP = Number(process.env.DEMO_STEP_MS || 700);       // beat after every action
const TYPE_DELAY = Number(process.env.DEMO_TYPE_MS || 45);  // per character
const SIZE = { width: 1920, height: 1080 };

// Same password as backend/scripts/demo-seed.js: DEMO_ACCOUNT_PASSWORD from the environment or
// backend/.env (git-ignored); it is never stored in the repository.
const PASSWORD = process.env.DEMO_ACCOUNT_PASSWORD || (() => {
  const envFile = path.resolve(__dirname, '..', '..', 'backend', '.env');
  const line = fs.existsSync(envFile) && fs.readFileSync(envFile, 'utf8').split(/\r?\n/).find((l) => l.startsWith('DEMO_ACCOUNT_PASSWORD='));
  const value = line ? line.slice('DEMO_ACCOUNT_PASSWORD='.length).trim() : '';
  if (!value) throw new Error('Set DEMO_ACCOUNT_PASSWORD in backend/.env (the demo accounts password).');
  return value;
})();
const ACCOUNTS = {
  patient: 'demo.patient@sentimed-demo.example.com',
  doctor: 'demo.doctor@sentimed-demo.example.com',
  admin: 'demo.admin@sentimed-demo.example.com'
};
const TEXT_ENTRY = "I'm really nervous about my job interview on Monday. I keep thinking I will forget everything they ask me.";
const VOICE_CLIP = path.join(CLIPS, 'demo-voice-conflict-sad-words-angry-voice.wav');
const COMPANION_MSG = "I've been feeling overwhelmed with work and studies this week.";

/* ----------------------------------------------------------------- helpers */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Visible cursor + click ripple, injected into every page
const CURSOR_SCRIPT = `
(() => {
  if (window.__demoCursor) return; window.__demoCursor = true;
  const add = () => {
    const c = document.createElement('div');
    c.style.cssText = 'position:fixed;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;'
      + 'background:rgba(46,125,98,.35);border:2px solid #2E7D62;z-index:2147483647;pointer-events:none;transition:transform .08s';
    document.body.appendChild(c);
    document.addEventListener('mousemove', (e) => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
    document.addEventListener('mousedown', () => { c.style.transform = 'scale(.7)'; }, true);
    document.addEventListener('mouseup', () => { c.style.transform = 'scale(1)'; }, true);
  };
  if (document.body) add(); else document.addEventListener('DOMContentLoaded', add);
})();`;

function demoPage(page) {
  const beat = (ms = STEP) => page.waitForTimeout(ms);
  return {
    page,
    beat,
    async hold(ms) { await page.waitForTimeout(ms); },
    async click(locator, { pause = STEP } = {}) {
      await locator.waitFor({ state: 'visible', timeout: 60000 });
      await locator.scrollIntoViewIfNeeded();
      const box = await locator.boundingBox();
      if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 18 });
      await beat(250);
      await locator.click();
      await beat(pause);
    },
    async type(locator, text) {
      await this.click(locator, { pause: 300 });
      await locator.pressSequentially(text, { delay: TYPE_DELAY });
      await beat();
    },
    async nav(label) {
      await this.click(page.getByRole('button', { name: label, exact: true }).first(), { pause: 1200 });
    },
    /** Smoothly scrolls the window or the app's scrolling main area. */
    async scroll(dy, ms = 1400) {
      await page.evaluate(async ({ dy, ms }) => {
        const scroller = [...document.querySelectorAll('main, [class*="content"], body, html')]
          .find((el) => el.scrollHeight > el.clientHeight + 10 && getComputedStyle(el).overflowY !== 'visible') || document.scrollingElement;
        const start = scroller.scrollTop;
        const t0 = performance.now();
        await new Promise((resolve) => {
          const tick = (t) => {
            const k = Math.min(1, (t - t0) / ms);
            scroller.scrollTop = start + dy * (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
            if (k < 1) requestAnimationFrame(tick); else resolve();
          };
          requestAnimationFrame(tick);
        });
      }, { dy, ms });
      await beat(500);
    },
    async scrollTo(locator) {
      await locator.waitFor({ state: 'visible', timeout: 60000 });
      await locator.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }));
      await beat(1200);
    }
  };
}

async function signIn(d, email, tab = 'Patient') {
  const { page } = d;
  await page.goto(FRONTEND);
  await page.locator('input[type="email"]').first().waitFor();
  await d.hold(1500);
  if (tab !== 'Patient') await d.click(page.getByRole('button', { name: tab, exact: true }));
  await d.type(page.locator('input[type="email"]').first(), email);
  await d.type(page.locator('input[type="password"]').first(), PASSWORD);
  await d.click(page.getByRole('button', { name: /Sign In as/ }));
  await page.getByRole('button', { name: /Sign Out/ }).first().waitFor({ timeout: 60000 });
  await d.hold(1500);
}

async function signOut(d) {
  await d.click(d.page.getByRole('button', { name: /Sign Out/ }).first(), { pause: 1500 });
  await d.page.locator('input[type="email"]').first().waitFor({ timeout: 30000 });
  await d.hold(1500);
}

/* ----------------------------------------------------------------- warm-up */
async function post(url, body, form) {
  const res = await fetch(url, form ? { method: 'POST', body: form } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

async function warmUp() {
  const health = await fetch(`${MODEL}/health`).then((r) => r.json());
  const m = health.models || {};
  console.log(`Model service: text=${m.text_model} voice=${m.audio_wavlm} whisper=${m.whisper} llm=${m.llm_model} embedder=${m.embedder}`);
  if (m.text_model !== 'soulscribe-v8' || !m.audio_wavlm || !m.whisper || !m.llm || !m.embedder) {
    throw new Error('Not every model is live; refusing to record. Check the model service log.');
  }
  const t0 = Date.now();
  // Same requests the demo will make, so GPU kernels are loaded and the LLM answer for the
  // demo text is already computed (the service caches analysis per text).
  await post(`${MODEL}/api/analysis/emotions`, { content: TEXT_ENTRY });
  await post(`${MODEL}/api/analysis/reflection`, { content: TEXT_ENTRY, primary_emotion: 'nervousness' });
  await post(`${MODEL}/api/analysis/reflection`, { content: COMPANION_MSG });
  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(VOICE_CLIP)], { type: 'audio/wav' }), 'warm.wav');
  const audio = await post(`${MODEL}/api/analysis/audio`, null, form);
  console.log(`Warm-up done in ${((Date.now() - t0) / 1000).toFixed(1)} s (voice clip -> ${audio.decision}: words ${audio.text_says}, voice ${audio.voice_says})`);
}

/* ----------------------------------------------------------------- sections */
const SECTIONS = [
  {
    id: '01', name: 'login-dashboard', role: 'patient', fresh: true,
    async run(d) {
      await signIn(d, ACCOUNTS.patient);
      await d.page.getByText(/Welcome back|Dashboard/).first().waitFor();
      await d.hold(3000);
      await d.scroll(600, 2200);
      await d.hold(2500);
      await d.scroll(700, 2200);
      await d.hold(2500);
      await d.scroll(-1300, 1800);
      await d.hold(1000);
    }
  },
  {
    id: '02', name: 'journal-text-entry', role: 'patient',
    async run(d) {
      const { page } = d;
      await d.nav('Journal & Diary');
      await d.hold(1500);
      await d.click(page.getByRole('button', { name: /Anxious/ }).first()); // the writer's own mood
      await d.type(page.getByPlaceholder(/What is on your mind today|Reply to SoulScribe/), TEXT_ENTRY);
      await d.hold(1000);
      await d.click(page.getByRole('button', { name: /Save Entry|Reflect with SoulScribe|^Reply$/ }));
      const card = page.locator('.card', { hasText: 'job interview on Monday' })
        .filter({ has: page.locator('button[title="Delete entry"]') }).first();
      await card.waitFor({ timeout: 90000 });
      await d.scrollTo(card);
      await d.hold(2500);
      await d.click(card.getByRole('button', { name: /Show model scores/ }), { pause: 1200 });
      await d.scrollTo(card.getByText(/Core emotions from your words/));
      await d.hold(4000);
      await d.scrollTo(card.getByText(/CBT prompt:/));
      await d.hold(3500);
    }
  },
  {
    id: '03', name: 'voice-entry-fusion', role: 'patient', audio: VOICE_CLIP,
    async run(d) {
      const { page } = d;
      await d.nav('Journal & Diary');
      await d.hold(1200);
      await d.click(page.getByRole('button', { name: /Speak/ }));
      await d.hold(1200);
      await d.click(page.getByRole('button', { name: 'Start recording' }));
      await d.hold(7000); // the clip is ~5.5 s of speech
      await d.click(page.getByRole('button', { name: 'Stop recording' }));
      await d.hold(1200);
      await d.click(page.getByRole('button', { name: /Analyse & Save/ }));
      const card = page.locator('.card', { hasText: 'Your voice and your words' })
        .filter({ has: page.locator('button[title="Delete entry"]') }).first();
      await card.waitFor({ timeout: 120000 });
      await d.scrollTo(card);
      await d.hold(3500);
      await d.click(card.getByRole('button', { name: /Show model scores/ }), { pause: 1200 });
      await d.scrollTo(card.getByText(/Voice \+ words fused/));
      await d.hold(5500);
    }
  },
  {
    id: '04', name: 'mood-insights', role: 'patient',
    async run(d) {
      const { page } = d;
      await d.nav('Mood & Insights');
      await page.getByText('Emotion Scoreboard').waitFor({ timeout: 60000 });
      await d.hold(3000);
      await d.scrollTo(page.getByText('Emotion Scoreboard'));
      await d.hold(4000);
      await d.scrollTo(page.getByText('Observed Emotional Patterns'));
      await d.hold(3500);
      await d.scrollTo(page.getByText('Remembered Patterns'));
      await page.getByText(/^The user /).first().waitFor({ timeout: 30000 });
      await d.hold(5000);
    }
  },
  {
    id: '06', name: 'companion-care-logout', role: 'patient',
    async run(d) {
      const { page } = d;
      await d.nav('AI Companion');
      await d.hold(1500);
      await d.type(page.getByPlaceholder(/Share what you are feeling|Type or tap the mic/), COMPANION_MSG);
      await d.click(page.getByRole('button', { name: /^Send$/ }), { pause: 500 });
      const typing = page.getByText('SentiMed AI is generating a CBT reflection...');
      await typing.waitFor({ timeout: 5000 }).catch(() => {});
      await typing.waitFor({ state: 'hidden', timeout: 90000 });
      await d.hold(6000);
      await d.nav('Appointments');
      await page.getByText('Dr. Ananya Rao').first().waitFor({ timeout: 30000 });
      await d.hold(4000);
      await d.nav('Care Team Messages');
      await page.getByText(/How is the new sleep routine going/).first().waitFor({ timeout: 30000 });
      await d.hold(4000);
      await signOut(d);
    }
  },
  {
    id: '07', name: 'doctor-portal', role: 'doctor', fresh: true,
    async run(d) {
      const { page } = d;
      await signIn(d, ACCOUNTS.doctor, 'Doctor');
      await page.getByText('Maya Sharma').first().waitFor({ timeout: 60000 });
      await d.hold(3500);
      await d.nav('Doctor Safety Center');
      await page.getByText('Patient: Maya Sharma').first().waitFor({ timeout: 60000 });
      await d.hold(4000);
      await d.click(page.getByRole('button', { name: /Mark Reviewed/ }).first());
      await d.type(page.getByPlaceholder(/Document the follow-up/), 'Called Maya, reviewed her safety plan; she is doing better and has a follow-up booked.');
      await d.click(page.getByRole('button', { name: /Confirm Reviewed/ }));
      await page.getByText('Alert Reviewed').waitFor();
      await d.hold(2500);
      await d.nav('Shared Journals');
      await page.getByText(/presentation went/).first().waitFor({ timeout: 30000 });
      await d.hold(4000);
      await d.scroll(700, 2200);
      await d.hold(3500);
      await d.nav('Appointments');
      await page.getByText('Maya Sharma').first().waitFor({ timeout: 30000 });
      await d.hold(3500);
      await signOut(d);
    }
  },
  {
    id: '08', name: 'admin-portal', role: 'admin', fresh: true,
    async run(d) {
      const { page } = d;
      await signIn(d, ACCOUNTS.admin, 'Admin');
      await page.getByText('System Administrator Hub').waitFor({ timeout: 60000 });
      await d.hold(3000);
      await d.scroll(600, 2000);
      await d.hold(3500);
      await d.nav('Users & Roles');
      await page.getByText('Maya Sharma').first().waitFor({ timeout: 30000 });
      await d.hold(3500);
      await d.nav('Audit & Security Logs');
      await page.getByText('SET_ROLE').first().waitFor({ timeout: 30000 });
      await d.hold(3500);
      await signOut(d);
    }
  }
];

/* ----------------------------------------------------------------- recording */
function toMp4(webm, mp4) {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4]);
}
const duration = (file) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim());

async function record(section) {
  const profile = path.join(PROFILES, section.role);
  if (section.fresh) fs.rmSync(profile, { recursive: true, force: true });
  const rawDir = path.join(OUT, '_raw', section.id);
  fs.rmSync(rawDir, { recursive: true, force: true });
  const args = ['--force-device-scale-factor=1', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];
  if (section.audio) args.push(`--use-file-for-fake-audio-capture=${section.audio}%noloop`);
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chrome', headless: true, args, viewport: SIZE, screen: SIZE,
    recordVideo: { dir: rawDir, size: SIZE }, permissions: ['microphone']
  });
  await ctx.addInitScript(CURSOR_SCRIPT);
  const page = ctx.pages()[0] || (await ctx.newPage());
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500) errors.push(`${r.status()} ${r.url()}`); });
  const t0 = Date.now();
  let failure = null;
  try {
    if (!section.fresh) {
      await page.goto(FRONTEND);
      await page.getByRole('button', { name: /Sign Out/ }).first().waitFor({ timeout: 30000 });
      await page.waitForTimeout(800);
    }
    await section.run(demoPage(page));
  } catch (err) {
    failure = err;
    await page.screenshot({ path: path.join(OUT, `FAIL-${section.id}-${section.name}.png`) }).catch(() => {});
  }
  const video = page.video();
  await ctx.close();
  const webm = path.join(OUT, `${section.id}-${section.name}.webm`);
  fs.copyFileSync(await video.path(), webm);
  const mp4 = webm.replace(/\.webm$/, '.mp4');
  toMp4(webm, mp4);
  const secs = duration(mp4);
  console.log(`${failure ? 'FAILED' : 'ok    '} ${section.id} ${section.name.padEnd(24)} ${secs.toFixed(1)} s  (${((Date.now() - t0) / 1000).toFixed(0)} s wall)${errors.length ? `  page errors: ${errors.join(' | ')}` : ''}`);
  if (failure) console.log(`       ${failure.message.split('\n')[0]}`);
  return { id: section.id, name: section.name, file: path.relative(path.resolve(__dirname, '..', '..'), mp4), seconds: Math.round(secs * 10) / 10, ok: !failure, errors };
}

(async () => {
  const onlyArg = process.argv.indexOf('--only');
  const only = onlyArg > 0 ? process.argv[onlyArg + 1].split(',') : null;
  fs.mkdirSync(OUT, { recursive: true });
  await warmUp();
  const results = [];
  for (const s of SECTIONS) {
    if (only && !only.includes(s.id)) continue;
    results.push(await record(s));
  }
  const manifest = path.join(OUT, 'sections.json');
  const prev = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')) : [];
  const merged = [...prev.filter((p) => !results.some((r) => r.id === p.id)), ...results].sort((a, b) => a.id.localeCompare(b.id));
  fs.writeFileSync(manifest, JSON.stringify(merged, null, 2));

  if (merged.length === SECTIONS.length && merged.every((r) => r.ok)) {
    const list = path.join(OUT, '_concat.txt');
    fs.writeFileSync(list, merged.map((r) => `file '${path.resolve(__dirname, '..', '..', r.file).replace(/\\/g, '/')}'`).join('\n'));
    const full = path.join(OUT, 'sentimed-demo-full.mp4');
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', full]);
    console.log(`\nFull walkthrough: ${full} (${duration(full).toFixed(0)} s)`);
  }
  const total = merged.reduce((s, r) => s + r.seconds, 0);
  console.log(`Clips: ${merged.length}, total ${Math.floor(total / 60)} min ${Math.round(total % 60)} s -> ${OUT}`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
})().catch((err) => {
  console.error('Recording failed:', err.message);
  process.exit(1);
});
