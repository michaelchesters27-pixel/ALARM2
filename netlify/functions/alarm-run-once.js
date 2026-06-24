const { json, requirePin, runServerAlarmCheck } = require('./_alarm-core');

exports.handler = async function(event) {
  try {
    const pinError = requirePin(event);
    if (pinError) return pinError;
    const result = await runServerAlarmCheck({ manual: true });
    return json(200, result);
  } catch (err) {
    return json(500, { ok: false, error: err.message || 'Manual server alarm check failed.' });
  }
};
