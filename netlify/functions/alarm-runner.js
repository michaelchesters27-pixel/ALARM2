const { schedule } = require('@netlify/functions');
const { json, runServerAlarmCheck, supabaseRequest } = require('./_alarm-core');

async function scheduledHandler() {
  try {
    const result = await runServerAlarmCheck({ manual: false });
    return json(200, result);
  } catch (err) {
    await supabaseRequest('xau_price_alarm_runtime?on_conflict=id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: [{
        id: 1,
        updated_at: new Date().toISOString(),
        last_run_at: new Date().toISOString(),
        last_error_at: new Date().toISOString(),
        last_error: err.message || 'Scheduled alarm runner failed',
      }],
    }).catch(() => null);
    return json(500, { ok: false, error: err.message || 'Scheduled alarm runner failed' });
  }
}

// Server-side alarm runner. Runs at :03, :08, :13, :18, :23, :28, :33, :38, :43, :48, :53, :58.
exports.handler = schedule('3-59/5 * * * *', scheduledHandler);
