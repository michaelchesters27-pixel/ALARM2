const state = {
  data: null,
  settings: null,
  activeEvents: [],
  audioCtx: null,
  soundArmed: false,
  ringTimer: null,
  nextRefreshTimer: null,
  nextRefreshAt: null,
  lastLoad: null,
  runtime: null,
  pin: localStorage.getItem('xau_alarm_pin') || '',
};

const app = document.getElementById('app');
const errorBox = document.getElementById('error');
const soundBtn = document.getElementById('soundBtn');

function esc(v) { return String(v ?? '').replace(/[&<>'"]/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', "'":'&#39;', '"':'&quot;' }[ch])); }
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }
function fmt(v, d = 2) { const n = Number(v); return Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: d }) : '—'; }
function money(v) { const n = Number(v); return Number.isFinite(n) ? `$${fmt(n, 2)}` : '—'; }
function dt(v) { if (!v) return '—'; const d = new Date(v); return Number.isFinite(d.getTime()) ? d.toLocaleString() : '—'; }
function ago(v) {
  if (!v) return '—';
  const t = new Date(v).getTime();
  if (!Number.isFinite(t)) return '—';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.round(m / 60)}h ago`;
}
function setError(message) {
  if (!message) { errorBox.classList.add('hidden'); errorBox.textContent = ''; return; }
  errorBox.textContent = message;
  errorBox.classList.remove('hidden');
}

function defaultSettings() {
  const base = { warning: false, hit: false, close: false, warningDistance: 2 };
  return {
    _meta: { scheduleMode: 'server_m5_plus_3', serverEnabled: true, notifyTelegram: false, hitTolerance: 0.2 },
    supply: { ...base },
    demand: { ...base },
    choch: { ...base },
    bos: { ...base },
    fib: { ...base },
  };
}
function fromServerSettings(row) {
  const s = defaultSettings();
  const dist = num(row?.warning_distance) ?? 2;
  for (const id of ['supply','demand','choch','bos','fib']) s[id].warningDistance = dist;
  s._meta.serverEnabled = row?.enabled !== false;
  s._meta.notifyTelegram = row?.notify_telegram === true;
  s._meta.hitTolerance = num(row?.hit_tolerance) ?? 0.2;
  s.supply.warning = row?.supply_warning === true; s.supply.hit = row?.supply_hit === true;
  s.demand.warning = row?.demand_warning === true; s.demand.hit = row?.demand_hit === true;
  s.choch.warning = row?.choch_warning === true; s.choch.hit = row?.choch_hit === true; s.choch.close = row?.choch_close === true;
  s.bos.warning = row?.bos_warning === true; s.bos.hit = row?.bos_hit === true; s.bos.close = row?.bos_close === true;
  s.fib.warning = row?.fib_warning === true; s.fib.hit = row?.fib_hit === true;
  return s;
}
function toServerSettings(s) {
  const dist = num(s?.supply?.warningDistance ?? s?.demand?.warningDistance ?? s?.choch?.warningDistance ?? s?.bos?.warningDistance ?? s?.fib?.warningDistance) ?? 2;
  return {
    enabled: s?._meta?.serverEnabled !== false,
    warning_distance: dist,
    hit_tolerance: num(s?._meta?.hitTolerance) ?? 0.2,
    supply_warning: Boolean(s?.supply?.warning),
    supply_hit: Boolean(s?.supply?.hit),
    demand_warning: Boolean(s?.demand?.warning),
    demand_hit: Boolean(s?.demand?.hit),
    choch_warning: Boolean(s?.choch?.warning),
    choch_hit: Boolean(s?.choch?.hit),
    choch_close: Boolean(s?.choch?.close),
    bos_warning: Boolean(s?.bos?.warning),
    bos_hit: Boolean(s?.bos?.hit),
    bos_close: Boolean(s?.bos?.close),
    fib_warning: Boolean(s?.fib?.warning),
    fib_hit: Boolean(s?.fib?.hit),
    notify_telegram: Boolean(s?._meta?.notifyTelegram),
  };
}
function closeAlarmsEnabled() {
  return Boolean(state.settings?.choch?.close || state.settings?.bos?.close);
}
const SCHEDULE_EVERY_MINUTES = 5;
const SCHEDULE_OFFSET_MINUTE = 3;
function nextAlignedRefreshTime(from = new Date()) {
  const candidate = new Date(from.getTime() + 1000);
  candidate.setMilliseconds(0);
  if (candidate.getSeconds() > 0) {
    candidate.setMinutes(candidate.getMinutes() + 1);
    candidate.setSeconds(0);
  }
  while (candidate.getMinutes() % SCHEDULE_EVERY_MINUTES !== SCHEDULE_OFFSET_MINUTE) {
    candidate.setMinutes(candidate.getMinutes() + 1);
  }
  return candidate;
}
function nextAlignedRefreshMs() {
  const next = nextAlignedRefreshTime();
  state.nextRefreshAt = next.toISOString();
  return Math.max(1000, next.getTime() - Date.now());
}
function nextRefreshLabel() {
  if (!state.nextRefreshAt) return 'calculating…';
  const d = new Date(state.nextRefreshAt);
  if (!Number.isFinite(d.getTime())) return 'calculating…';
  return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
state.settings = defaultSettings();

function updateClock() {
  const el = document.getElementById('clock');
  if (!el) return;
  el.textContent = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', weekday: 'short', day: '2-digit', month: 'short',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZoneName: 'short',
  }).format(new Date());
}
updateClock(); setInterval(updateClock, 1000);

function headers() {
  const h = {};
  if (state.pin) h['x-alarm-pin'] = state.pin;
  return h;
}
async function api(path, options = {}) {
  const res = await fetch(`/.netlify/functions/${path}`, {
    cache: 'no-store',
    headers: { ...headers(), ...(options.headers || {}) },
    method: options.method || 'GET',
    body: options.body,
  });
  const text = await res.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = text; } }
  if (!res.ok) {
    const err = new Error(data?.message || data?.error || `${path} failed ${res.status}`);
    err.data = data;
    throw err;
  }
  return data;
}
async function getFeed() {
  const qs = new URLSearchParams();
  if (closeAlarmsEnabled()) qs.set('m5', '1');
  return api(`alarm-feed${qs.toString() ? '?' + qs.toString() : ''}`);
}
async function getSettings() { return api('alarm-settings'); }
async function saveSettings() {
  const data = await api('alarm-settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings: toServerSettings(state.settings) }),
  });
  state.settings = fromServerSettings(data.settings);
}
async function getEvents() { return api('alarm-events'); }
async function runServerNow() { return api('alarm-run-once'); }
async function postEventAction(action, id) {
  return api('alarm-events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, id }),
  });
}

function unlockAudio() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!state.audioCtx) state.audioCtx = new Ctx();
    if (state.audioCtx.state === 'suspended') state.audioCtx.resume();
    state.soundArmed = true;
    if (soundBtn) soundBtn.textContent = 'Sound armed';
    if (soundBtn) soundBtn.className = 'btn secondary';
  } catch {}
}
document.addEventListener('click', unlockAudio, { passive: true });
if (soundBtn) soundBtn.addEventListener('click', () => { unlockAudio(); render(); });

function beep(severity = 'warning') {
  try {
    unlockAudio();
    const ctx = state.audioCtx;
    if (!ctx || ctx.state === 'suspended') return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = severity === 'trigger' ? 'square' : 'sine';
    osc.frequency.value = severity === 'trigger' ? 980 : 620;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(severity === 'trigger' ? 0.23 : 0.13, ctx.currentTime + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.32);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 0.36);
  } catch {}
}
function startAlarmSound() {
  if (!state.soundArmed || state.ringTimer) return;
  const severity = state.activeEvents.some(e => !e.acknowledged && e.severity === 'trigger') ? 'trigger' : 'warning';
  beep(severity);
  state.ringTimer = setInterval(() => {
    if (!state.activeEvents.some(e => !e.acknowledged)) { stopAlarmSound(); return; }
    const next = state.activeEvents.some(e => !e.acknowledged && e.severity === 'trigger') ? 'trigger' : 'warning';
    beep(next);
  }, severity === 'trigger' ? 650 : 1100);
}
function stopAlarmSound() { if (state.ringTimer) clearInterval(state.ringTimer); state.ringTimer = null; }

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.activeEvents.some(e => !e.acknowledged)) startAlarmSound();
});

function livePrice() { return num(state.data?.price?.live); }
function closedM5() { return num(state.data?.price?.closed_m5?.close); }
function levelText(level) {
  if (!level) return '—';
  if (level.kind === 'level') return money(level.level);
  return `${money(level.low)} – ${money(level.high)}`;
}
function distanceToZone(price, z) {
  if (!Number.isFinite(price) || !z) return null;
  const low = Math.min(num(z.low), num(z.high));
  const high = Math.max(num(z.low), num(z.high));
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  if (price < low) return { distance: low - price, inside: false, relation: 'below zone' };
  if (price > high) return { distance: price - high, inside: false, relation: 'above zone' };
  return { distance: 0, inside: true, relation: 'inside zone' };
}
function levelDistance(price, l) {
  if (!Number.isFinite(price) || !Number.isFinite(num(l?.level))) return null;
  return Math.abs(price - Number(l.level));
}
function levelHit(price, l) {
  const d = levelDistance(price, l);
  if (!Number.isFinite(d)) return false;
  return d <= Number(state.settings?._meta?.hitTolerance || 0.2);
}

function definitions() {
  const levels = state.data?.levels || {};
  return {
    supply: { id:'supply', title:'Supply Alarm', icon:'🔴', tone:'sell', payload: levels.supply },
    demand: { id:'demand', title:'Demand Alarm', icon:'🟢', tone:'buy', payload: levels.demand },
    choch: { id:'choch', title:'CHOCH Alarm', icon:'🟡', tone:'warn', payload: levels.choch },
    bos: { id:'bos', title:'BOS Alarm', icon:'⚡', tone:'neutral', payload: levels.bos },
    fib: { id:'fib', title:'Fib Alarm', icon:'📐', tone:'fib', payload: levels.fib },
  };
}
function syncServerEvents(rows) {
  state.activeEvents = (rows || [])
    .filter(e => e.status === 'active')
    .map(e => ({
      id: e.id,
      signature: e.event_key,
      severity: e.severity,
      title: e.title,
      message: e.message,
      time: e.first_seen_at || e.created_at,
      acknowledged: Boolean(e.acknowledged),
      notified_at: e.notified_at,
      notify_error: e.notify_error,
    }));
  if (state.activeEvents.some(e => !e.acknowledged)) startAlarmSound();
  else stopAlarmSound();
}
async function acknowledge(id) {
  try {
    if (id) await postEventAction('ack', id);
    else await postEventAction('ack_all');
    const events = await getEvents();
    state.runtime = events.runtime || state.runtime;
    syncServerEvents(events.events || []);
  } catch (err) {
    setError(err.message || 'Could not acknowledge alarm.');
  }
  render();
}
async function resetFired() {
  try {
    await postEventAction('clear_all');
    const events = await getEvents();
    state.runtime = events.runtime || state.runtime;
    syncServerEvents(events.events || []);
  } catch (err) { setError(err.message || 'Could not clear alarms.'); }
  render();
}
async function allOff() {
  state.settings = defaultSettings();
  state.settings._meta.serverEnabled = true;
  try {
    await saveSettings();
    await resetFired();
  } catch (err) { setError(err.message || 'Could not save all-off settings.'); render(); }
}

function scheduleNextRefresh() {
  if (state.nextRefreshTimer) clearTimeout(state.nextRefreshTimer);
  state.nextRefreshTimer = setTimeout(refresh, nextAlignedRefreshMs());
}

async function refresh() {
  setError('');
  try {
    const [settingsRes, feedRes, eventsRes] = await Promise.all([getSettings(), getFeed(), getEvents()]);
    state.settings = fromServerSettings(settingsRes.settings);
    state.data = feedRes;
    state.runtime = eventsRes.runtime || null;
    syncServerEvents(eventsRes.events || []);
    state.lastLoad = new Date().toISOString();
    scheduleNextRefresh();
    render();
  } catch (e) {
    if (e.data?.need_pin) renderPin(e.message);
    else {
      setError(e.message || 'Alarm feed failed.');
      if (!state.data) app.innerHTML = `<section class="card"><h2>Not connected</h2><p>Check Netlify variables and run the Supabase SQL file for V1.4 server-side mode.</p></section>`;
      scheduleNextRefresh();
    }
  }
}

function status(def) {
  const price = livePrice();
  const p = def.payload;
  if (!p) return { text:'NO LEVEL', tone:'muted', relation:'Waiting for scanner', distance:'—' };
  if (!Number.isFinite(price)) return { text:'NO PRICE', tone:'muted', relation:'Waiting for Twelve Data', distance:'—' };
  if (p.kind === 'zone') {
    const d = distanceToZone(price, p);
    return { text: d?.inside ? 'INSIDE' : 'WATCHING', tone: d?.inside ? 'warn' : 'muted', relation: d?.relation || '—', distance: d?.inside ? '$0.00' : money(d?.distance) };
  }
  const hit = levelHit(price, p);
  return { text: hit ? 'HIT' : 'WATCHING', tone: hit ? 'warn' : 'muted', relation: p.side === 'below' ? 'watched below' : 'watched above', distance: money(levelDistance(price, p)) };
}
function checked(v) { return v ? 'checked' : ''; }
function alarmCard(def) {
  const settings = state.settings[def.id] || {};
  const st = status(def);
  const payload = def.payload;
  const close = (def.id === 'bos' || def.id === 'choch')
    ? `<label><input type="checkbox" data-id="${def.id}" data-field="close" ${checked(settings.close)} /> <span>Server alarm: M5 close beyond</span></label>`
    : '';
  const detail = payload?.kind === 'zone'
    ? `<div class="miniGrid"><span>Low</span><b>${money(payload.low)}</b><span>High</span><b>${money(payload.high)}</b></div>`
    : payload?.kind === 'level'
      ? `<div class="miniGrid"><span>Watched side</span><b>${payload.side === 'below' ? 'Below' : 'Above'}</b><span>M5 close</span><b>${money(closedM5())}</b></div>`
      : `<p class="muted">No scanner level available yet.</p>`;

  return `<section class="card alarmCard ${def.tone}">
    <div class="alarmHead"><div><span>${def.icon}</span><h2>${def.title}</h2></div><b class="status ${st.tone}">${st.text}</b></div>
    <div class="level">${levelText(payload)}</div>
    <p class="muted">${esc(payload?.source || 'Waiting for Smart Money Machine')} · ${esc(st.relation)} · Distance ${esc(st.distance)}</p>
    ${detail}
    <div class="controls">
      <label><input type="checkbox" data-id="${def.id}" data-field="warning" ${checked(settings.warning)} /> <span>Server warning before it reaches</span></label>
      <label><input type="checkbox" data-id="${def.id}" data-field="hit" ${checked(settings.hit)} /> <span>${payload?.kind === 'level' ? 'Server alarm when price reaches' : 'Server alarm when price enters'}</span></label>
      ${close}
      <label class="distance"><span>Warning distance</span><select data-id="${def.id}" data-field="warningDistance">
        ${[1,2,3,5,10].map(v => `<option value="${v}" ${Number(settings.warningDistance) === v ? 'selected' : ''}>$${v}</option>`).join('')}
      </select></label>
    </div>
  </section>`;
}

function banner() {
  const active = state.activeEvents.filter(e => !e.acknowledged);
  if (!active.length) {
    return `<section class="card quiet"><div><h2>Server alarm board quiet</h2><p>Netlify checks continue on the server even when this laptop is closed. The page is only the dashboard/sound panel.</p></div></section>`;
  }
  return `<section class="card triggered ${active.some(e => e.severity === 'trigger') ? 'hard' : 'soft'}">
    <div class="triggerHead"><div><span>${active.some(e => e.severity === 'trigger') ? '🚨' : '⚠️'}</span><h2>${active.length === 1 ? esc(active[0].title) : `${active.length} active server alarms`}</h2></div><button class="btn primary" id="ackAll" type="button">Acknowledge all</button></div>
    <div class="triggerList">${active.map(e => `<article><b>${esc(e.title)}</b><p>${esc(e.message)}</p><small>${dt(e.time)}${e.notified_at ? ' · Telegram sent' : ''}${e.notify_error ? ' · Telegram error: ' + esc(e.notify_error) : ''}</small><button class="mini" data-ack-id="${esc(e.id)}" type="button">Acknowledge</button></article>`).join('')}</div>
    ${state.soundArmed ? '' : '<p class="muted">Press Arm sound once so this browser is allowed to ring while open. Server/Telegram still works without the browser.</p>'}
  </section>`;
}

function renderPin(message) {
  app.innerHTML = `<section class="card pinCard"><h2>Private Alarm PIN</h2><p class="muted">${esc(message || 'Enter the PIN you set in Netlify as ALARM_PIN.')}</p><div class="pinRow"><input id="pinInput" type="password" placeholder="Enter PIN" autocomplete="current-password" /><button id="pinSave" class="btn primary" type="button">Unlock</button></div><p class="muted small">Leave ALARM_PIN empty in Netlify if you do not want this PIN screen.</p></section>`;
  const input = document.getElementById('pinInput');
  const save = document.getElementById('pinSave');
  save.addEventListener('click', () => { state.pin = input.value.trim(); localStorage.setItem('xau_alarm_pin', state.pin); refresh(); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') save.click(); });
  input.focus();
}

function render() {
  if (!state.data) return;
  const d = state.data;
  const defs = definitions();
  const bias = d.scanner?.bias || '—';
  const conf = num(d.scanner?.confidence);
  const rt = state.runtime || {};
  app.innerHTML = `
    ${banner()}
    <section class="heroGrid">
      <div class="card metric"><span>Live XAUUSD</span><h3>${money(livePrice())}</h3><p>Twelve Data · feed ${ago(d.fetched_at)} · runner price ${money(rt.last_price)}</p></div>
      <div class="card metric"><span>Scanner Bias</span><h3>${esc(String(bias).toUpperCase())}</h3><p>${esc(d.scanner?.structure_read || 'Smart Money Machine')}</p></div>
      <div class="card metric"><span>Confidence</span><h3>${Number.isFinite(conf) ? Math.round(conf) + '/100' : '—'}</h3><p>Read only. No trade ideas created here.</p></div>
      <div class="card metric"><span>Server Runner</span><h3>${rt.last_error ? 'ERROR' : 'ON'}</h3><p>Last run ${ago(rt.last_run_at)}${rt.last_error ? ' · ' + esc(rt.last_error) : ''}</p></div>
    </section>

    <section class="card ruleCard"><div><h2>Server-side alarm controls</h2><p>The checked alarms are saved in Supabase. Netlify runs the alarm checker at :03, :08, :13, :18, :23, :28, :33, :38, :43, :48, :53 and :58 even when your laptop is closed.</p><p class="smallLine">Next dashboard refresh: <strong>${nextRefreshLabel()}</strong> · Scanner latest scan ${dt(d.scanner?.created_at)}</p><div class="serverToggles"><label><input type="checkbox" data-meta="serverEnabled" ${checked(state.settings?._meta?.serverEnabled)} /> Server runner ON</label><label><input type="checkbox" data-meta="notifyTelegram" ${checked(state.settings?._meta?.notifyTelegram)} /> Telegram notifications</label></div></div><div class="actions"><button id="runServerNow" class="mini" type="button">Run server check now</button><button id="refreshNow" class="mini" type="button">Refresh dashboard</button><button id="resetFired" class="mini" type="button">Clear active alarms</button><button id="allOff" class="mini" type="button">All alarms off</button></div></section>

    <section class="alarmGrid">${Object.values(defs).map(alarmCard).join('')}</section>

    <footer class="footer">Separate private project · SERVER SIDE MODE · Netlify scheduled runner at M5 +3 · Events stored in Supabase · Optional Telegram via TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID · Dashboard refreshed ${ago(state.lastLoad)}</footer>
  `;
  bindControls();
}

function bindControls() {
  const ackAll = document.getElementById('ackAll');
  if (ackAll) ackAll.addEventListener('click', () => acknowledge());
  document.querySelectorAll('[data-ack-id]').forEach(btn => btn.addEventListener('click', () => acknowledge(btn.getAttribute('data-ack-id'))));
  const refreshNow = document.getElementById('refreshNow');
  if (refreshNow) refreshNow.addEventListener('click', () => { if (state.nextRefreshTimer) clearTimeout(state.nextRefreshTimer); refresh(); });
  const runNow = document.getElementById('runServerNow');
  if (runNow) runNow.addEventListener('click', async () => {
    setError('');
    try { await runServerNow(); await refresh(); }
    catch (err) { setError(err.message || 'Server check failed.'); }
  });
  const resetBtn = document.getElementById('resetFired');
  if (resetBtn) resetBtn.addEventListener('click', resetFired);
  const allOffBtn = document.getElementById('allOff');
  if (allOffBtn) allOffBtn.addEventListener('click', allOff);
  document.querySelectorAll('[data-meta]').forEach(input => {
    input.addEventListener('change', async () => {
      unlockAudio();
      const field = input.getAttribute('data-meta');
      if (!state.settings._meta) state.settings._meta = {};
      state.settings._meta[field] = input.type === 'checkbox' ? input.checked : input.value;
      try {
        await saveSettings();
        await refresh();
      } catch (err) {
        setError(err.message || 'Could not save server setting.');
        render();
      }
    });
  });
  
  document.querySelectorAll('[data-id][data-field]').forEach(input => {
    input.addEventListener('change', async () => {
      unlockAudio();
      const id = input.getAttribute('data-id');
      const field = input.getAttribute('data-field');
      if (!state.settings[id]) state.settings[id] = {};
      const value = input.type === 'checkbox' ? input.checked : Number(input.value);
      if (field === 'warningDistance') {
        for (const k of ['supply','demand','choch','bos','fib']) state.settings[k].warningDistance = value;
      } else {
        state.settings[id][field] = value;
      }
      try {
        await saveSettings();
        await refresh();
      } catch (err) {
        setError(err.message || 'Could not save server alarm setting.');
        render();
      }
    });
  });
}

refresh();
