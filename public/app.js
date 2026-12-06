'use strict';
const app = document.getElementById('app');
const topNav = document.querySelector('header.nav');
const navRight = document.getElementById('navright');
const bottomNav = document.getElementById('bottomNav');
const voiceBanner = document.getElementById('voiceBanner');
const $ = (id) => document.getElementById(id);

let session = null;
try { session = JSON.parse(localStorage.getItem('kaam_session') || 'null'); } catch {}
// Sessions saved before signed tokens existed can't call the API anymore
if (session && !session.token) { session = null; localStorage.removeItem('kaam_session'); }
let lang = localStorage.getItem('kaam_lang') || (session && session.lang) || 'en';
let dark = localStorage.getItem('kaam_dark') === '1';
let autoSpeakPage = localStorage.getItem('kaam_autospeak') === '1';
let autoListenMode = localStorage.getItem('kaam_autolisten') === '1';
let currentTab = 'home';
let tabHistory = [];
let preLoginStack = ['home'];

// Strict single-voice & single-mic concurrency guards (ONLY one LLM voice speaks!)
let speechEpoch = 0;
let ttsAbort = null;
let activeAudio = null;
let activeObjectUrl = null;
let activeRec = null;
let recEpoch = 0;
let isListening = false;
let voiceFilter = { skill: '', area: '' };
let eventSource = null;
let pollTimer = null;
let koalaCall = null;
let koalaStatus = 'idle';
let koalaConnecting = false;
let koalaEpoch = 0;
let greetedSessionId = null;
let navSeq = 0;
let latestScreen = null;
let screenSyncTimer = null;

const SKILLS = Object.keys(window.KS_I18N.skills);
const CITIES = window.KS_I18N.cities;
const LANG_BCP47 = { en: 'en-IN', hi: 'hi-IN', mr: 'mr-IN', ta: 'ta-IN', kn: 'kn-IN' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const L = (k, vars) => {
  let str = (window.KS_I18N.strings[lang] || window.KS_I18N.strings.en)[k] || window.KS_I18N.strings.en[k] || k;
  if (vars) for (const [vk, vv] of Object.entries(vars)) str = str.replace(`{${vk}}`, vv);
  return str;
};
const skillInfo = (s) => window.KS_I18N.skills[s] || { icon: '🛠️', en: s, hi: s, mr: s, ta: s, kn: s };
const skillLabel = (s) => { const i = skillInfo(s); return i[lang] || i.en || s; };
const skillOptions = (sel = '') => SKILLS.map((s) => `<option value="${s}" ${s === sel ? 'selected' : ''}>${skillInfo(s).icon} ${esc(skillLabel(s))}</option>`).join('');
const empty = (text) => `<p class="empty">${esc(text)}</p>`;
const showError = (pane, err) => pane.insertAdjacentHTML('beforeend', `<p class="err">${esc(err.message)}</p>`);

const waUrl = (phone, msg) => {
  const digits = String(phone || '').replace(/\D/g, '');
  const full = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${full}?text=${encodeURIComponent(msg || 'Namaste, I saw your job on KaryaSaathi')}`;
};

const ICONS = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>',
  jobs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/></svg>',
  bookings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
  profile: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.6-7 8-7s8 3 8 7"/></svg>',
  workers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  post: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>',
  skills: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 10l-10-5L2 10l10 5 10-5z"/><path d="M6 12v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5"/></svg>',
};

const LOGO_SVG = `<svg class="brand-logo" viewBox="0 0 32 32" fill="none" aria-hidden="true">
  <rect width="32" height="32" rx="10" fill="url(#ksg2)"/>
  <path d="M9 21c0-4 3-7 7-7s7 3 7 7" stroke="#0f172a" stroke-width="2.6" stroke-linecap="round"/>
  <circle cx="16" cy="10.5" r="2.8" fill="#0f172a"/>
  <defs><linearGradient id="ksg2" x1="0" y1="0" x2="32" y2="32"><stop stop-color="#84cc16"/><stop offset="1" stop-color="#22c55e"/></linearGradient></defs>
</svg>`;

const authHeaders = () => (session && session.token ? { Authorization: `Bearer ${session.token}` } : {});
const withToken = (url) => (session && session.token ? `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(session.token)}` : url);

function saveSession(next) {
  // Keep the signed token when the server sends a fresh user object without one
  session = next ? { ...next, token: next.token || (session && session.token) } : null;
  if (session) localStorage.setItem('kaam_session', JSON.stringify(session));
  else localStorage.removeItem('kaam_session');
}

async function api(url, method = 'GET', body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(L('networkError'));
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session && !url.startsWith('/api/auth/')) {
    // Session expired or from an older version without a token: send the user back to sign in.
    setTimeout(logout, 0);
  }
  if (!res.ok) throw new Error(data.error || L('genericError'));
  return data;
}

function toast(text, ms = 3500) {
  showVoiceBanner(`<strong>${esc(text)}</strong>`, ms);
}

function stopSpeech() {
  speechEpoch++;
  if (ttsAbort) { try { ttsAbort.abort(); } catch {} ttsAbort = null; }
  if (activeAudio) {
    activeAudio.onended = null;
    activeAudio.onerror = null;
    try { activeAudio.pause(); activeAudio.src = ''; } catch {}
    activeAudio = null;
  }
  if (activeObjectUrl) {
    try { URL.revokeObjectURL(activeObjectUrl); } catch {}
    activeObjectUrl = null;
  }
  if ('speechSynthesis' in window) {
    try { speechSynthesis.cancel(); } catch {}
  }
}

function stopListening() {
  recEpoch++;
  isListening = false;
  if (activeRec) {
    activeRec.onresult = null;
    activeRec.onerror = null;
    activeRec.onend = null;
    try { activeRec.abort(); } catch {}
    activeRec = null;
  }
  syncMicButtons();
}

function syncMicButtons() {
  const gMic = $('globalMicBtn');
  if (gMic) {
    gMic.classList.toggle('live', isListening);
    gMic.textContent = isListening ? '⏹' : '🎤';
  }
  const kMic = $('kycMic');
  if (kMic) {
    kMic.classList.toggle('live', isListening);
    kMic.textContent = isListening ? '⏹' : '🎤';
  }
  const kSt = $('kycMicState');
  if (kSt) kSt.textContent = isListening ? L('listeningNow') : L('tapMic');
}

function browserSpeak(text, myEpoch) {
  if (koalaCall || koalaConnecting || myEpoch !== speechEpoch || !('speechSynthesis' in window)) return Promise.resolve();
  return new Promise((resolve) => {
    try { speechSynthesis.cancel(); } catch {}
    const u = new SpeechSynthesisUtterance(text);
    u.lang = LANG_BCP47[lang] || 'en-IN';
    let settled = false;
    const done = () => { if (!settled) { settled = true; resolve(); } };
    const guard = setTimeout(done, 15000);
    u.onend = () => { clearTimeout(guard); done(); };
    u.onerror = () => { clearTimeout(guard); done(); };
    if (koalaCall || koalaConnecting || myEpoch !== speechEpoch) { clearTimeout(guard); return done(); }
    speechSynthesis.speak(u);
  });
}

async function speakText(text) {
  if (koalaCall || koalaConnecting || (koalaStatus !== 'idle' && koalaStatus !== 'ended')) return;
  const cleanText = String(text || '').trim().slice(0, 450);
  if (!cleanText) return;
  stopSpeech();
  const myEpoch = speechEpoch;
  const endpoint = session && session.id ? '/api/tts' : '/api/auth/tts';
  const payload = session && session.id ? { userId: session.id, text: cleanText, lang } : { text: cleanText, lang };
  const ctrl = new AbortController();
  ttsAbort = ctrl;

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    if (myEpoch !== speechEpoch || koalaCall || koalaConnecting) return;
    if (res.ok) {
      const blob = await res.blob();
      if (myEpoch !== speechEpoch || koalaCall || koalaConnecting) return;
      const url = URL.createObjectURL(blob);
      activeObjectUrl = url;
      const audio = new Audio(url);
      activeAudio = audio;
      return await new Promise((resolve) => {
        let settled = false;
        let fallbackStarted = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          audio.onended = null;
          audio.onerror = null;
          try { audio.pause(); audio.src = ''; } catch {}
          if (activeAudio === audio) activeAudio = null;
          if (activeObjectUrl === url) { URL.revokeObjectURL(url); activeObjectUrl = null; }
          resolve();
        };
        const runFallback = () => {
          if (settled || fallbackStarted) return;
          fallbackStarted = true;
          audio.onended = null;
          audio.onerror = null;
          try { audio.pause(); audio.src = ''; } catch {}
          if (activeAudio === audio) activeAudio = null;
          if (activeObjectUrl === url) { URL.revokeObjectURL(url); activeObjectUrl = null; }
          if (myEpoch === speechEpoch && !koalaCall && !koalaConnecting) {
            browserSpeak(cleanText, myEpoch).then(finish);
          } else {
            finish();
          }
        };
        audio.onended = finish;
        audio.onerror = runFallback;
        audio.play().catch(runFallback);
      });
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
  } finally {
    if (ttsAbort === ctrl) ttsAbort = null;
  }

  if (myEpoch === speechEpoch && !koalaCall && !koalaConnecting) {
    await browserSpeak(cleanText, myEpoch);
  }
}

function showVoiceBanner(html, autoHideMs = 0) {
  if (!voiceBanner) return;
  voiceBanner.innerHTML = `<div style="flex:1;min-width:0;">${html}</div><button type="button" class="vb-close" id="vbClose">✕</button>`;
  voiceBanner.classList.remove('hidden');
  $('vbClose').onclick = () => voiceBanner.classList.add('hidden');
  if (autoHideMs > 0) {
    setTimeout(() => {
      if (!isListening && voiceBanner) voiceBanner.classList.add('hidden');
    }, autoHideMs);
  }
}

function startMicCapture(onResult) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    showVoiceBanner('🎙️ Voice mic requires Chrome or Edge. Use the tap cards or type below.', 4500);
    return false;
  }
  stopSpeech();
  stopListening();
  const myRecEpoch = recEpoch;
  const rec = new SR();
  rec.lang = LANG_BCP47[lang] || 'en-IN';
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  activeRec = rec;
  isListening = true;
  syncMicButtons();

  rec.onresult = (e) => {
    if (myRecEpoch !== recEpoch) return;
    const transcript = (e.results && e.results[0] && e.results[0][0] && e.results[0][0].transcript) || '';
    stopListening();
    if (transcript) onResult(transcript);
  };
  rec.onerror = (ev) => {
    if (myRecEpoch !== recEpoch) return;
    stopListening();
    const errMsg = ev && ev.error === 'not-allowed'
      ? '🎙️ Please allow microphone permission in Chrome.'
      : `🎙️ ${esc(L('tapMic'))}`;
    showVoiceBanner(errMsg, 3500);
    if (ev && ev.error === 'not-allowed' && $('kycErr')) {
      $('kycErr').textContent = 'Please allow microphone access in your browser.';
    }
  };
  rec.onend = () => {
    if (myRecEpoch !== recEpoch) return;
    isListening = false;
    activeRec = null;
    syncMicButtons();
  };
  try {
    rec.start();
    return true;
  } catch {
    stopListening();
    return false;
  }
}

function applyTheme() {
  document.body.classList.toggle('dark', dark);
  localStorage.setItem('kaam_dark', dark ? '1' : '0');
}

function langButtonsHtml() {
  return `<div class="lang-switch" role="group" aria-label="Language">
    ${window.KS_I18N.languages.map((lg) =>
      `<button type="button" data-lang="${lg.code}" class="${lang === lg.code ? 'on' : ''}">${lg.badge}</button>`
    ).join('')}
  </div>`;
}

async function setLanguage(nextLang) {
  lang = nextLang;
  localStorage.setItem('kaam_lang', lang);
  if (session) {
    saveSession({ ...session, lang });
    api('/api/user/lang', 'PUT', { userId: session.id, lang }).catch(() => {});
  }
  show();
}

function syncScreenState(partial, immediate = false) {
  if (!session || !session.id) return;
  latestScreen = {
    tab: currentTab,
    pageTitle: $('topTitle') ? $('topTitle').textContent : currentTab,
    filters: {},
    visibleItems: [],
    ...partial,
  };
  const sendNow = () => {
    if (!session || !session.id || !latestScreen) return;
    api('/api/screen-state', 'POST', { userId: session.id, role: session.role, screen: latestScreen }).catch(() => {});
  };
  clearTimeout(screenSyncTimer);
  if (immediate) sendNow();
  else screenSyncTimer = setTimeout(sendNow, 150);
}

async function flushScreenState() {
  if (!session || !session.id || !latestScreen) return;
  clearTimeout(screenSyncTimer);
  try {
    await api('/api/screen-state', 'POST', { userId: session.id, role: session.role, screen: latestScreen });
  } catch {}
}

function wireLangAndTheme(root = document) {
  root.querySelectorAll('[data-lang]').forEach((b) => {
    b.onclick = () => setLanguage(b.dataset.lang, false);
  });
  root.querySelectorAll('[data-theme-toggle]').forEach((b) => {
    b.onclick = () => { dark = !dark; applyTheme(); };
  });
}

$('themeBtn').setAttribute('data-theme-toggle', '1');
$('brandLink').onclick = (e) => {
  e.preventDefault();
  stopSpeech();
  stopListening();
  if (session) { currentTab = 'home'; tabHistory = []; }
  else preLoginStack = ['home'];
  show();
};

let guestCleanupFn = null;
function clearGuestEvents() {
  if (guestCleanupFn) {
    try { guestCleanupFn(); } catch {}
    guestCleanupFn = null;
  }
}

function logout() {
  clearGuestEvents();
  stopSpeech();
  stopListening();
  endKoalaCall();
  if (eventSource) { try { eventSource.close(); } catch {} eventSource = null; }
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  greetedSessionId = null;
  if (voiceBanner) voiceBanner.classList.add('hidden');
  session = null;
  currentTab = 'home';
  tabHistory = [];
  preLoginStack = ['home'];
  saveSession(null);
  show();
}

function pushPreLogin(view) {
  clearGuestEvents();
  stopSpeech();
  stopListening();
  endKoalaCall();
  preLoginStack.push(view);
  show();
}

function popPreLogin() {
  clearGuestEvents();
  stopSpeech();
  stopListening();
  endKoalaCall();
  if (preLoginStack.length > 1) preLoginStack.pop();
  else preLoginStack = ['home'];
  show();
}

function show() {
  applyTheme();
  stopSpeech();
  stopListening();
  document.body.classList.toggle('worker-mode', !!(session && session.role === 'worker'));
  document.body.classList.toggle('employer-mode', !!(session && session.role === 'employer'));

  if (!session) {
    topNav.classList.remove('hidden');
    app.classList.remove('shell-mode', 'worker-mobile-shell');
    bottomNav.classList.add('hidden');
    if (voiceBanner) voiceBanner.classList.add('hidden');
    navRight.innerHTML = '';
    wireLangAndTheme(topNav);

    const view = preLoginStack[preLoginStack.length - 1] || 'home';
    if (view === 'workerChoice') return workerAuthChoiceView();
    if (view === 'voiceKyc') return workerVoiceKycView();
    if (view === 'manualWorker') return manualLoginView('worker');
    if (view === 'manualEmployer') return manualLoginView('employer');
    return home();
  }

  topNav.classList.add('hidden');
  if (session.role === 'worker') {
    app.classList.remove('shell-mode');
    app.classList.add('worker-mobile-shell');
    workerShell();
  } else {
    app.classList.remove('worker-mobile-shell');
    app.classList.add('shell-mode');
    employerShell();
  }
}

// ---- Pre-Login Views ----
function home() {
  app.innerHTML = `<section class="lang-picker">
      <h2>🗣️ ${esc(L('pickLangTitle'))}</h2>
      <div class="lang-cards">
        ${window.KS_I18N.languages.map((lg) => `
          <button type="button" class="lang-card ${lang === lg.code ? 'on' : ''}" data-pick-lang="${lg.code}">
            <strong>${esc(lg.native)}</strong>
            <span>${esc(lg.sub)}</span>
          </button>
        `).join('')}
      </div>
    </section>
    <section class="hero">
      <div class="hero-badge">🎙️ ${esc(L('heroBadge'))}</div>
      <h1>${esc(L('heroTitle'))}</h1>
      <p class="hero-sub">${esc(L('heroSub'))}</p>
      <div class="role-grid">
        <div class="role-card featured" data-role="worker" tabindex="0" role="button">
          <span class="rec-badge">🎙️ Voice AI</span>
          <span class="role-icon">👷</span>
          <h2>${esc(L('workerCardTitle'))}</h2>
          <p>${esc(L('workerCardSub'))}</p>
        </div>
        <div class="role-card" data-role="employer" tabindex="0" role="button">
          <span class="role-icon">🏢</span>
          <h2>${esc(L('employerCardTitle'))}</h2>
          <p>${esc(L('employerCardSub'))}</p>
        </div>
      </div>
      <button type="button" class="soft-btn" id="listenIntro">🔊 ${esc(L('listenIntro'))}</button>
    </section>`;

  app.querySelectorAll('[data-pick-lang]').forEach((b) => {
    b.onclick = () => setLanguage(b.dataset.pickLang);
  });
  app.querySelector('[data-role="worker"]').onclick = () => pushPreLogin('workerChoice');
  app.querySelector('[data-role="employer"]').onclick = () => pushPreLogin('manualEmployer');
  $('listenIntro').onclick = () => speakText(L('introSpeech'));
}

function workerAuthChoiceView() {
  app.innerHTML = `<section class="card narrow" style="max-width:680px;">
    <div class="row" style="margin-bottom:14px;">
      <button type="button" class="back-btn" id="backBtn">← ${esc(L('back'))}</button>
      <button type="button" class="hear-page-btn" id="hearChoice">🔊 ${esc(L('listen'))}</button>
    </div>
    <h1 style="font-size:25px; margin-bottom:6px;">${esc(L('chooseLoginMethod'))}</h1>
    <p class="muted" style="margin:0 0 18px;">${esc(L('chooseLoginSub'))}</p>
    <div class="role-grid" style="margin-bottom:0;">
      <div class="role-card featured" id="optVoice" tabindex="0" role="button">
        <span class="rec-badge">${esc(L('recommended'))}</span>
        <span class="role-icon">🎙️</span>
        <h2>${esc(L('voiceLoginTitle'))}</h2>
        <p>${esc(L('voiceLoginSub'))}</p>
      </div>
      <div class="role-card" id="optManual" tabindex="0" role="button">
        <span class="role-icon">⌨️</span>
        <h2>${esc(L('manualLoginTitle'))}</h2>
        <p>${esc(L('manualLoginSub'))}</p>
      </div>
    </div>
  </section>`;

  $('backBtn').onclick = popPreLogin;
  $('hearChoice').onclick = () => speakText(`${L('chooseLoginMethod')}. ${L('voiceLoginTitle')}. ${L('manualLoginTitle')}.`);
  $('optVoice').onclick = () => pushPreLogin('voiceKyc');
  $('optManual').onclick = () => pushPreLogin('manualWorker');
}

function parseSpokenDigits(raw) {
  const wordMap = {
    zero: '0', oh: '0', o: '0', shunya: '0', 'शून्य': '0', 'ಸೊನ್ನೆ': '0',
    one: '1', ek: '1', 'एक': '1', 'ಒಂದು': '1', 'ஒன்று': '1',
    two: '2', do: '2', 'दो': '2', 'दोन': '2', 'ಎರಡು': '2', 'இரண்டு': '2',
    three: '3', teen: '3', 'तीन': '3', 'ಮೂರು': '3', 'மூன்று': '3',
    four: '4', char: '4', 'चार': '4', 'ನಾಲ್ಕು': '4', 'நான்கு': '4',
    five: '5', paanch: '5', panch: '5', 'पांच': '5', 'पाच': '5', 'ಐದು': '5', 'ஐந்து': '5',
    six: '6', chhah: '6', che: '6', 'छह': '6', 'सहा': '6', 'ಆರು': '6', 'ஆறு': '6',
    seven: '7', saat: '7', 'सात': '7', 'ಏಳು': '7', 'ஏழு': '7',
    eight: '8', aath: '8', 'आठ': '8', 'ಎಂಟು': '8', 'எட்டு': '8',
    nine: '9', nau: '9', 'नौ': '9', 'नऊ': '9', 'ಒಂಬತ್ತು': '9', 'ஒன்பது': '9',
  };
  let out = '';
  for (const tok of String(raw || '').toLowerCase().split(/[\s,.-]+/)) {
    if (wordMap[tok]) out += wordMap[tok];
    else out += tok.replace(/\D/g, '');
  }
  return out;
}

function cleanSpokenName(raw) {
  return String(raw || '')
    .replace(/^(my name is|i am|this is|mera naam|naam|माझे नाव|என் பெயர்|ನನ್ನ ಹೆಸರು)\s+/i, '')
    .replace(/\s+(hai|हूँ|आहे|ಆಗಿದೆ)$/i, '')
    .trim()
    .slice(0, 60);
}

function workerVoiceKycView() {
  let step = 'name';
  let kycName = '';
  let kycPhone = '';
  let promptMsg = L('kycAskName');
  let cancelled = false;
  let usingLlm = false;
  const guestId = `guest-${(crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).replace(/[^a-z0-9]/gi, '').slice(0, 32)}`;

  let gEs = null;
  let gPoll = null;
  const cleanupLocal = () => {
    cancelled = true;
    if (gEs) { try { gEs.close(); } catch {} gEs = null; }
    if (gPoll) { clearInterval(gPoll); gPoll = null; }
  };
  clearGuestEvents();
  guestCleanupFn = cleanupLocal;

  const syncGuestScreen = () => {
    api('/api/screen-state', 'POST', {
      userId: guestId,
      lang,
      screen: {
        tab: 'voiceKyc',
        pageTitle: L('kycTitle'),
        formDraft: { step, name: kycName, phone: kycPhone },
        summary: `Voice Login step=${step}, name=${kycName || 'empty'}, phone=${kycPhone || 'empty'}.`,
      },
    }).catch(() => {});
  };

  const render = () => {
    if (cancelled) return;
    app.innerHTML = `<section class="card narrow" style="max-width:600px;">
      <div class="row" style="margin-bottom:14px;">
        <button type="button" class="back-btn" id="backBtn">← ${esc(L('back'))}</button>
        <span class="pill">🎙️ ${esc(L('kycTitle'))}</span>
      </div>
      <div class="kyc-steps">
        <div class="kyc-step ${step === 'name' ? 'active' : 'done'}">${esc(L('kycStepName'))}</div>
        <div class="kyc-step ${step === 'phone' ? 'active' : (step === 'password' ? 'done' : '')}">${esc(L('kycStepPhone'))}</div>
        <div class="kyc-step ${step === 'password' ? 'active' : ''}">${esc(L('kycStepPassword'))}</div>
      </div>
      <div class="kyc-prompt-box">
        <p class="kyc-prompt-text" id="kycPrompt">${esc(promptMsg)}</p>
        <div class="kyc-controls">
          <button type="button" id="kycMic" class="mic-big" aria-label="Speak">🎤</button>
          <div style="flex:1; min-width:140px;">
            <strong id="kycMicState">${esc(usingLlm ? L('listeningNow') : L('tapMic'))}</strong>
            <div class="small" style="color:#cbd5e1;">${esc(L('kycSub'))}</div>
          </div>
        </div>
      </div>
      <form id="kycFallback" class="chatbar" style="margin-top:14px;">
        <input id="kycInput" type="${step === 'password' ? 'password' : 'text'}" placeholder="${esc(step === 'password' ? L('passwordPlaceholder') : L('kycFallbackPlaceholder'))}" autocomplete="off">
        <button class="volt-btn">${esc(L('send'))}</button>
      </form>
      <p class="err" id="kycErr"></p>
    </section>`;

    $('backBtn').onclick = popPreLogin;
    $('kycFallback').onsubmit = (e) => {
      e.preventDefault();
      const val = $('kycInput').value.trim();
      if (val) handleAnswer(val);
    };
    $('kycMic').onclick = () => {
      if (usingLlm) {
        if (koalaCall || koalaConnecting) endKoalaCall().then(() => { usingLlm = false; render(); });
        else startGuestLlmLogin();
        return;
      }
      if (isListening) stopListening();
      else startMicCapture(handleAnswer);
    };
    syncMicButtons();
    syncGuestScreen();
  };

  let askSeq = 0;
  const askAndListen = async (msg) => {
    if (cancelled || usingLlm || koalaCall || koalaConnecting) return;
    const myAsk = ++askSeq;
    stopSpeech();
    stopListening();
    const myEpochBefore = speechEpoch + 1;
    promptMsg = msg;
    render();
    await speakText(msg);
    await new Promise((r) => setTimeout(r, 300));
    if (!cancelled && myAsk === askSeq && !usingLlm && !koalaCall && !koalaConnecting && speechEpoch === myEpochBefore && preLoginStack[preLoginStack.length - 1] === 'voiceKyc' && !session) {
      startMicCapture(handleAnswer);
    }
  };

  const finishVoiceLogin = async (userObj) => {
    if (cancelled) return;
    cleanupLocal();
    stopSpeech();
    stopListening();
    await new Promise((r) => setTimeout(r, 900));
    await endKoalaCall();
    saveSession(userObj);
    currentTab = 'home';
    tabHistory = [];
    show();
  };

  const onGuestEvent = (ev) => {
    if (!ev || cancelled) return;
    if (ev.type === 'voice_logged_in' && ev.user) {
      finishVoiceLogin(ev.user);
    }
  };

  const startGuestEvents = () => {
    const isServerless = /vercel\.app$/i.test(window.location.hostname);
    if (!isServerless) {
      gEs = new EventSource(`/api/events?userId=${encodeURIComponent(guestId)}`);
      gEs.onmessage = (e) => { try { onGuestEvent(JSON.parse(e.data)); } catch {} };
      gEs.onerror = () => {
        if (gEs) { try { gEs.close(); } catch {} gEs = null; }
        if (!gPoll && !cancelled) gPoll = setInterval(pollGuest, 900);
      };
    } else {
      gPoll = setInterval(pollGuest, 900);
    }
  };

  async function pollGuest() {
    if (cancelled) return;
    try {
      const { events } = await api(`/api/events/poll?userId=${encodeURIComponent(guestId)}`);
      if (Array.isArray(events)) events.forEach(onGuestEvent);
    } catch {}
  }

  async function startGuestLlmLogin() {
    if (cancelled || koalaConnecting || koalaCall) return false;
    const myEpoch = ++koalaEpoch;
    koalaConnecting = true;
    stopSpeech();
    stopListening();
    syncGuestScreen();
    if (window.HeyKoalaCall) {
      try {
        const tokRes = await api('/api/heykoala/token', 'POST', { userId: guestId, lang, mode: 'login' });
        if (cancelled || myEpoch !== koalaEpoch) { koalaConnecting = false; return false; }
        if (tokRes.available && tokRes.token) {
          usingLlm = true;
          stopSpeech();
          stopListening();
          const call = new window.HeyKoalaCall();
          koalaCall = call;
          koalaStatus = 'connecting';
          render();
          showVoiceBanner('🎙️ <strong>Connecting to KaryaSaathi AI...</strong>');
          call.on('status', (st) => {
            if (call !== koalaCall || cancelled) return;
            koalaStatus = st;
            if (st !== 'connecting') koalaConnecting = false;
            const kMic = $('kycMic');
            if (kMic) kMic.classList.toggle('live', st !== 'idle' && st !== 'ended');
            if (st === 'connecting') showVoiceBanner('🎙️ <strong>Connecting to KaryaSaathi AI...</strong>');
            else if (st === 'listening') showVoiceBanner(`🎙️ <strong>${esc(L('listeningNow'))}</strong>`);
            else if (st === 'thinking') showVoiceBanner('🤖 <strong>Thinking...</strong>');
            else if (st === 'ended') { endKoalaCall(); usingLlm = false; }
          });
          call.on('transcript', (tr) => {
            if (call !== koalaCall || !tr || !tr.text || cancelled) return;
            if (tr.speaker === 'agent') {
              promptMsg = tr.text;
              if ($('kycPrompt')) $('kycPrompt').textContent = tr.text;
            }
            showVoiceBanner(`<strong>${tr.speaker === 'agent' ? 'KaryaSaathi' : 'You'}:</strong> ${esc(tr.text)}`, tr.final ? 7000 : 0);
          });
          call.on('error', () => {
            if (call !== koalaCall || cancelled) return;
            endKoalaCall();
            usingLlm = false;
          });
          await call.start({ token: tokRes.token });
          return true;
        }
      } catch {}
    }
    koalaConnecting = false;
    usingLlm = false;
    return false;
  }

  async function handleAnswer(raw) {
    if (cancelled) return;
    const errEl = $('kycErr');
    if (errEl) errEl.textContent = '';

    if (step === 'name') {
      const name = cleanSpokenName(raw);
      if (!name) return askAndListen(L('kycAskName'));
      kycName = name;
      step = 'phone';
      return askAndListen(L('kycAskPhone', { name: kycName }));
    }

    if (step === 'phone') {
      const digits = parseSpokenDigits(raw);
      if (digits.length < 7) return askAndListen(L('kycBadPhone'));
      kycPhone = digits;
      step = 'password';
      return askAndListen(L('kycAskPassword'));
    }

    if (step === 'password') {
      const pw = String(raw || '').trim();
      if (pw.length < 4) return askAndListen(L('passwordTooShort'));
      try {
        let userObj;
        try {
          userObj = await api('/api/auth/register', 'POST', {
            role: 'worker', name: kycName, phone: kycPhone, password: pw, lang, method: 'voice',
          });
        } catch (regErr) {
          if (String(regErr.message || '').includes('already exists')) {
            userObj = await api('/api/auth/login', 'POST', {
              role: 'worker', phone: kycPhone, password: pw, lang,
            });
          } else {
            throw regErr;
          }
        }
        await finishVoiceLogin(userObj);
      } catch (err) {
        if ($('kycErr')) $('kycErr').textContent = err.message;
        return askAndListen(err.message);
      }
    }
  }

  render();
  startGuestEvents();
  startGuestLlmLogin().then((started) => {
    if (!started && !cancelled) askAndListen(promptMsg);
  });
}

function manualLoginView(role) {
  let mode = 'login'; // 'login' | 'register'
  let formName = '';
  let formPhone = '';

  const renderLogin = () => {
    app.innerHTML = `<section class="card narrow">
      <div class="row" style="margin-bottom:14px;">
        <button type="button" class="back-btn" id="backHome">← ${esc(L('back'))}</button>
        <h2 style="margin:0; font-size:19px;">${role === 'worker' ? '👷 ' + esc(L('workerSignIn')) : '🏢 ' + esc(L('employerSignIn'))}</h2>
      </div>
      <div class="chips" style="margin-bottom:14px;">
        <button type="button" class="chip ${mode === 'login' ? 'on' : ''}" id="modeLogin">${esc(L('signIn'))}</button>
        <button type="button" class="chip ${mode === 'register' ? 'on' : ''}" id="modeReg">${esc(L('createAccount'))}</button>
      </div>
      <form id="authForm" class="stack">
        ${mode === 'register' ? `<label>${esc(L('yourName'))}<input name="name" value="${esc(formName)}" required autocomplete="name" placeholder="e.g. Ravi Kumar"></label>` : ''}
        <label>${esc(L('mobileNum'))}<input name="phone" value="${esc(formPhone)}" inputmode="tel" required autocomplete="tel" placeholder="9876543210"></label>
        <label>${esc(L('passwordLabel'))}<input name="password" type="password" minlength="4" required autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" placeholder="••••"></label>
        <button class="volt-btn" id="authSubmit">${esc(mode === 'login' ? L('signIn') : L('createAccount'))}</button>
        <p class="err" id="err"></p>
      </form>
    </section>`;

    $('backHome').onclick = popPreLogin;
    $('modeLogin').onclick = () => { mode = 'login'; renderLogin(); };
    $('modeReg').onclick = () => { mode = 'register'; renderLogin(); };
    $('authForm').onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      if (mode === 'register') formName = String(f.get('name') || '').trim();
      formPhone = String(f.get('phone') || '').trim();
      const password = String(f.get('password') || '');
      $('err').textContent = '';
      const btn = $('authSubmit');
      btn.disabled = true;
      btn.textContent = mode === 'login' ? L('signingIn') : L('creatingAccount');
      try {
        const userObj = await api(mode === 'login' ? '/api/auth/login' : '/api/auth/register', 'POST', {
          role,
          name: formName,
          phone: formPhone,
          password,
          lang,
        });
        saveSession(userObj);
        currentTab = 'home';
        tabHistory = [];
        show();
      } catch (err) {
        $('err').textContent = err.message;
        btn.disabled = false;
        btn.textContent = mode === 'login' ? L('signIn') : L('createAccount');
      }
    };
  };
  renderLogin();
}

// ---- Worker Mobile-First Shell (Centered Tap-to-Speak Mic in Bottom Nav!) ----
const workerTabs = () => [
  ['home', L('tabHome'), ICONS.home],
  ['jobs', L('tabJobs'), ICONS.jobs],
  ['skills', L('tabSkills'), ICONS.skills],
  ['bookings', L('tabBookings'), ICONS.bookings],
  ['profile', L('tabProfile'), ICONS.profile],
];
const employerTabs = () => [
  ['home', L('tabEmpHome'), ICONS.home],
  ['jobs', L('tabEmpJobs'), ICONS.jobs],
  ['workers', L('tabEmpWorkers'), ICONS.workers],
  ['post', L('tabEmpPost'), ICONS.post],
];

let goTab = () => {};

function workerShell() {
  const tabs = workerTabs();

  app.innerHTML = `<div class="workspace">
    <div class="topbar">
      <div class="topbar-left">
        <button type="button" class="back-btn" id="pageBack">← ${esc(L('back'))}</button>
        <h2 class="topbar-title" id="topTitle"></h2>
      </div>
      <div class="nav-controls">
        <button type="button" class="soft-btn small" data-tab="skills">🎓 ${esc(L('tabSkills'))}</button>
        ${langButtonsHtml()}
        <button type="button" class="icon-btn" data-theme-toggle="1" aria-label="Toggle theme">◐</button>
        <button type="button" class="ghost small" id="topOut">${esc(L('signOut'))}</button>
      </div>
    </div>
    <section id="pane" class="pane"></section>
  </div>`;

  // Bottom nav with Tap-to-Speak Mic centered in the middle!
  bottomNav.classList.remove('hidden');
  bottomNav.innerHTML = `
    <button type="button" class="bnav-btn" data-tab="home">${tabs[0][2]}<span>${esc(tabs[0][1])}</span></button>
    <button type="button" class="bnav-btn" data-tab="jobs">${tabs[1][2]}<span>${esc(tabs[1][1])}</span></button>
    <button type="button" class="bnav-btn" data-tab="skills">${tabs[2][2]}<span>${esc(tabs[2][1])}</span></button>
    <div class="bnav-mic-wrap">
      <button type="button" class="bnav-mic" id="globalMicBtn" aria-label="${esc(L('tapMic'))}">🎤</button>
      <span class="bnav-mic-lbl">${esc(L('tapMic'))}</span>
    </div>
    <button type="button" class="bnav-btn" data-tab="bookings">${tabs[3][2]}<span>${esc(tabs[3][1])}</span></button>
    <button type="button" class="bnav-btn" data-tab="profile">${tabs[4][2]}<span>${esc(tabs[4][1])}</span></button>`;

  wireLangAndTheme(app);
  $('topOut').onclick = logout;

  goTab = (key, fromBack = false) => {
    stopSpeech();
    stopListening();
    navSeq++;
    if (!fromBack && key !== currentTab) tabHistory.push(currentTab);
    currentTab = key;
    document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === key));
    const found = tabs.find((t) => t[0] === key);
    if ($('topTitle') && found) $('topTitle').textContent = found[1];
    syncScreenState({ tab: key, pageTitle: found ? found[1] : key, visibleItems: [], summary: `Viewing ${found ? found[1] : key}` }, true);
    workerTab(key, $('pane'));
  };

  $('pageBack').onclick = () => {
    stopSpeech();
    stopListening();
    if (tabHistory.length > 0) goTab(tabHistory.pop(), true);
    else if (currentTab !== 'home') goTab('home', true);
    else logout();
  };

  $('globalMicBtn').onclick = toggleVoiceAssistant;

  document.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => goTab(b.dataset.tab); });
  const valid = tabs.some((t) => t[0] === currentTab) ? currentTab : 'home';
  goTab(valid, true);
  connectUserEvents();
  if (greetedSessionId !== session.id) {
    greetedSessionId = session.id;
    startLiveKoalaCall(true);
  }
}

function toggleVoiceAssistant() {
  if (!session) return;
  if (koalaConnecting || (koalaCall && koalaStatus !== 'idle' && koalaStatus !== 'ended')) {
    endKoalaCall();
    if (voiceBanner) voiceBanner.classList.add('hidden');
    return;
  }
  if (isListening) {
    stopListening();
    if (voiceBanner) voiceBanner.classList.add('hidden');
    return;
  }
  startLiveKoalaCall(false);
}

function startEventPolling() {
  if (pollTimer || !session) return;
  pollTimer = setInterval(async () => {
    if (!session) return;
    try {
      const { events } = await api(`/api/events/poll?userId=${encodeURIComponent(session.id)}`);
      if (Array.isArray(events)) events.forEach(applyUiAction);
    } catch {}
  }, 1200);
}

function connectUserEvents() {
  if (!session) return;
  if (eventSource) { try { eventSource.close(); } catch {} eventSource = null; }
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  const isServerless = /vercel\.app$/i.test(window.location.hostname);
  if (isServerless) {
    startEventPolling();
    return;
  }
  eventSource = new EventSource(withToken(`/api/events?userId=${encodeURIComponent(session.id)}`));
  eventSource.onmessage = (ev) => {
    try { applyUiAction(JSON.parse(ev.data)); } catch {}
  };
  eventSource.onerror = () => {
    if (eventSource) { try { eventSource.close(); } catch {} eventSource = null; }
    startEventPolling();
  };
}

function syncVoiceUiState(active) {
  const gMic = $('globalMicBtn');
  if (!gMic) return;
  gMic.classList.toggle('live', !!active);
  if (session && session.role === 'employer') {
    gMic.textContent = active ? '⏹ Stop AI' : '🎤 AI';
  } else {
    gMic.textContent = active ? '⏹' : '🎤';
  }
}

async function endKoalaCall() {
  koalaEpoch++;
  koalaConnecting = false;
  const old = koalaCall;
  koalaCall = null;
  koalaStatus = 'idle';
  syncVoiceUiState(false);
  if (old) {
    try { await old.end(); } catch {}
  }
}

async function startLiveKoalaCall(autoTriggered) {
  if (!session) return;
  if (koalaConnecting || (koalaCall && koalaStatus !== 'idle' && koalaStatus !== 'ended')) return;
  const myEpoch = ++koalaEpoch;
  koalaConnecting = true;
  stopSpeech();
  stopListening();
  await flushScreenState();

  if (window.HeyKoalaCall) {
    try {
      const tokRes = await api('/api/heykoala/token', 'POST', { userId: session.id, role: session.role, lang });
      if (myEpoch !== koalaEpoch || !session) { koalaConnecting = false; return; }
      if (tokRes.available && tokRes.token) {
        stopSpeech();
        stopListening();
        const call = new window.HeyKoalaCall();
        koalaCall = call;
        koalaStatus = 'connecting';
        syncVoiceUiState(true);
        showVoiceBanner('🎙️ <strong>Connecting to KaryaSaathi AI...</strong>');
        call.on('status', (st) => {
          if (call !== koalaCall) return;
          koalaStatus = st;
          if (st !== 'connecting') koalaConnecting = false;
          const active = st !== 'idle' && st !== 'ended';
          syncVoiceUiState(active);
          if (st === 'connecting') showVoiceBanner('🎙️ <strong>Connecting to KaryaSaathi AI...</strong>');
          else if (st === 'listening') showVoiceBanner(`🎙️ <strong>${esc(L('listeningNow'))}</strong>`);
          else if (st === 'thinking') showVoiceBanner('🤖 <strong>Thinking...</strong>');
          else if (st === 'ended') endKoalaCall();
        });
        call.on('transcript', (tr) => {
          if (call !== koalaCall || !tr || !tr.text) return;
          const who = tr.speaker === 'agent' ? 'bot' : 'me';
          showVoiceBanner(`<strong>${who === 'bot' ? 'KaryaSaathi' : esc(session.name)}:</strong> ${esc(tr.text)}`, tr.final ? 7000 : 0);
          if (tr.final && $('log')) appendBubble($('log'), who, tr.text);
        });
        call.on('error', () => {
          if (call !== koalaCall) return;
          endKoalaCall();
          if (!autoTriggered) {
            showVoiceBanner(`🎙️ <strong>${esc(L('listeningNow'))}</strong>`);
            startMicCapture((t) => handleWorkerVoiceCommand(t, true));
          }
        });
        await call.start({ token: tokRes.token });
        return;
      }
    } catch {}
  }

  koalaConnecting = false;
  if (myEpoch !== koalaEpoch || !session) return;
  if (!autoTriggered) {
    showVoiceBanner(`🎙️ <strong>${esc(L('listeningNow'))}</strong>`);
    startMicCapture((t) => handleWorkerVoiceCommand(t, true));
  }
}

function applyUiAction(a) {
  if (!a || !a.type || !session) return;
  if (a.type === 'set_lang') {
    lang = a.lang;
    localStorage.setItem('kaam_lang', lang);
    saveSession({ ...session, lang });
    show();
  } else if (a.type === 'toggle_theme') {
    dark = !dark;
    applyTheme();
  } else if (a.type === 'back') {
    if (tabHistory.length > 0) goTab(tabHistory.pop(), true);
    else if (currentTab !== 'home') goTab('home', true);
  } else if (a.type === 'navigate') {
    goTab(a.tab, false);
  } else if (a.type === 'filter_jobs') {
    voiceFilter = { skill: a.skill || '', area: a.area || '' };
    if (currentTab !== 'jobs') goTab('jobs', false);
    else workerTab('jobs', $('pane'));
  } else if (a.type === 'filter_workers') {
    voiceFilter = { skill: a.skill || '', area: a.area || '' };
    if (currentTab !== 'workers') goTab('workers', false);
    else employerTab('workers', $('pane'));
  } else if (a.type === 'call' && a.phone) {
    window.location.href = `tel:${a.phone}`;
  } else if (a.type === 'whatsapp' && a.phone) {
    window.open(waUrl(a.phone, `Namaste ${a.name}, regarding "${a.jobTitle || ''}" on KaryaSaathi`), '_blank', 'noopener,noreferrer');
  } else if (a.type === 'worker_done') {
    if (a.message) showVoiceBanner(`🔔 <strong>${esc(a.message)}</strong>`, 8000);
    if (session.role === 'employer') employerTab(currentTab, $('pane'));
  } else if (a.type === 'booked' || a.type === 'cancelled' || a.type === 'refresh') {
    if (a.message) toast(`🔔 ${a.message}`, 7000);
    if (session.role === 'employer') {
      employerTab(currentTab, $('pane'));
    } else if (currentTab === 'home') {
      refreshWorkerHome();
    } else {
      workerTab(currentTab, $('pane'));
    }
  }
}

async function handleWorkerVoiceCommand(rawText, fromMic = false) {
  const text = String(rawText || '').trim();
  if (!text) return;
  showVoiceBanner(`🗣️ ${esc(text)} ...`);

  const chatLog = $('log');
  if (chatLog) appendBubble(chatLog, 'me', text);

  try {
    const res = await api('/api/chat', 'POST', { userId: session.id, message: text, lang });
    if (chatLog) appendBubble(chatLog, 'bot', res.reply);
    if ($('stepHelper') && res.chatStep) renderStepHelper($('stepHelper'), res.chatStep);
    showVoiceBanner(`<strong>KaryaSaathi:</strong> ${esc(res.reply)}`, 7000);

    if (res.action) applyUiAction(res.action);
    else if (currentTab === 'home' && session.role === 'worker') refreshWorkerHome();

    // Speak ONLY via single fallback TTS if invoked by offline mic AND no live HeyKoala LLM call is connected
    if (fromMic && !koalaCall && !koalaConnecting) {
      const myEpoch = speechEpoch + 1;
      await speakText(res.reply);
      if (autoListenMode && speechEpoch === myEpoch && session && !isListening && !koalaCall) {
        showVoiceBanner(`🎙️ <strong>${esc(L('listeningNow'))}</strong>`);
        startMicCapture((t) => handleWorkerVoiceCommand(t, true));
      }
    }
  } catch (err) {
    showVoiceBanner(`⚠️ ${esc(err.message)}`, 4000);
  }
}

// ---- Employer Desktop Bento Shell ----
function employerShell() {
  const tabs = employerTabs();
  const initial = esc((session.name || 'U')[0].toUpperCase());

  app.innerHTML = `<div class="app-shell">
    <aside class="sidebar">
      <a class="brand" href="/" id="sideBrand">${LOGO_SVG}<span>KaryaSaathi</span></a>
      <div class="bio-card">
        <div class="avatar">${initial}</div>
        <div class="bio-meta"><strong>${esc(session.name)}</strong></div>
      </div>
      <nav class="side-nav">
        ${tabs.map(([k, l, ic]) => `<button type="button" class="side-btn" data-tab="${k}">${ic}<span>${esc(l)}</span></button>`).join('')}
      </nav>
      <div class="side-foot">
        <button type="button" class="side-out" id="sideOut">${esc(L('signOut'))}</button>
      </div>
    </aside>
    <div class="workspace">
      <div class="topbar">
        <div class="topbar-left">
          <button type="button" class="back-btn" id="pageBack">← ${esc(L('back'))}</button>
          <h2 class="topbar-title" id="topTitle"></h2>
        </div>
        <div class="nav-controls">
          <button type="button" class="emp-mic-btn" id="globalMicBtn" aria-label="${esc(L('tapMic'))}">🎤 AI</button>
          ${langButtonsHtml()}
          <button type="button" class="icon-btn" data-theme-toggle="1" aria-label="Toggle theme">◐</button>
          <button type="button" class="ghost small" id="topOut">${esc(L('signOut'))}</button>
        </div>
      </div>
      <section id="pane" class="pane"></section>
    </div>
  </div>`;

  bottomNav.classList.remove('hidden');
  bottomNav.innerHTML = tabs.map(([k, l, ic]) => `<button type="button" class="bnav-btn" data-tab="${k}">${ic}<span>${esc(l)}</span></button>`).join('');

  wireLangAndTheme(app);
  $('sideOut').onclick = logout;
  $('topOut').onclick = logout;
  $('sideBrand').onclick = (e) => { e.preventDefault(); goTab('home'); };
  $('globalMicBtn').onclick = toggleVoiceAssistant;

  goTab = (key, fromBack = false) => {
    stopSpeech();
    stopListening();
    navSeq++;
    if (!fromBack && key !== currentTab) tabHistory.push(currentTab);
    currentTab = key;
    document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === key));
    const found = tabs.find((t) => t[0] === key);
    if ($('topTitle') && found) $('topTitle').textContent = found[1];
    syncScreenState({ tab: key, pageTitle: found ? found[1] : key, visibleItems: [], summary: `Employer viewing ${found ? found[1] : key}` }, true);
    employerTab(key, $('pane'));
  };

  $('pageBack').onclick = () => {
    if (tabHistory.length > 0) goTab(tabHistory.pop(), true);
    else if (currentTab !== 'home') goTab('home', true);
    else logout();
  };

  document.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => goTab(b.dataset.tab); });
  const valid = tabs.some((t) => t[0] === currentTab) ? currentTab : 'home';
  goTab(valid, true);
  connectUserEvents();
  if (greetedSessionId !== session.id) {
    greetedSessionId = session.id;
    startLiveKoalaCall(true);
  }
}

const stat = (label, value) => `<div class="stat"><span>${esc(label)}</span><b>${esc(value)}</b></div>`;

// ---- Simple Picture-First Worker Views ----
function workerTab(key, pane) {
  ({ home: workerHome, jobs: jobsPane, skills: skillsPane, bookings: workerBookings, profile: profilePane })[key](pane);
}

function appendBubble(log, from, text) {
  const wrap = document.createElement('div');
  wrap.className = `bubble-wrap ${from}`;
  const b = document.createElement('div');
  b.className = `bubble ${from}`;
  b.textContent = text;
  wrap.appendChild(b);
  log.appendChild(wrap);
  log.scrollTop = log.scrollHeight;
}

function renderStepHelper(helper, step) {
  if (!helper) return;
  if (step === 'skill') {
    helper.innerHTML = `<div class="skill-grid">${SKILLS.slice(0, 11).map((s) =>
      `<button type="button" class="skill-tile" data-pick="${s}"><span class="ico">${skillInfo(s).icon}</span><span>${esc(skillLabel(s))}</span></button>`
    ).join('')}</div>`;
    helper.querySelectorAll('[data-pick]').forEach((b) => { b.onclick = () => handleWorkerVoiceCommand(b.dataset.pick); });
  } else {
    helper.innerHTML = `<div class="quick-chips">
      <button type="button" class="chip" data-quick="jobs">🔍 ${esc(L('seeJobs'))}</button>
      <button type="button" class="chip" data-quick="book 1">✅ ${esc(L('bookFirst'))}</button>
      <button type="button" class="chip" data-quick="call employer">📞 ${esc(L('call'))}</button>
      <button type="button" class="chip" data-quick="reset">🔄 ${esc(L('startOver'))}</button>
    </div>`;
    helper.querySelectorAll('[data-quick]').forEach((b) => { b.onclick = () => handleWorkerVoiceCommand(b.dataset.quick); });
  }
}

async function refreshWorkerHome() {
  const mySeq = navSeq;
  const top = $('top');
  const tileJobs = $('tileJobsCount');
  const tileBook = $('tileBookCount');
  const tileCard = $('tileCardPct');
  if (!top) return;
  try {
    const d = await api(`/api/dashboard?userId=${session.id}`);
    if (mySeq !== navSeq) return;
    if (d.user) {
      saveSession({ ...session, ...d.user });
      const hMeta = $('heroWorkMeta');
      if (hMeta) {
        const ks = typeof d.user.karyaScore === 'number' ? d.user.karyaScore.toFixed(2) : '3.00';
        hMeta.textContent = `🏅 Karya ${ks}/5 · ✅ ${d.user.completedJobs || 0} ${L('jobsDoneBadge')}`;
      }
    }
    if (tileJobs) tileJobs.textContent = d.stats.nearby;
    if (tileBook) tileBook.textContent = d.stats.bookings;
    if (tileCard) tileCard.textContent = `${d.stats.complete}%`;
    const items = d.nearby.slice(0, 3);
    top.innerHTML = d.nearby.length ? items.map(jobCard).join('') : empty(L('noMatchJobs'));
    bindJobCards(top, refreshWorkerHome);
    syncScreenState({
      tab: 'home',
      pageTitle: L('tabHome'),
      visibleItems: items.map((j, i) => ({ index: i + 1, type: 'job', id: j.id, title: j.title, area: j.area, pay: j.pay, booked: !!j.booked })),
      summary: `Worker Home: ${d.stats.nearby} matching jobs, ${d.stats.bookings} bookings, profile ${d.stats.complete}% complete.`,
    });
  } catch (err) { if (mySeq === navSeq) showError($('pane'), err); }
}

async function workerHome(pane) {
  const mySeq = navSeq;
  pane.innerHTML = `<section class="worker-hero-card">
      <div class="row">
        <div>
          <h1 style="color:#fff; font-size:22px; margin:0 0 2px;">${esc(L('hiUser'))}, ${esc(session.name)} 👋</h1>
          <div class="small" style="color:#cbd5e1;">🎙️ ${esc(L('workerSub'))}</div>
          <div class="small" id="heroWorkMeta" style="color:#d5e3e7; font-weight:700; margin-top:4px;">🏅 Karya ${(typeof session.karyaScore === 'number' ? session.karyaScore : 3).toFixed(2)}/5 · ✅ ${session.completedJobs || 0} ${esc(L('jobsDoneBadge'))}</div>
        </div>
        ${session.kycVerified ? `<span class="bio-pill">✓ ${esc(L('kycVerifiedBadge'))}</span>` : ''}
      </div>
      <div class="toggles">
        <label class="toggle"><input type="checkbox" id="autoListen" ${autoListenMode ? 'checked' : ''}> ${esc(L('autoListen'))}</label>
      </div>
      <div class="chat" id="log"></div>
      <div id="stepHelper"></div>
      <form id="chatForm" class="chatbar">
        <input id="msg" placeholder="${esc(L('typePlaceholder'))}" autocomplete="off">
        <button class="volt-btn">${esc(L('send'))}</button>
      </form>
    </section>

    <div class="action-tiles">
      <div class="action-tile" id="tileJobs" tabindex="0" role="button">
        <span class="t-ico">🔍</span>
        <strong>${esc(L('tabJobs'))}</strong>
        <span class="t-badge" id="tileJobsCount">0</span>
      </div>
      <div class="action-tile" id="tileBook" tabindex="0" role="button">
        <span class="t-ico">✅</span>
        <strong>${esc(L('tabBookings'))}</strong>
        <span class="t-badge" id="tileBookCount">0</span>
      </div>
      <div class="action-tile" id="tileCard" tabindex="0" role="button">
        <span class="t-ico">🪪</span>
        <strong>${esc(L('tabProfile'))}</strong>
        <span class="t-badge" id="tileCardPct">0%</span>
      </div>
    </div>

    <h3 style="margin:6px 0 10px;">${esc(L('topJobs'))}</h3>
    <div id="top" class="stack-list"></div>`;

  $('tileJobs').onclick = () => goTab('jobs');
  $('tileBook').onclick = () => goTab('bookings');
  $('tileCard').onclick = () => goTab('profile');
  $('autoListen').onchange = (e) => {
    autoListenMode = e.target.checked;
    localStorage.setItem('kaam_autolisten', autoListenMode ? '1' : '0');
  };
  $('chatForm').onsubmit = (e) => {
    e.preventDefault();
    const val = $('msg').value.trim();
    if (!val) return;
    $('msg').value = '';
    handleWorkerVoiceCommand(val);
  };

  Promise.all([
    api(`/api/messages?userId=${session.id}`),
    api(`/api/dashboard?userId=${session.id}`),
  ]).then(([mRes, dRes]) => {
    if (mySeq !== navSeq) return;
    const log = $('log');
    if (!log) return;
    mRes.messages.forEach((m) => appendBubble(log, m.from, m.text));
    const step = (dRes.profile && dRes.profile.skill && dRes.profile.area) ? 'done' : 'skill';
    renderStepHelper($('stepHelper'), step);
  }).catch((err) => {
    if (mySeq === navSeq && $('log')) appendBubble($('log'), 'bot', err.message);
  });

  await refreshWorkerHome();
}

function jobCard(j) {
  const s = skillInfo(j.skill);
  const left = Math.max(0, (j.slots || 1) - (j.bookedCount || 0));
  const phone = j.employerPhone || '';
  return `<article class="card job">
    <div class="job-head-pic">
      <div class="job-ico-badge">${s.icon}</div>
      <div style="flex:1; min-width:0;">
        <h3 style="margin:0;">${esc(j.title)}</h3>
        <span class="pill" style="margin-top:4px;">${esc(skillLabel(j.skill))}</span>
      </div>
    </div>
    <div class="pay-pill">${esc(j.pay)} <small>/ ${esc(j.payType || 'day')}</small></div>
    <div class="meta-row">
      <span>📍 ${esc(j.area)}</span>
      ${j.shift ? `<span>🕒 ${esc(j.shift)}</span>` : ''}
      ${j.date ? `<span>📅 ${esc(j.date)}</span>` : ''}
      <span>👥 ${left} ${esc(L('slotsLeft'))}</span>
    </div>
    <p class="muted small" style="margin:0;">${esc(L('postedBy'))} <b>${esc(j.employerName)}</b></p>
    <div class="job-actions">
      ${j.booked ? `<button class="book-btn" disabled>${esc(L('bookedBtn'))}</button>` : `<button class="book-btn green-btn" data-book="${j.id}">${esc(L('bookWork'))}</button>`}
    </div>
    ${phone ? `<div class="contact-row">
      <a class="call" href="tel:${esc(phone)}">📞 ${esc(L('call'))}</a>
      <a class="wa-btn" href="${waUrl(phone, `Namaste ${j.employerName}, I saw "${j.title}" on KaryaSaathi`)}" target="_blank" rel="noopener noreferrer">💬 ${esc(L('whatsapp'))}</a>
    </div>` : ''}
  </article>`;
}

function bindJobCards(container, onBooked) {
  container.querySelectorAll('[data-book]').forEach((b) => {
    b.onclick = async () => {
      try {
        await api('/api/bookings', 'POST', { userId: session.id, jobId: b.dataset.book });
        b.textContent = L('bookedBtn');
        b.disabled = true;
        if (onBooked) onBooked();
      } catch (err) { toast(`⚠️ ${err.message}`); }
    };
  });
}

async function jobsPane(pane) {
  const mySeq = navSeq;
  let skill = voiceFilter.skill || '';
  const initialArea = voiceFilter.area || '';
  voiceFilter = { skill: '', area: '' };

  pane.innerHTML = `<input id="area" class="search" value="${esc(initialArea)}" placeholder="${esc(L('searchArea'))}">
    <div class="chips">
      <button class="chip ${skill === '' ? 'on' : ''}" data-skill="">${esc(L('allSkills'))}</button>
      ${SKILLS.map((s) => `<button class="chip ${skill === s ? 'on' : ''}" data-skill="${s}">${skillInfo(s).icon} ${esc(skillLabel(s))}</button>`).join('')}
    </div>
    <div id="list" class="grid"></div>`;
  const load = async () => {
    const areaVal = $('area') ? $('area').value.trim() : '';
    try {
      const q = `area=${encodeURIComponent(areaVal)}&skill=${encodeURIComponent(skill)}&userId=${session.id}`;
      const { jobs } = await api(`/api/jobs?${q}`);
      if (mySeq !== navSeq) return;
      const list = $('list');
      if (!list) return;
      list.innerHTML = jobs.length ? jobs.map(jobCard).join('') : empty(L('noMatchJobs'));
      bindJobCards(list, load);
      syncScreenState({
        tab: 'jobs',
        pageTitle: L('tabJobs'),
        filters: { skill, area: areaVal },
        visibleItems: jobs.slice(0, 12).map((j, i) => ({ index: i + 1, type: 'job', id: j.id, title: j.title, skill: j.skill, area: j.area, pay: j.pay, booked: !!j.booked })),
        summary: `Find Work: showing ${jobs.length} jobs (skill=${skill || 'all'}, area=${areaVal || 'all'}).`,
      });
    } catch (err) {
      if (mySeq === navSeq && $('list')) $('list').textContent = err.message;
    }
  };
  pane.querySelectorAll('.chip').forEach((c) => {
    c.onclick = () => {
      skill = c.dataset.skill;
      pane.querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === c));
      load();
    };
  });
  let timer;
  $('area').oninput = () => { clearTimeout(timer); timer = setTimeout(load, 250); };
  load();
}

async function workerBookings(pane) {
  const mySeq = navSeq;
  pane.innerHTML = `<div id="list" class="stack-list"></div>`;
  try {
    const { bookings } = await api(`/api/bookings?userId=${session.id}`);
    if (mySeq !== navSeq) return;
    $('list').innerHTML = bookings.length ? bookings.map((b) => {
      const statusText = L('status_' + (b.status || 'booked'));
      return `<article class="card stack">
        <div class="row">
          <div class="job-head-pic">
            <div class="job-ico-badge">${skillInfo(b.job.skill).icon}</div>
            <div>
              <h3 style="margin:0;">${esc(b.job.title)}</h3>
              <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:4px;">
                <span class="pill ${esc(b.status || 'booked')}">${esc(statusText)}</span>
                ${b.job.status === 'closed' ? `<span class="pill closed">${esc(L('status_closed'))}</span>` : ''}
                ${b.rating ? `<span class="pill star">★ ${b.rating}/5</span>` : ''}
              </div>
            </div>
          </div>
        </div>
        <p class="muted" style="margin:0;">📍 ${esc(b.job.area)} · <b>${esc(b.job.pay)}</b>/${esc(b.job.payType || 'day')} · ${esc(L('postedBy'))} <b>${esc(b.employer.name)}</b></p>
        <div class="contact-row">
          <a class="call" href="tel:${esc(b.employer.phone)}">📞 ${esc(L('call'))}</a>
          <a class="wa-btn" href="${waUrl(b.employer.phone, `Namaste ${b.employer.name}, I booked "${b.job.title}" on KaryaSaathi`)}" target="_blank" rel="noopener noreferrer">💬 ${esc(L('whatsapp'))}</a>
        </div>
        ${b.status === 'invited' ? `<button class="green-btn small" data-accept-offer="${b.id}">✅ ${esc(L('acceptOffer'))}</button>` : ''}
        ${(b.status === 'accepted' || b.status === 'booked') ? `<button class="volt-btn small" data-worker-done="${b.id}">✅ ${esc(L('workDoneBtn'))}</button>` : ''}
        ${!['completed', 'no_show', 'rejected'].includes(b.status) ? `<button class="danger-btn small" data-cancel-status="${esc(b.status)}" data-cancel="${b.id}">${esc(L('cancel'))}</button>` : ''}
      </article>`;
    }).join('') : empty(L('noBookings'));

    syncScreenState({
      tab: 'bookings',
      pageTitle: L('tabBookings'),
      visibleItems: bookings.slice(0, 12).map((b, i) => ({ index: i + 1, type: 'booking', id: b.id, title: b.job.title, status: b.status, employer: b.employer.name, area: b.job.area, pay: b.job.pay })),
      summary: `Booked tab: ${bookings.length} booking(s) (${bookings.filter((x) => x.status === 'invited').length} invited).`,
    });

    pane.querySelectorAll('[data-accept-offer]').forEach((b) => {
      b.onclick = async () => {
        try {
          await api(`/api/bookings/${b.dataset.acceptOffer}/accept`, 'POST', { userId: session.id });
          workerBookings(pane);
        } catch (err) { toast(`⚠️ ${err.message}`); }
      };
    });
    pane.querySelectorAll('[data-worker-done]').forEach((b) => {
      b.onclick = async () => {
        b.disabled = true;
        b.textContent = L('sending');
        try {
          await api(`/api/bookings/${b.dataset.workerDone}/worker-done`, 'POST', { userId: session.id });
          toast(`✅ ${L('confirmSent')}`, 5000);
          workerBookings(pane);
        } catch (err) {
          b.disabled = false;
          b.textContent = `✅ ${L('workDoneBtn')}`;
          toast(`⚠️ ${err.message}`);
        }
      };
    });
    pane.querySelectorAll('[data-cancel]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm(b.dataset.cancelStatus === 'accepted' ? L('confirmCancelAccepted') : L('confirmCancel'))) return;
        try {
          await api(`/api/bookings/${b.dataset.cancel}?userId=${session.id}`, 'DELETE');
          workerBookings(pane);
        } catch (err) { toast(`⚠️ ${err.message}`); }
      };
    });
  } catch (err) { if (mySeq === navSeq) showError(pane, err); }
}

async function profilePane(pane) {
  const mySeq = navSeq;
  try {
    const { profile: p, stats, user } = await api(`/api/dashboard?userId=${session.id}`);
    if (mySeq !== navSeq) return;
    let selSkill = p.skill || '';
    let selArea = p.area || '';
    let selExp = p.experience || '';
    let savedMsg = '';

    const calcComplete = () => {
      let c = 0;
      if (selSkill) c += 40;
      if (selArea.trim()) c += 40;
      if (selExp) c += 20;
      return c;
    };

    const syncCardScreen = () => {
      syncScreenState({
        tab: 'profile',
        pageTitle: L('tabProfile'),
        formDraft: { skill: selSkill, area: selArea, experience: selExp, completePct: calcComplete() },
        summary: `My Card: skill=${selSkill || 'not set'}, area=${selArea || 'not set'}, experience=${selExp || '0'} yrs.`,
      });
    };

    const renderProfile = () => {
      if (mySeq !== navSeq) return;
      const pct = stats ? calcComplete() : 0;
      const ks = user && typeof user.karyaScore === 'number' ? user.karyaScore : 3.0;
      const st = (user && user.karyaStats) || {};
      const ratingStr = user && user.ratingCount > 0 ? `★ ${user.rating}` : '—';
      pane.innerHTML = `<div class="stats narrow-l" style="margin-bottom:14px;">
          ${stat('Karya Score', `${ks.toFixed(2)} / 5`)}
          ${stat(L('ratingStat'), ratingStr)}
          ${stat(L('completedJobs'), user ? user.completedJobs : 0)}
          ${stat(L('profileStat'), pct + '%')}
        </div>
        <section class="card narrow-l stack" style="margin-bottom:14px;">
          <div class="row">
            <h3 style="margin:0;">🏅 Karya Score: <b>${ks.toFixed(2)} / 5.0</b></h3>
            <span class="pill karya">Base 3.00 · Max 5.00</span>
          </div>
          <div class="karya-breakdown">
            <div class="karya-item"><span>Base score</span><b>+3.00</b></div>
            <div class="karya-item"><span>Confirmed jobs (${st.confirmedCompleted || 0}×0.20)</span><b>+${((st.confirmedCompleted || 0) * 0.2).toFixed(2)}</b></div>
            <div class="karya-item"><span>On-time (${st.onTime || 0}×0.10)</span><b>+${((st.onTime || 0) * 0.1).toFixed(2)}</b></div>
            <div class="karya-item"><span>Payment confirmed (${st.paymentConfirmed || 0}×0.10)</span><b>+${((st.paymentConfirmed || 0) * 0.1).toFixed(2)}</b></div>
            <div class="karya-item"><span>Photo evidence (${st.photoAccepted || 0}×0.05)</span><b>+${((st.photoAccepted || 0) * 0.05).toFixed(2)}</b></div>
            <div class="karya-item"><span>Positive feedback (${st.positiveFeedback || 0}×0.05)</span><b>+${((st.positiveFeedback || 0) * 0.05).toFixed(2)}</b></div>
            <div class="karya-item"><span>Rehires (${st.rehires || 0}×0.10)</span><b>+${((st.rehires || 0) * 0.1).toFixed(2)}</b></div>
            <div class="karya-item"><span>Skills training (${st.skillModules || 0}×0.05)</span><b>+${((st.skillModules || 0) * 0.05).toFixed(2)}</b></div>
            <div class="karya-item"><span>Disputed (${st.disputed || 0}×-0.30)</span><b>-${((st.disputed || 0) * 0.3).toFixed(2)}</b></div>
            <div class="karya-item"><span>No-show / cancel (${st.noShowOrCancel || 0}×-0.20)</span><b>-${((st.noShowOrCancel || 0) * 0.2).toFixed(2)}</b></div>
            <div class="karya-item"><span>Invalid evidence (${st.invalidEvidence || 0}×-0.50)</span><b>-${((st.invalidEvidence || 0) * 0.5).toFixed(2)}</b></div>
          </div>
        </section>
        <section class="card narrow-l stack" style="margin-bottom:14px;">
          <div class="row">
            <h3 style="margin:0;">📜 ${esc(L('workHistoryTitle'))} (${((user && user.completedHistory) || []).length})</h3>
            <span class="pill completed">✅ ${user ? user.completedJobs : 0} ${esc(L('jobsDoneBadge'))}</span>
          </div>
          ${((user && user.completedHistory) || []).length
            ? user.completedHistory.map((h) => `<div class="sub">
                <div class="row">
                  <b>${skillInfo(h.skill).icon} ${esc(h.title)}</b>
                  <span class="pill completed">✓ Confirmed</span>
                </div>
                <p class="muted small" style="margin:4px 0;">🏢 ${esc(h.employerName)} · 📍 ${esc(h.area)} · <b>${esc(h.pay)}</b>/${esc(h.payType || 'day')}</p>
                <div style="display:flex; gap:6px; flex-wrap:wrap;">
                  ${h.rating ? `<span class="pill star">★ ${h.rating}/5</span>` : ''}
                  ${h.onTime ? `<span class="pill karya">On-time</span>` : ''}
                  ${h.paymentConfirmed ? `<span class="pill karya">Paid</span>` : ''}
                  ${h.photoAccepted ? `<span class="pill karya">Photo OK</span>` : ''}
                  ${h.disputed ? `<span class="pill no_show">Disputed</span>` : ''}
                </div>
                ${h.review ? `<p class="small" style="margin:4px 0 0;">“${esc(h.review)}”</p>` : ''}
              </div>`).join('')
            : `<p class="muted small" style="margin:0;">${esc(L('noHistoryYet'))}</p>`}
        </section>
        <section class="card narrow-l stack">
          <p class="muted" style="margin:0;">${esc(L('profileSub'))}</p>
          <div class="bar"><span style="width:${pct}%"></span></div>

          <div>
            <h3 style="margin-bottom:8px;">${esc(L('tapYourWork'))}</h3>
            <div class="skill-grid">
              ${SKILLS.map((s) => `<button type="button" class="skill-tile ${selSkill === s ? 'on' : ''}" data-pskill="${s}">
                <span class="ico">${skillInfo(s).icon}</span><span>${esc(skillLabel(s))}</span>
              </button>`).join('')}
            </div>
          </div>

          <div>
            <h3 style="margin-bottom:8px;">${esc(L('tapYourCity'))}</h3>
            <div class="chips" style="margin-bottom:8px;">
              ${CITIES.map((c) => `<button type="button" class="chip ${selArea.toLowerCase() === c.toLowerCase() ? 'on' : ''}" data-pcity="${esc(c)}">📍 ${esc(c)}</button>`).join('')}
            </div>
            <input id="pAreaInput" value="${esc(selArea)}" placeholder="${esc(L('otherCity'))}">
          </div>

          <div>
            <h3 style="margin-bottom:8px;">${esc(L('tapYears'))}</h3>
            <div class="chips" style="margin-bottom:0;">
              ${['1', '2', '3', '5', '8'].map((y) => `<button type="button" class="chip ${selExp === y ? 'on' : ''}" data-pexp="${y}">${y === '8' ? '8+' : y} ${esc(L('yrs'))}</button>`).join('')}
            </div>
          </div>

          <button type="button" class="green-btn" id="savePicProfile">✅ ${esc(L('saveProfile'))}</button>
          <p class="ok" id="ok">${esc(savedMsg)}</p><p class="err" id="err"></p>
        </section>`;

      pane.querySelectorAll('[data-pskill]').forEach((b) => {
        b.onclick = () => { selSkill = b.dataset.pskill; savedMsg = ''; renderProfile(); };
      });
      pane.querySelectorAll('[data-pcity]').forEach((b) => {
        b.onclick = () => { selArea = b.dataset.pcity; savedMsg = ''; renderProfile(); };
      });
      $('pAreaInput').oninput = (e) => { selArea = e.target.value; syncCardScreen(); };
      pane.querySelectorAll('[data-pexp]').forEach((b) => {
        b.onclick = () => { selExp = b.dataset.pexp; savedMsg = ''; renderProfile(); };
      });
      $('savePicProfile').onclick = async () => {
        $('err').textContent = '';
        try {
          const updated = await api('/api/profile', 'PUT', { userId: session.id, skill: selSkill, area: selArea.trim(), experience: selExp });
          saveSession({ ...session, profile: updated.profile || { skill: selSkill, area: selArea.trim(), experience: selExp } });
          savedMsg = L('profileSaved');
          renderProfile();
        } catch (err) { $('err').textContent = err.message; }
      };
      syncCardScreen();
    };
    renderProfile();
  } catch (err) { if (mySeq === navSeq) showError(pane, err); }
}

async function skillsPane(pane) {
  const mySeq = navSeq;
  let selSkill = (session.profile && session.profile.skill) || 'all';
  pane.innerHTML = `<div class="bento-banner" style="margin-bottom:14px;">
      <div>
        <h1>🎓 ${esc(L('skillsHeroTitle'))}</h1>
        <p>${esc(L('skillsHeroSub'))}</p>
      </div>
      <div class="pill karya" id="skillsKsBadge" style="font-size:14px; padding:8px 14px;">Karya 3.00 / 5.0</div>
    </div>
    <div class="chips" id="skFilter">
      <button type="button" class="chip ${selSkill === 'all' ? 'on' : ''}" data-sk="all">${esc(L('allSkills'))}</button>
      ${['electrician', 'plumber', 'painter', 'carpenter', 'driver', 'cook', 'other'].map((s) =>
        `<button type="button" class="chip ${selSkill === s ? 'on' : ''}" data-sk="${s}">${skillInfo(s).icon} ${esc(skillLabel(s))}</button>`
      ).join('')}
    </div>
    <section class="card stack" style="margin-bottom:14px;">
      <div class="row">
        <h3 style="margin:0;">🤖 ${esc(L('aiCoachTitle'))}</h3>
        <span class="pill">+0.05 Karya Score</span>
      </div>
      <div class="chips" style="margin-bottom:0;" id="coachPrompts">
        <button type="button" class="chip" data-cp="${esc(L('safetyTipsBtn'))}">🛡️ ${esc(L('safetyTipsBtn'))}</button>
        <button type="button" class="chip" data-cp="${esc(L('qualityTipsBtn'))}">⭐ ${esc(L('qualityTipsBtn'))}</button>
        <button type="button" class="chip" data-cp="${esc(L('etiquetteTipsBtn'))}">🤝 ${esc(L('etiquetteTipsBtn'))}</button>
      </div>
      <form id="coachForm" class="chatbar">
        <input id="coachInput" placeholder="${esc(L('coachPlaceholder'))}" autocomplete="off">
        <button class="volt-btn">${esc(L('askAiBtn'))}</button>
      </form>
      <div id="coachAnswer" class="hidden" style="background:var(--bg); border:1px solid var(--line); border-radius:14px; padding:12px;">
        <p id="coachReply" style="margin:0 0 8px;"></p>
        <button type="button" class="green-btn small" id="coachCompleteBtn">✅ ${esc(L('markCoachDone'))}</button>
      </div>
    </section>
    <h3 style="margin:4px 0 10px;">📺 ${esc(L('youtubeLessonsTitle'))}</h3>
    <div id="lessonList" class="grid"></div>`;

  const loadLessons = async () => {
    try {
      const d = await api(`/api/skills/lessons?userId=${session.id}&skill=${encodeURIComponent(selSkill)}&lang=${encodeURIComponent(lang)}`);
      if (mySeq !== navSeq || !$('lessonList')) return;
      if ($('skillsKsBadge')) $('skillsKsBadge').textContent = `Karya ${(d.karyaScore ?? 3.0).toFixed(2)} / 5.0`;
      const lessons = d.lessons || [];
      $('lessonList').innerHTML = lessons.length ? lessons.map((l) => `<article class="card stack">
        <div class="row">
          <span class="pill">${skillInfo(l.skill).icon} ${esc(skillLabel(l.skill))}</span>
          <span class="pill">${esc(l.duration)}</span>
        </div>
        <h3 style="margin:0;">${esc(l.title)}</h3>
        <p class="muted small" style="margin:0;">💡 ${esc(l.tips)}</p>
        <div class="actions-col">
          <a class="soft-btn small" style="text-decoration:none; display:inline-flex; align-items:center;" href="${esc(l.youtubeUrl)}" target="_blank" rel="noopener noreferrer">▶️ ${esc(L('watchYoutube'))}</a>
          ${l.completed
            ? `<button type="button" class="green-btn small" disabled>✓ ${esc(L('completedLesson'))}</button>`
            : `<button type="button" class="volt-btn small" data-done-lesson="${l.id}">✅ ${esc(L('completeLesson'))}</button>`}
        </div>
      </article>`).join('') : empty(L('noLessons'));

      $('lessonList').querySelectorAll('[data-done-lesson]').forEach((btn) => {
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            const res = await api('/api/skills/complete', 'POST', { userId: session.id, lessonId: btn.dataset.doneLesson, method: 'youtube' });
            showVoiceBanner(`🎓 <strong>Karya Score: ${res.karyaScore.toFixed(2)} / 5.0</strong>`, 5000);
            loadLessons();
          } catch (err) {
            btn.disabled = false;
            toast(`⚠️ ${err.message}`);
          }
        };
      });

      syncScreenState({
        tab: 'skills',
        pageTitle: L('tabSkills'),
        filters: { skill: selSkill },
        visibleItems: lessons.slice(0, 12).map((l, i) => ({ index: i + 1, type: 'lesson', id: l.id, title: l.title, completed: l.completed })),
        summary: `Skills tab (skill=${selSkill}): Karya Score ${(d.karyaScore ?? 3.0).toFixed(2)}/5, showing ${lessons.length} YouTube lessons + AI Coach.`,
      });
    } catch (err) { if (mySeq === navSeq) showError(pane, err); }
  };

  $('skFilter').querySelectorAll('[data-sk]').forEach((c) => {
    c.onclick = () => {
      selSkill = c.dataset.sk;
      $('skFilter').querySelectorAll('[data-sk]').forEach((x) => x.classList.toggle('on', x === c));
      loadLessons();
    };
  });

  const askCoach = async (question) => {
    $('coachAnswer').classList.remove('hidden');
    $('coachReply').textContent = L('thinking');
    try {
      const res = await api('/api/skills/ai-coach', 'POST', {
        userId: session.id,
        skill: selSkill === 'all' ? ((session.profile && session.profile.skill) || 'other') : selSkill,
        question,
        lang,
      });
      $('coachReply').textContent = res.reply;
    } catch (err) {
      $('coachReply').textContent = err.message;
    }
  };

  $('coachPrompts').querySelectorAll('[data-cp]').forEach((b) => {
    b.onclick = () => askCoach(b.dataset.cp);
  });
  $('coachForm').onsubmit = (e) => {
    e.preventDefault();
    const q = $('coachInput').value.trim();
    if (!q) return;
    $('coachInput').value = '';
    askCoach(q);
  };
  $('coachCompleteBtn').onclick = async () => {
    const sk = selSkill === 'all' ? ((session.profile && session.profile.skill) || 'other') : selSkill;
    try {
      const res = await api('/api/skills/complete', 'POST', {
        userId: session.id,
        lessonId: `ai-${sk}`,
        method: 'ai_coach',
      });
      showVoiceBanner(`🤖 <strong>AI Coaching completed! Karya Score: ${res.karyaScore.toFixed(2)} / 5.0</strong>`, 5000);
      loadLessons();
    } catch (err) { toast(`⚠️ ${err.message}`); }
  };

  loadLessons();
}

// ---- Employer Views ----
function employerTab(key, pane) {
  ({ home: employerHome, jobs: myJobs, workers: workersDirectory, post: postPane })[key](pane);
}

async function employerHome(pane) {
  const mySeq = navSeq;
  let filter = 'all';
  pane.innerHTML = `<div class="bento-banner">
      <div>
        <h1>${esc(L('hiUser'))}, ${esc(session.name)}</h1>
        <p>${esc(L('empSub'))}</p>
      </div>
      <button class="volt-btn" id="goPost">${esc(L('postJobBtn'))}</button>
    </div>
    <div class="stats" id="stats" style="margin-bottom:16px;"></div>
    <div class="row" style="margin-bottom:10px;">
      <h3 style="margin:0;">${esc(L('recentBookings'))}</h3>
      <div class="chips" style="margin-bottom:0;" id="empFilter">
        <button type="button" class="chip on" data-ef="all">${esc(L('filterAll'))}</button>
        <button type="button" class="chip" data-ef="pending">${esc(L('filterPending'))}</button>
        <button type="button" class="chip" data-ef="accepted">${esc(L('status_accepted'))}</button>
        <button type="button" class="chip" data-ef="completed">${esc(L('filterCompleted'))}</button>
      </div>
    </div>
    <div id="list" class="stack-list"></div>`;
  $('goPost').onclick = () => goTab('post');

  let allBookings = [];
  const renderList = () => {
    if (mySeq !== navSeq) return;
    const filtered = allBookings.filter((b) => {
      const st = b.status || 'booked';
      if (filter === 'pending') return st === 'booked' || st === 'invited' || st === 'completion_requested';
      if (filter === 'accepted') return st === 'accepted';
      if (filter === 'completed') return st === 'completed';
      return true;
    });
    if (!$('list')) return;
    $('list').innerHTML = filtered.length
      ? filtered.map((b) => employerBookingCard(b)).join('')
      : empty(L('noEmpBookings'));
    bindEmployerBookingActions($('list'), () => employerHome(pane));
    syncScreenState({
      tab: 'home',
      pageTitle: L('tabEmpHome'),
      filters: { bookingFilter: filter },
      visibleItems: filtered.slice(0, 12).map((b, i) => ({ index: i + 1, type: 'booking', id: b.id, workerName: b.worker.name, jobTitle: b.job.title, status: b.status || 'booked' })),
      summary: `Employer Dashboard (filter=${filter}): showing ${filtered.length} worker booking(s).`,
    });
  };

  $('empFilter').querySelectorAll('[data-ef]').forEach((c) => {
    c.onclick = () => {
      filter = c.dataset.ef;
      $('empFilter').querySelectorAll('[data-ef]').forEach((x) => x.classList.toggle('on', x === c));
      renderList();
    };
  });

  try {
    const d = await api(`/api/dashboard?userId=${session.id}`);
    if (mySeq !== navSeq) return;
    if ($('stats')) {
      $('stats').innerHTML = stat(L('openJobsStat'), d.stats.open)
        + stat(L('totalJobsStat'), d.stats.total)
        + stat(L('workersBookedStat'), d.stats.bookings);
    }
    allBookings = d.bookings || [];
    renderList();
  } catch (err) { if (mySeq === navSeq) showError(pane, err); }
}

function renderRateBoxHtml(bookingId) {
  return `<div class="rate-box hidden" id="rate-${bookingId}">
    <div class="star-picker" data-stars="${bookingId}" data-val="5">
      <span class="small" style="font-weight:700;">${esc(L('ratePrompt'))}</span>
      ${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="star-btn ${n === 5 ? 'on' : ''}" data-star="${n}">★ ${n}</button>`).join('')}
    </div>
    <div class="karya-checks">
      <label class="karya-check"><input type="checkbox" id="ks-ontime-${bookingId}" checked> On-time (+0.10)</label>
      <label class="karya-check"><input type="checkbox" id="ks-pay-${bookingId}" checked> Payment confirmed (+0.10)</label>
      <label class="karya-check"><input type="checkbox" id="ks-photo-${bookingId}"> Photo accepted (+0.05)</label>
      <label class="karya-check"><input type="checkbox" id="ks-dispute-${bookingId}"> Disputed (-0.30)</label>
      <label class="karya-check"><input type="checkbox" id="ks-invalid-${bookingId}"> Invalid evidence (-0.50)</label>
    </div>
    <input id="rev-${bookingId}" placeholder="${esc(L('reviewPlaceholder'))}">
    <div class="actions-col">
      <button type="button" class="green-btn small" data-submit-rate="${bookingId}">✅ ${esc(L('submitRating'))}</button>
      <button type="button" class="ghost small" data-cancel-rate="${bookingId}">${esc(L('cancel'))}</button>
    </div>
  </div>`;
}

function employerBookingCard(b) {
  const st = b.status || 'booked';
  const starTxt = b.worker.ratingCount > 0 ? `★ ${b.worker.rating} (${b.worker.completedJobs})` : L('newWorker');
  const ksTxt = `Karya ${typeof b.worker.karyaScore === 'number' ? b.worker.karyaScore.toFixed(1) : '3.0'}/5`;
  return `<article class="card">
    <div class="row">
      <div>
        <div class="row" style="justify-content:flex-start; gap:8px;">
          <h3>${esc(b.worker.name)}</h3>
          <span class="pill">${skillInfo(b.worker.skill).icon} ${esc(skillLabel(b.worker.skill))}</span>
          <span class="pill karya">${esc(ksTxt)}</span>
          <span class="pill star">${esc(starTxt)}</span>
          <span class="pill ${esc(st)}">${esc(L('status_' + st))}</span>
        </div>
        <p class="muted" style="margin:4px 0 0;">${esc(b.job.title)} · ${esc(b.worker.area || b.job.area)}</p>
      </div>
      <div class="actions-col">
        <a class="call" href="tel:${esc(b.worker.phone)}">📞 ${esc(L('call'))}</a>
        <a class="wa-btn" href="${waUrl(b.worker.phone, `Namaste ${b.worker.name}, regarding "${b.job.title}" on KaryaSaathi`)}" target="_blank" rel="noopener noreferrer">💬 ${esc(L('whatsapp'))}</a>
        ${st === 'booked' ? `<button class="green-btn small" data-bstatus="${b.id}:accepted">${esc(L('accept'))}</button>
          <button class="danger-btn small" data-bstatus="${b.id}:rejected">${esc(L('reject'))}</button>` : ''}
        ${st === 'accepted' ? `<button class="danger-btn small" data-bstatus="${b.id}:no_show">${esc(L('status_no_show'))}</button>` : ''}
        ${(st === 'accepted' || st === 'booked' || st === 'completion_requested') ? `<button class="soft-btn small" data-open-rate="${b.id}">${esc(st === 'completion_requested' ? L('confirmAndRate') : L('markDone'))}</button>` : ''}
        ${b.rating ? `<span class="pill star">Rated ★ ${b.rating}</span>` : ''}
      </div>
    </div>
    ${renderRateBoxHtml(b.id)}
  </article>`;
}

function bindEmployerBookingActions(container, reload) {
  container.querySelectorAll('[data-bstatus]').forEach((btn) => {
    btn.onclick = async () => {
      const [id, status] = btn.dataset.bstatus.split(':');
      try {
        await api(`/api/bookings/${id}/status`, 'POST', { userId: session.id, status });
        reload();
      } catch (err) { toast(`⚠️ ${err.message}`); }
    };
  });
  container.querySelectorAll('[data-open-rate]').forEach((btn) => {
    btn.onclick = () => {
      const box = document.getElementById(`rate-${btn.dataset.openRate}`);
      if (box) box.classList.toggle('hidden');
    };
  });
  container.querySelectorAll('[data-cancel-rate]').forEach((btn) => {
    btn.onclick = () => {
      const box = document.getElementById(`rate-${btn.dataset.cancelRate}`);
      if (box) box.classList.add('hidden');
    };
  });
  container.querySelectorAll('[data-stars]').forEach((picker) => {
    picker.querySelectorAll('[data-star]').forEach((sb) => {
      sb.onclick = () => {
        picker.dataset.val = sb.dataset.star;
        picker.querySelectorAll('[data-star]').forEach((x) => x.classList.toggle('on', Number(x.dataset.star) <= Number(sb.dataset.star)));
      };
    });
  });
  container.querySelectorAll('[data-submit-rate]').forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.submitRate;
      const picker = container.querySelector(`[data-stars="${id}"]`);
      const rating = Math.min(5, Math.max(1, Number(picker && picker.dataset.val) || 5));
      const revEl = document.getElementById(`rev-${id}`);
      const review = revEl ? revEl.value.trim() : '';
      const onTime = Boolean(document.getElementById(`ks-ontime-${id}`)?.checked);
      const paymentConfirmed = Boolean(document.getElementById(`ks-pay-${id}`)?.checked);
      const photoAccepted = Boolean(document.getElementById(`ks-photo-${id}`)?.checked);
      const disputed = Boolean(document.getElementById(`ks-dispute-${id}`)?.checked);
      const invalidEvidence = Boolean(document.getElementById(`ks-invalid-${id}`)?.checked);
      try {
        await api(`/api/bookings/${id}/status`, 'POST', {
          userId: session.id, status: 'completed', rating, review,
          onTime, paymentConfirmed, photoAccepted, disputed, invalidEvidence,
        });
        reload();
      } catch (err) { toast(`⚠️ ${err.message}`); }
    };
  });
}

async function myJobs(pane) {
  const mySeq = navSeq;
  let jobFilter = 'all';
  pane.innerHTML = `<div class="row" style="margin-bottom:12px;">
      <div class="chips" style="margin-bottom:0;" id="jobFilter">
        <button type="button" class="chip on" data-jf="all">${esc(L('filterAll'))}</button>
        <button type="button" class="chip" data-jf="open">${esc(L('status_open'))}</button>
        <button type="button" class="chip" data-jf="closed">${esc(L('status_closed'))}</button>
      </div>
      <button type="button" class="volt-btn small" id="myJobsPost">${esc(L('postJobBtn'))}</button>
    </div>
    <div id="list" class="stack-list"></div>`;
  $('myJobsPost').onclick = () => goTab('post');

  let allJobs = [];
  const renderJobs = () => {
    if (mySeq !== navSeq || !$('list')) return;
    const shown = allJobs.filter((j) => jobFilter === 'all' || j.status === jobFilter);
    $('list').innerHTML = shown.length ? shown.map((j) => `<article class="card">
      <div class="row">
        <h3>${skillInfo(j.skill).icon} ${esc(j.title)}</h3>
        <span class="pill ${esc(j.status)}">${esc(L('status_' + j.status))}</span>
      </div>
      <p class="muted" style="margin:4px 0;">${esc(skillLabel(j.skill))} · 📍 ${esc(j.area)} · <b>${esc(j.pay)}</b>/${esc(j.payType || 'day')}${j.shift ? ' · 🕒 ' + esc(j.shift) : ''}${j.date ? ' · 📅 ' + esc(j.date) : ''} · 👥 ${j.bookedCount}/${j.slots}</p>
      ${j.workers.map((w) => `<div class="row sub">
        <span><b>${esc(w.name)}</b> · ${esc(skillLabel(w.skill))} · <span class="pill star">${w.ratingCount ? '★ ' + w.rating : esc(L('newWorker'))}</span> <span class="pill ${esc(w.status)}">${esc(L('status_' + w.status))}</span></span>
        <div class="actions-col">
          <a class="call" href="tel:${esc(w.phone)}">📞 ${esc(L('call'))}</a>
          <a class="wa-btn" href="${waUrl(w.phone, `Namaste ${w.name}, regarding "${j.title}" on KaryaSaathi`)}" target="_blank" rel="noopener noreferrer">💬</a>
          ${w.status === 'booked' ? `<button class="green-btn small" data-bstatus="${w.bookingId}:accepted">${esc(L('accept'))}</button>
            <button class="danger-btn small" data-bstatus="${w.bookingId}:rejected">${esc(L('reject'))}</button>` : ''}
          ${w.status === 'accepted' ? `<button class="danger-btn small" data-bstatus="${w.bookingId}:no_show">${esc(L('status_no_show'))}</button>` : ''}
          ${w.status === 'invited' ? `<button class="ghost small" data-bstatus="${w.bookingId}:rejected">${esc(L('withdrawInvite'))}</button>` : ''}
          ${['booked', 'accepted', 'completion_requested'].includes(w.status) ? `<button class="soft-btn small" data-open-rate="${w.bookingId}">${esc(w.status === 'completion_requested' ? L('confirmAndRate') : L('markDone'))}</button>` : ''}
        </div>
        ${renderRateBoxHtml(w.bookingId)}
      </div>`).join('')}
      <div class="actions-col" style="margin-top:10px;">
        ${j.status === 'open'
          ? `<button class="ghost small" data-close="${j.id}">${esc(L('closeJob'))}</button>`
          : `<button class="soft-btn small" data-reopen="${j.id}">${esc(L('reopenJob'))}</button>`}
      </div>
    </article>`).join('') : empty(L('noEmpBookings'));

    bindEmployerBookingActions($('list'), () => myJobs(pane));
    $('list').querySelectorAll('[data-close]').forEach((b) => {
      b.onclick = async () => {
        try {
          await api(`/api/jobs/${b.dataset.close}/close`, 'POST', { userId: session.id });
          myJobs(pane);
        } catch (err) { toast(`⚠️ ${err.message}`); }
      };
    });
    $('list').querySelectorAll('[data-reopen]').forEach((b) => {
      b.onclick = async () => {
        try {
          await api(`/api/jobs/${b.dataset.reopen}/reopen`, 'POST', { userId: session.id });
          myJobs(pane);
        } catch (err) { toast(`⚠️ ${err.message}`); }
      };
    });
    syncScreenState({
      tab: 'jobs',
      pageTitle: L('tabEmpJobs'),
      filters: { jobFilter },
      visibleItems: shown.slice(0, 12).map((j, i) => ({ index: i + 1, type: 'job', id: j.id, title: j.title, status: j.status, area: j.area, pay: j.pay, bookedCount: j.bookedCount, slots: j.slots })),
      summary: `Employer My Jobs (filter=${jobFilter}): showing ${shown.length} job(s).`,
    });
  };

  $('jobFilter').querySelectorAll('[data-jf]').forEach((c) => {
    c.onclick = () => {
      jobFilter = c.dataset.jf;
      $('jobFilter').querySelectorAll('[data-jf]').forEach((x) => x.classList.toggle('on', x === c));
      renderJobs();
    };
  });

  try {
    const { jobs } = await api(`/api/jobs/mine?userId=${session.id}`);
    if (mySeq !== navSeq) return;
    allJobs = jobs || [];
    renderJobs();
  } catch (err) { if (mySeq === navSeq) showError(pane, err); }
}

async function workersDirectory(pane) {
  const mySeq = navSeq;
  let skill = voiceFilter.skill || '';
  const initialArea = voiceFilter.area || '';
  voiceFilter = { skill: '', area: '' };

  pane.innerHTML = `<input id="wArea" class="search" value="${esc(initialArea)}" placeholder="${esc(L('areaLabel'))}">
    <div class="chips">
      <button class="chip ${skill === '' ? 'on' : ''}" data-skill="">${esc(L('allSkills'))}</button>
      ${SKILLS.slice(0, 11).map((s) => `<button class="chip ${skill === s ? 'on' : ''}" data-skill="${s}">${skillInfo(s).icon} ${esc(skillLabel(s))}</button>`).join('')}
    </div>
    <div id="wList" class="grid"></div>`;
  let myOpenJobs = [];
  const load = async () => {
    const areaVal = $('wArea') ? $('wArea').value.trim() : '';
    try {
      const q = `userId=${session.id}&skill=${encodeURIComponent(skill)}&area=${encodeURIComponent(areaVal)}`;
      const [wRes, jRes] = await Promise.all([
        api(`/api/workers?${q}`),
        api(`/api/jobs/mine?userId=${session.id}`),
      ]);
      if (mySeq !== navSeq || !$('wList')) return;
      const workers = wRes.workers || [];
      myOpenJobs = (jRes.jobs || []).filter((j) => j.status === 'open' && j.bookedCount < j.slots);

      $('wList').innerHTML = workers.length ? workers.map((w) => `<article class="card">
        <div class="row">
          <h3>${esc(w.name)}</h3>
          <div style="display:flex; gap:6px; align-items:center;">
            <span class="pill karya">Karya ${typeof w.karyaScore === 'number' ? w.karyaScore.toFixed(1) : '3.0'}/5</span>
            <span class="pill star">${w.ratingCount ? '★ ' + w.rating : esc(L('newWorker'))}</span>
          </div>
        </div>
        <p style="margin:4px 0;">${skillInfo(w.skill).icon} <b>${esc(skillLabel(w.skill))}</b> · <span class="pill completed">✅ ${w.completedJobs || 0} ${esc(L('jobsDoneBadge'))}</span></p>
        <p class="muted small" style="margin:2px 0;">📍 ${esc(w.area)} · ${esc(w.experience || 0)} ${esc(L('yrs'))}</p>
        ${(w.completedHistory && w.completedHistory.length) ? `<div class="sub" style="margin-top:6px;">
          <b class="small">📜 ${esc(L('workHistoryTitle'))}:</b>
          ${w.completedHistory.slice(0, 2).map((h) => `<div class="small muted">• ${esc(h.title)} (${esc(h.employerName)})${h.rating ? ` ★ ${h.rating}` : ''}</div>`).join('')}
        </div>` : ''}
        <div class="contact-row" style="margin-top:10px;">
          <a class="call" href="tel:${esc(w.phone)}">📞 ${esc(L('call'))}</a>
          <a class="wa-btn" href="${waUrl(w.phone, `Namaste ${w.name}, I found your profile on KaryaSaathi`)}" target="_blank" rel="noopener noreferrer">💬 ${esc(L('whatsapp'))}</a>
        </div>
        ${myOpenJobs.length ? `<div class="invite-row">
          <select id="inv-sel-${w.id}">${myOpenJobs.map((j) => `<option value="${j.id}">${esc(j.title)} (${esc(j.area)})</option>`).join('')}</select>
          <button type="button" class="volt-btn small" data-invite="${w.id}">${esc(L('inviteToJob'))}</button>
        </div>` : `<p class="muted small" style="margin:8px 0 0;">${esc(L('noOpenJobsToInvite'))}</p>`}
        <p class="ok small" id="inv-ok-${w.id}"></p>
      </article>`).join('') : empty(L('noWorkers'));

      syncScreenState({
        tab: 'workers',
        pageTitle: L('tabEmpWorkers'),
        filters: { skill, area: areaVal },
        visibleItems: workers.slice(0, 12).map((w, i) => ({ index: i + 1, type: 'worker', id: w.id, name: w.name, skill: w.skill, area: w.area, rating: w.rating })),
        summary: `Employer Workers Directory (skill=${skill || 'all'}, area=${areaVal || 'all'}): showing ${workers.length} worker(s).`,
      });

      $('wList').querySelectorAll('[data-invite]').forEach((btn) => {
        btn.onclick = async () => {
          const wid = btn.dataset.invite;
          const jobId = $(`inv-sel-${wid}`).value;
          try {
            await api(`/api/jobs/${jobId}/invite`, 'POST', { userId: session.id, workerId: wid });
            $(`inv-ok-${wid}`).textContent = L('invitedSent');
            btn.disabled = true;
          } catch (err) { toast(`⚠️ ${err.message}`); }
        };
      });
    } catch (err) { if (mySeq === navSeq) showError(pane, err); }
  };
  pane.querySelectorAll('.chip').forEach((c) => {
    c.onclick = () => {
      skill = c.dataset.skill;
      pane.querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === c));
      load();
    };
  });
  let timer;
  $('wArea').oninput = () => { clearTimeout(timer); timer = setTimeout(load, 250); };
  load();
}

function postPane(pane) {
  const templates = [
    { label: '⚡ Electrician', title: 'Fix ceiling fans & wiring', skill: 'electrician', pay: 'Rs 700' },
    { label: '🔧 Plumber', title: 'Bathroom & sink pipe repair', skill: 'plumber', pay: 'Rs 650' },
    { label: '🎨 Painter', title: 'Room wall painting', skill: 'painter', pay: 'Rs 800' },
    { label: '🚗 Driver', title: 'Local delivery driver', skill: 'driver', pay: 'Rs 900' },
    { label: '🍳 Cook', title: 'Home / hotel cook', skill: 'cook', pay: 'Rs 600' },
  ];
  pane.innerHTML = `<section class="card narrow-l">
      <p class="muted" style="margin:0 0 10px;">${esc(L('postJobSub'))}</p>
      <div class="chips" style="margin-bottom:14px;">
        ${templates.map((tp, i) => `<button type="button" class="chip" data-tpl="${i}">${tp.label}</button>`).join('')}
      </div>
      <form id="jobForm" class="stack">
      <label>${esc(L('jobTitleLabel'))}<input name="title" required placeholder="e.g. Fix 3 ceiling fans"></label>
      <div class="form-grid">
        <label>${esc(L('skillLabel'))}<select name="skill">${skillOptions()}</select></label>
        <label>${esc(L('areaLabel'))}<input name="area" required placeholder="e.g. Pune Camp"></label>
      </div>
      <div class="form-grid">
        <label>${esc(L('payLabel'))}<input name="pay" required placeholder="e.g. Rs 700"></label>
        <label>${esc(L('payTypeLabel'))}<select name="payType">
          <option value="day">Per day</option>
          <option value="hour">Per hour</option>
          <option value="fixed">Fixed</option>
        </select></label>
      </div>
      <div class="form-grid">
        <label>${esc(L('shiftLabel'))}<input name="shift" placeholder="e.g. 9 AM - 5 PM"></label>
        <label>${esc(L('dateLabel'))}<input name="date" placeholder="e.g. Tomorrow"></label>
      </div>
      <label>${esc(L('slotsLabel'))}<input name="slots" type="number" min="1" max="20" value="1"></label>
      <button class="volt-btn">${esc(L('postSubmit'))}</button>
      <p class="err" id="err"></p>
      <div class="row hidden" id="postDoneRow">
        <p class="ok" id="ok" style="margin:0;"></p>
        <button type="button" class="soft-btn small" id="goMyJobs">${esc(L('viewMyJobs'))}</button>
      </div>
    </form></section>`;

  const syncPostForm = () => {
    const form = $('jobForm');
    if (!form) return;
    const f = Object.fromEntries(new FormData(form));
    syncScreenState({
      tab: 'post',
      pageTitle: L('tabEmpPost'),
      formDraft: { title: f.title || '', skill: f.skill || '', area: f.area || '', pay: f.pay || '', slots: f.slots || '1' },
      summary: `Employer Post Job form (title="${f.title || ''}", skill="${f.skill || ''}", area="${f.area || ''}").`,
    });
  };

  pane.querySelectorAll('[data-tpl]').forEach((btn) => {
    btn.onclick = () => {
      const tp = templates[Number(btn.dataset.tpl)];
      const f = $('jobForm');
      f.title.value = tp.title;
      f.skill.value = tp.skill;
      f.pay.value = tp.pay;
      syncPostForm();
    };
  });
  $('jobForm').oninput = syncPostForm;
  syncPostForm();
  $('goMyJobs').onclick = () => goTab('jobs');

  $('jobForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    $('err').textContent = '';
    $('ok').textContent = '';
    $('postDoneRow').classList.add('hidden');
    try {
      await api('/api/jobs', 'POST', { ...f, userId: session.id });
      e.target.reset();
      $('ok').textContent = L('jobPosted');
      $('postDoneRow').classList.remove('hidden');
    } catch (err) { $('err').textContent = err.message; }
  };
}

show();
