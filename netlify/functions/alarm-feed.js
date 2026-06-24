const {
  json,
  cached,
  env,
  checkPin,
  n,
  fetchLivePrice,
  fetchCandles,
  latestClosedCandle,
  fetchScannerBundle,
  getAlarmSettings,
  getRuntime,
  getActiveEvents,
} = require('./_alarm-core');

exports.handler = async function(event) {
  try {
    const { alarmPin, symbol } = env();
    if (!checkPin(event, alarmPin)) {
      return json(401, { ok: false, need_pin: true, message: 'Private alarm PIN required.' });
    }

    const settings = await getAlarmSettings();
    const wantM5Close = String(event.queryStringParameters?.m5 || '').trim() === '1'
      || Boolean(settings.choch_close || settings.bos_close);

    // Dashboard feed only. The true alarm engine is alarm-runner.js on Netlify schedule.
    const latestPrice = await cached('live-price', 55_000, fetchLivePrice);
    const livePrice = n(latestPrice?.close);
    const scannerBundle = await cached('scanner-bundle-m5', 270_000, () => fetchScannerBundle(livePrice));
    const latest = scannerBundle.latest;
    const raw = scannerBundle.raw || {};

    let m5Rows = [];
    let closedM5 = null;
    if (wantM5Close) {
      m5Rows = await cached('m5-candles', 270_000, () => fetchCandles('5min', 10, 5));
      closedM5 = latestClosedCandle(m5Rows);
    }

    const [runtime, activeEvents] = await Promise.all([getRuntime(), getActiveEvents(20)]);

    return json(200, {
      ok: true,
      fetched_at: new Date().toISOString(),
      symbol,
      server_side: {
        enabled: true,
        runner: 'alarm-runner',
        schedule: '3-59/5 * * * *',
        human: ':03/:08/:13/:18/:23/:28/:33/:38/:43/:48/:53/:58',
        laptop_required: false,
      },
      data_saver: {
        enabled: true,
        mode: 'SERVER_M5_PLUS_3',
        price_cache_seconds: 55,
        scanner_cache_seconds: 270,
        m5_cache_seconds: 270,
        m5_requested: wantM5Close,
      },
      scanner: {
        id: latest?.id || null,
        created_at: latest?.created_at || null,
        scanner_price: n(latest?.price),
        bias: latest?.mtf_bias || latest?.market_state || raw?.fib_read?.bias || null,
        verdict: latest?.verdict || null,
        confidence: n(latest?.institutional_confidence ?? latest?.confidence),
        structure_read: raw?.m5_structure_info?.structure_read || null,
      },
      price: {
        source: 'Twelve Data',
        live: livePrice,
        live_candle: latestPrice,
        closed_m5: closedM5,
        recent_m5: m5Rows.slice(0, 4),
      },
      levels: scannerBundle.levels,
      settings,
      runtime,
      active_events: activeEvents,
    });
  } catch (err) {
    return json(500, { ok: false, error: err.message || 'Alarm feed failed.' });
  }
};
