function json(statusCode, body, headers = {}) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...headers,
    },
    body: JSON.stringify(body),
  };
}

const CACHE = globalThis.__XAU_PRICE_ALARM_CACHE__ || (globalThis.__XAU_PRICE_ALARM_CACHE__ = {});

async function cached(key, ttlMs, loader) {
  const now = Date.now();
  const hit = CACHE[key];
  if (hit && hit.expiresAt > now) return hit.value;
  const value = await loader();
  CACHE[key] = { value, expiresAt: now + ttlMs, savedAt: new Date(now).toISOString() };
  return value;
}

function env() {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  const twelveKey = process.env.TWELVE_DATA_API_KEY || process.env.TWELVE_DATA_KEY || process.env.VITE_TWELVE_DATA_API_KEY;
  if (!supabaseUrl) throw new Error('Missing SUPABASE_URL');
  if (!serviceKey) throw new Error('Missing SUPABASE_SERVICE_ROLE_KEY');
  if (!twelveKey) throw new Error('Missing TWELVE_DATA_API_KEY / TWELVE_DATA_KEY');
  return {
    supabaseUrl: supabaseUrl.replace(/\/$/, ''),
    serviceKey,
    twelveKey,
    symbol: process.env.XAU_SYMBOL || 'XAU/USD',
    alarmPin: String(process.env.ALARM_PIN || '').trim(),
    telegramBotToken: String(process.env.TELEGRAM_BOT_TOKEN || '').trim(),
    telegramChatId: String(process.env.TELEGRAM_CHAT_ID || '').trim(),
  };
}

function checkPin(event, alarmPin) {
  if (!alarmPin) return true;
  const supplied = String(event.headers?.['x-alarm-pin'] || event.headers?.['X-Alarm-Pin'] || '').trim();
  return supplied === alarmPin;
}

function requirePin(event) {
  const { alarmPin } = env();
  if (!checkPin(event, alarmPin)) {
    return json(401, { ok: false, need_pin: true, message: 'Private alarm PIN required.' });
  }
  return null;
}

async function supabaseRequest(path, options = {}) {
  const { supabaseUrl, serviceKey } = env();
  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  const res = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  if (!res.ok) {
    const msg = data?.message || data?.error_description || data?.error || text || `Supabase error ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

function n(value) {
  const x = Number(value);
  return Number.isFinite(x) ? x : null;
}

function roundKey(value) {
  const x = n(value);
  return Number.isFinite(x) ? x.toFixed(2) : 'na';
}

function parseMaybeJson(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  if (typeof value !== 'string') return null;
  try { return JSON.parse(value); } catch { return null; }
}

function parseCandleTime(value) {
  if (!value) return null;
  const text = String(value);
  const iso = text.includes('T') ? text : `${text.replace(' ', 'T')}Z`;
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d : null;
}

function withCloseMeta(row, intervalMinutes) {
  const opened = parseCandleTime(row.datetime);
  const closed = opened ? new Date(opened.getTime() + intervalMinutes * 60_000) : null;
  return {
    datetime: row.datetime,
    candle_open_time: opened ? opened.toISOString() : null,
    candle_close_time: closed ? closed.toISOString() : null,
    open: n(row.open),
    high: n(row.high),
    low: n(row.low),
    close: n(row.close),
  };
}

async function twelveJson(path, params) {
  const { twelveKey } = env();
  const url = new URL(`https://api.twelvedata.com/${path}`);
  for (const [key, value] of Object.entries({ ...params, apikey: twelveKey })) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  const res = await fetch(url.toString(), { headers: { Accept: 'application/json' } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.status === 'error' || data.code) {
    throw new Error(data.message || data.status || `Twelve Data error for ${path}`);
  }
  return data;
}

async function fetchLivePrice() {
  const { symbol } = env();
  try {
    const data = await twelveJson('price', { symbol });
    const price = n(data.price);
    if (Number.isFinite(price)) {
      return {
        datetime: new Date().toISOString(),
        candle_open_time: null,
        candle_close_time: null,
        open: null,
        high: null,
        low: null,
        close: price,
        method: 'price',
      };
    }
  } catch (err) {
    // Fallback below.
  }

  const data = await twelveJson('time_series', {
    symbol,
    interval: '1min',
    outputsize: 1,
    format: 'JSON',
  });
  if (!Array.isArray(data.values) || !data.values.length) {
    throw new Error(`No Twelve Data live price returned for ${symbol}`);
  }
  const candle = withCloseMeta(data.values[0], 1);
  candle.method = 'time_series_1min_fallback';
  return candle;
}

async function fetchCandles(interval, outputsize, intervalMinutes) {
  const { symbol } = env();
  const data = await twelveJson('time_series', {
    symbol,
    interval,
    outputsize,
    format: 'JSON',
  });
  if (!Array.isArray(data.values)) {
    throw new Error(`No Twelve Data candles returned for ${symbol} ${interval}`);
  }
  return data.values
    .map(v => withCloseMeta(v, intervalMinutes))
    .filter(c => [c.open, c.high, c.low, c.close].every(Number.isFinite));
}

function latestClosedCandle(rows) {
  const now = Date.now();
  for (const row of rows) {
    const t = row.candle_close_time ? Date.parse(row.candle_close_time) : NaN;
    if (Number.isFinite(t) && t <= now - 5_000) return row;
  }
  return rows[1] || rows[0] || null;
}

function normaliseZone(zone, source) {
  if (!zone) return null;
  const low = Math.min(n(zone.low), n(zone.high));
  const high = Math.max(n(zone.low), n(zone.high));
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  return {
    kind: 'zone',
    type: String(zone.type || '').toLowerCase(),
    low,
    high,
    score: n(zone.score),
    timeframe: zone.timeframe || null,
    status: zone.status || zone.lock_status || null,
    source,
  };
}

function isBroken(zone) {
  const text = `${zone?.status || ''} ${zone?.lock_status || ''}`.toLowerCase();
  return text.includes('broken') || text.includes('invalid');
}

function pickZone(type, zones, lockedZones, raw) {
  const wanted = String(type || '').toLowerCase();
  const locked = Array.isArray(lockedZones) ? [...lockedZones] : [];
  locked.sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')));

  const lockedTable = locked.find(z => String(z.type || '').toLowerCase() === wanted && !isBroken(z));
  const fromTable = normaliseZone(lockedTable, 'Locked Smart Money Machine zone');
  if (fromTable) return fromTable;

  const rawLocked = raw?.locked_trading_zones?.[wanted]
    || (Array.isArray(raw?.locked_trading_zones?.zones) ? raw.locked_trading_zones.zones.find(z => String(z.type || '').toLowerCase() === wanted && !isBroken(z)) : null);
  const fromRaw = normaliseZone(rawLocked, 'Locked scanner zone from latest scan');
  if (fromRaw) return fromRaw;

  const best = (Array.isArray(zones) ? zones : [])
    .filter(z => String(z.type || '').toLowerCase() === wanted)
    .filter(z => String(z.status || 'active').toLowerCase() === 'active')
    .sort((a, b) => Number(b.score || 0) - Number(a.score || 0))[0];
  return normaliseZone(best, 'Best active scanner zone');
}

function directionFromLabel(label, level, price) {
  const text = String(label || '').toLowerCase();
  if (text.includes('bull')) return 'above';
  if (text.includes('bear')) return 'below';
  if (Number.isFinite(level) && Number.isFinite(price)) return level >= price ? 'above' : 'below';
  return 'above';
}

function pickLevel(type, latest, raw, livePrice) {
  const m5 = raw?.m5_structure_info || {};
  if (type === 'bos') {
    const level = n(latest?.m5_bos_level ?? m5.bos_level);
    if (!Number.isFinite(level)) return null;
    return {
      kind: 'level',
      type: 'bos',
      level,
      side: directionFromLabel(m5.bos_label || m5.event || '', level, livePrice),
      label: m5.bos_label || 'M5 BOS',
      source: 'M5 BOS from Smart Money Machine',
    };
  }
  const level = n(latest?.m5_choch_level ?? m5.choch_level);
  if (!Number.isFinite(level)) return null;
  return {
    kind: 'level',
    type: 'choch',
    level,
    side: directionFromLabel(m5.choch_label || '', level, livePrice),
    label: m5.choch_label || 'M5 CHOCH',
    source: 'M5 CHOCH from Smart Money Machine',
  };
}

function pickFib(raw) {
  const read = raw?.fib_read?.reads?.M5;
  if (!read) return null;
  const nearest = read.nearest || null;
  if (nearest && nearest.low != null && nearest.high != null) {
    const low = Math.min(n(nearest.low), n(nearest.high));
    const high = Math.max(n(nearest.low), n(nearest.high));
    if (Number.isFinite(low) && Number.isFinite(high)) {
      return {
        kind: 'zone',
        type: 'fib',
        low,
        high,
        key: nearest.key || 'fib',
        label: nearest.label || read.hint || 'Active M5 Fib zone',
        expected_direction: nearest.expected_direction || read.expected_direction || null,
        source: 'Active M5 Fib zone from Smart Money Machine',
      };
    }
  }
  const levels = read.levels || {};
  const low = n(levels['65_low'] ?? levels['65']);
  const high = n(levels['618_high'] ?? levels['618']);
  if (Number.isFinite(low) && Number.isFinite(high)) {
    return {
      kind: 'zone',
      type: 'fib',
      low: Math.min(low, high),
      high: Math.max(low, high),
      key: '61-65',
      label: 'M5 61.8–65 Golden Zone',
      expected_direction: read.expected_direction || null,
      source: 'M5 Fib 61.8–65 from Smart Money Machine',
    };
  }
  return null;
}

async function fetchScannerBundle(livePrice) {
  const latestRows = await supabaseRequest('xau_smart_money_scans?select=*&order=created_at.desc&limit=1');
  const latest = Array.isArray(latestRows) ? latestRows[0] : null;
  const raw = parseMaybeJson(latest?.raw) || {};

  let zones = [];
  let lockedZones = [];
  if (latest?.id) {
    zones = await supabaseRequest(`xau_smart_money_zones?select=*&scan_id=eq.${encodeURIComponent(latest.id)}&order=type.asc,score.desc&limit=24`).catch(() => []);
    lockedZones = await supabaseRequest('xau_smart_money_trading_zones?select=*&order=type.asc,updated_at.desc,created_at.desc')
      .catch(() => supabaseRequest('xau_smart_money_trading_zones?select=*&order=type.asc').catch(() => []));
  }

  return {
    latest,
    raw,
    levels: {
      supply: pickZone('supply', zones, lockedZones, raw),
      demand: pickZone('demand', zones, lockedZones, raw),
      choch: pickLevel('choch', latest, raw, livePrice),
      bos: pickLevel('bos', latest, raw, livePrice),
      fib: pickFib(raw),
    },
  };
}

const DEFAULT_SETTINGS = {
  id: 1,
  enabled: true,
  warning_distance: 2,
  hit_tolerance: 0.2,
  supply_warning: false,
  supply_hit: false,
  demand_warning: false,
  demand_hit: false,
  choch_warning: false,
  choch_hit: false,
  choch_close: false,
  bos_warning: false,
  bos_hit: false,
  bos_close: false,
  fib_warning: false,
  fib_hit: false,
  notify_telegram: false,
};

function bool(v) { return v === true || v === 'true' || v === 1 || v === '1'; }

function normalizeSettings(row) {
  const src = row || {};
  return {
    ...DEFAULT_SETTINGS,
    ...src,
    id: 1,
    enabled: src.enabled === undefined ? DEFAULT_SETTINGS.enabled : bool(src.enabled),
    warning_distance: n(src.warning_distance) ?? DEFAULT_SETTINGS.warning_distance,
    hit_tolerance: n(src.hit_tolerance) ?? DEFAULT_SETTINGS.hit_tolerance,
    supply_warning: bool(src.supply_warning),
    supply_hit: bool(src.supply_hit),
    demand_warning: bool(src.demand_warning),
    demand_hit: bool(src.demand_hit),
    choch_warning: bool(src.choch_warning),
    choch_hit: bool(src.choch_hit),
    choch_close: bool(src.choch_close),
    bos_warning: bool(src.bos_warning),
    bos_hit: bool(src.bos_hit),
    bos_close: bool(src.bos_close),
    fib_warning: bool(src.fib_warning),
    fib_hit: bool(src.fib_hit),
    notify_telegram: bool(src.notify_telegram),
  };
}

async function getAlarmSettings() {
  const rows = await supabaseRequest('xau_price_alarm_settings?select=*&id=eq.1&limit=1').catch((err) => {
    if (String(err.message || '').includes('relation') || String(err.message || '').includes('does not exist')) {
      throw new Error('Missing Supabase alarm tables. Run supabase_alarm_machine_v1_4_server_side.sql first.');
    }
    throw err;
  });
  if (Array.isArray(rows) && rows[0]) return normalizeSettings(rows[0]);
  const created = await supabaseRequest('xau_price_alarm_settings?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: [{ ...DEFAULT_SETTINGS, updated_at: new Date().toISOString() }],
  });
  return normalizeSettings(Array.isArray(created) ? created[0] : created);
}

async function saveAlarmSettings(input) {
  const allowed = { ...DEFAULT_SETTINGS, ...(input || {}) };
  delete allowed.created_at;
  allowed.id = 1;
  allowed.updated_at = new Date().toISOString();
  const saved = await supabaseRequest('xau_price_alarm_settings?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: [normalizeSettings(allowed)],
  });
  return normalizeSettings(Array.isArray(saved) ? saved[0] : saved);
}

function money(v) {
  const x = n(v);
  return Number.isFinite(x) ? `$${x.toFixed(2)}` : '—';
}

function levelText(payload) {
  if (!payload) return '—';
  if (payload.kind === 'level') return money(payload.level);
  return `${money(payload.low)} – ${money(payload.high)}`;
}

function distanceToZone(price, z) {
  if (!Number.isFinite(price) || !z) return null;
  const low = Math.min(n(z.low), n(z.high));
  const high = Math.max(n(z.low), n(z.high));
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  if (price < low) return { distance: low - price, inside: false, relation: 'below zone' };
  if (price > high) return { distance: price - high, inside: false, relation: 'above zone' };
  return { distance: 0, inside: true, relation: 'inside zone' };
}

function levelDistance(price, l) {
  if (!Number.isFinite(price) || !Number.isFinite(n(l?.level))) return null;
  return Math.abs(price - Number(l.level));
}

function levelWarning(price, l, distance, tolerance) {
  const d = levelDistance(price, l);
  if (!Number.isFinite(d)) return false;
  return d > Number(tolerance || 0.2) && d <= Number(distance || 2);
}

function levelHit(price, l, tolerance) {
  const d = levelDistance(price, l);
  if (!Number.isFinite(d)) return false;
  return d <= Number(tolerance || 0.2);
}

function m5CloseBeyond(l, closedM5) {
  const close = n(closedM5?.close);
  const level = n(l?.level);
  if (!Number.isFinite(close) || !Number.isFinite(level)) return false;
  return l.side === 'below' ? close <= level : close >= level;
}

function eventKey(alarmType, eventType, payload) {
  if (!payload) return `${alarmType}:${eventType}:none`;
  const core = payload.kind === 'zone'
    ? `${roundKey(payload.low)}-${roundKey(payload.high)}`
    : `${roundKey(payload.level)}-${payload.side || ''}`;
  return `${alarmType}:${eventType}:${core}`;
}

function eventPayload(alarmType, eventType, severity, title, message, payload, price, scanner, closedM5) {
  return {
    event_key: eventKey(alarmType, eventType, payload),
    source: 'server_runner',
    alarm_type: alarmType,
    event_type: eventType,
    severity,
    title,
    message,
    level_low: payload?.kind === 'zone' ? n(payload.low) : null,
    level_high: payload?.kind === 'zone' ? n(payload.high) : null,
    level_value: payload?.kind === 'level' ? n(payload.level) : null,
    live_price: n(price),
    scanner_scan_id: scanner?.id || null,
    scanner_created_at: scanner?.created_at || null,
    payload: { watched: payload, scanner, closed_m5: closedM5 || null },
    status: 'active',
    acknowledged: false,
    first_seen_at: new Date().toISOString(),
    last_seen_at: new Date().toISOString(),
  };
}

function buildDefinitions(levels) {
  return {
    supply: { id:'supply', title:'WARNING — Price approaching Supply', hitTitle:'ALARM — Price entered Supply', payload: levels.supply },
    demand: { id:'demand', title:'WARNING — Price approaching Demand', hitTitle:'ALARM — Price entered Demand', payload: levels.demand },
    choch: { id:'choch', title:'WARNING — Price approaching CHOCH', hitTitle:'ALARM — Price reached CHOCH', closeTitle:'ALARM — M5 closed beyond CHOCH', payload: levels.choch },
    bos: { id:'bos', title:'WARNING — Price approaching BOS', hitTitle:'ALARM — Price reached BOS', closeTitle:'ALARM — M5 closed beyond BOS', payload: levels.bos },
    fib: { id:'fib', title:'WARNING — Price approaching Fib Zone', hitTitle:'ALARM — Price entered Fib Zone', payload: levels.fib },
  };
}

function evaluateAlarms(settings, bundle, price, closedM5) {
  const active = [];
  if (!settings.enabled || !Number.isFinite(price)) return active;
  const scanner = {
    id: bundle.latest?.id || null,
    created_at: bundle.latest?.created_at || null,
    bias: bundle.latest?.mtf_bias || bundle.latest?.market_state || bundle.raw?.fib_read?.bias || null,
    confidence: n(bundle.latest?.institutional_confidence ?? bundle.latest?.confidence),
  };
  for (const def of Object.values(buildDefinitions(bundle.levels || {}))) {
    const payload = def.payload;
    if (!payload) continue;
    const dist = Number(settings.warning_distance || 2);
    const tol = Number(settings.hit_tolerance || 0.2);

    if (payload.kind === 'zone') {
      const z = distanceToZone(price, payload);
      if (!z) continue;
      if (settings[`${def.id}_warning`] && !z.inside && z.distance <= dist) {
        active.push(eventPayload(def.id, 'warning', 'warning', def.title, `${levelText(payload)} · live ${money(price)} · ${money(z.distance)} away`, payload, price, scanner, closedM5));
      }
      if (settings[`${def.id}_hit`] && z.inside) {
        active.push(eventPayload(def.id, 'hit', 'trigger', def.hitTitle, `${levelText(payload)} · live ${money(price)}`, payload, price, scanner, closedM5));
      }
    }

    if (payload.kind === 'level') {
      if (settings[`${def.id}_warning`] && levelWarning(price, payload, dist, tol)) {
        active.push(eventPayload(def.id, 'warning', 'warning', def.title, `${levelText(payload)} · live ${money(price)} · ${money(levelDistance(price, payload))} away`, payload, price, scanner, closedM5));
      }
      if (settings[`${def.id}_hit`] && levelHit(price, payload, tol)) {
        active.push(eventPayload(def.id, 'hit', 'trigger', def.hitTitle, `${levelText(payload)} · live ${money(price)}`, payload, price, scanner, closedM5));
      }
      if ((def.id === 'bos' || def.id === 'choch') && settings[`${def.id}_close`] && m5CloseBeyond(payload, closedM5)) {
        active.push(eventPayload(def.id, 'm5close', 'trigger', def.closeTitle, `${levelText(payload)} · closed M5 ${money(closedM5?.close)}`, payload, price, scanner, closedM5));
      }
    }
  }
  return active;
}

async function sendTelegram(event) {
  const { telegramBotToken, telegramChatId, symbol } = env();
  if (!telegramBotToken || !telegramChatId) return { sent: false, reason: 'telegram_not_configured' };
  const text = [
    `🚨 ${event.title}`,
    `${symbol}`,
    event.message,
    `Time: ${new Date().toLocaleString('en-GB', { timeZone: 'Europe/London' })} UK`,
  ].join('\n');
  const url = `https://api.telegram.org/bot${telegramBotToken}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: telegramChatId, text, disable_web_page_preview: true }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.description || `Telegram error ${res.status}`);
  }
  return { sent: true };
}

async function updateRuntime(input) {
  const row = { id: 1, updated_at: new Date().toISOString(), ...input };
  await supabaseRequest('xau_price_alarm_runtime?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: [row],
  }).catch(() => null);
}

async function getRuntime() {
  const rows = await supabaseRequest('xau_price_alarm_runtime?select=*&id=eq.1&limit=1').catch(() => []);
  return Array.isArray(rows) ? rows[0] || null : null;
}

async function getActiveEvents(limit = 50) {
  const rows = await supabaseRequest(`xau_price_alarm_events?select=*&status=eq.active&order=first_seen_at.desc&limit=${Number(limit) || 50}`).catch(() => []);
  return Array.isArray(rows) ? rows : [];
}

async function insertEvent(event) {
  const rows = await supabaseRequest('xau_price_alarm_events', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: [event],
  });
  return Array.isArray(rows) ? rows[0] : rows;
}

async function patchEventById(id, patch) {
  return supabaseRequest(`xau_price_alarm_events?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: { ...patch, updated_at: new Date().toISOString() },
  });
}

async function patchEvents(filter, patch) {
  return supabaseRequest(`xau_price_alarm_events?${filter}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: { ...patch, updated_at: new Date().toISOString() },
  });
}

async function runServerAlarmCheck({ manual = false } = {}) {
  const settings = await getAlarmSettings();
  const wantM5Close = Boolean(settings.choch_close || settings.bos_close);
  const latestPrice = await fetchLivePrice();
  const price = n(latestPrice?.close);
  const scannerBundle = await fetchScannerBundle(price);
  let closedM5 = null;
  if (wantM5Close) {
    const candles = await fetchCandles('5min', 10, 5);
    closedM5 = latestClosedCandle(candles);
  }

  const found = evaluateAlarms(settings, scannerBundle, price, closedM5);
  const foundKeys = new Set(found.map(e => e.event_key));
  const existingActive = await getActiveEvents(100);
  const existingByKey = new Map(existingActive.map(e => [e.event_key, e]));
  const created = [];
  const touched = [];
  const cleared = [];

  for (const event of found) {
    const existing = existingByKey.get(event.event_key);
    if (existing) {
      await patchEventById(existing.id, {
        last_seen_at: new Date().toISOString(),
        live_price: event.live_price,
        scanner_scan_id: event.scanner_scan_id,
        scanner_created_at: event.scanner_created_at,
        payload: event.payload,
      });
      touched.push(existing.event_key);
      if (settings.notify_telegram && !existing.notified_at && !existing.acknowledged) {
        try {
          const tg = await sendTelegram(event);
          if (tg.sent) await patchEventById(existing.id, { notified_at: new Date().toISOString(), notify_error: null });
          else await patchEventById(existing.id, { notify_error: tg.reason || 'Telegram not configured' });
        } catch (err) {
          await patchEventById(existing.id, { notify_error: err.message || 'Telegram failed' }).catch(() => null);
        }
      }
    } else {
      const inserted = await insertEvent(event);
      created.push(inserted);
      if (settings.notify_telegram) {
        try {
          const tg = await sendTelegram(event);
          if (tg.sent) {
            const sentAt = new Date().toISOString();
            await patchEventById(inserted.id, { notified_at: sentAt, notify_error: null });
            inserted.notified_at = sentAt;
          } else {
            await patchEventById(inserted.id, { notify_error: tg.reason || 'Telegram not configured' });
            inserted.notify_error = tg.reason || 'Telegram not configured';
          }
        } catch (err) {
          await patchEventById(inserted.id, { notify_error: err.message || 'Telegram failed' }).catch(() => null);
          inserted.notify_error = err.message || 'Telegram failed';
        }
      }
    }
  }

  for (const row of existingActive) {
    if (!foundKeys.has(row.event_key)) {
      await patchEventById(row.id, {
        status: 'cleared',
        cleared_at: new Date().toISOString(),
      });
      cleared.push(row.event_key);
    }
  }

  const runtime = {
    last_run_at: new Date().toISOString(),
    last_ok_at: new Date().toISOString(),
    last_error: null,
    last_error_at: null,
    last_price: price,
    scanner_scan_id: scannerBundle.latest?.id || null,
    raw: {
      manual,
      settings_enabled: settings.enabled,
      active_found: found.length,
      created: created.length,
      touched: touched.length,
      cleared: cleared.length,
      scanner_created_at: scannerBundle.latest?.created_at || null,
      m5_close_requested: wantM5Close,
      price_method: latestPrice?.method || null,
    },
  };
  await updateRuntime(runtime);

  return {
    ok: true,
    mode: manual ? 'manual_server_run' : 'scheduled_server_run',
    settings,
    price,
    scanner: {
      id: scannerBundle.latest?.id || null,
      created_at: scannerBundle.latest?.created_at || null,
      bias: scannerBundle.latest?.mtf_bias || scannerBundle.latest?.market_state || scannerBundle.raw?.fib_read?.bias || null,
      confidence: n(scannerBundle.latest?.institutional_confidence ?? scannerBundle.latest?.confidence),
    },
    created,
    touched,
    cleared,
    active_found: found,
    runtime,
  };
}

module.exports = {
  json,
  cached,
  env,
  checkPin,
  requirePin,
  supabaseRequest,
  n,
  parseMaybeJson,
  fetchLivePrice,
  fetchCandles,
  latestClosedCandle,
  fetchScannerBundle,
  getAlarmSettings,
  saveAlarmSettings,
  getRuntime,
  getActiveEvents,
  patchEventById,
  patchEvents,
  runServerAlarmCheck,
};
