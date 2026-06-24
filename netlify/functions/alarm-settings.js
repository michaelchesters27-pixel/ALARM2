const { json, requirePin, getAlarmSettings, saveAlarmSettings } = require('./_alarm-core');

exports.handler = async function(event) {
  try {
    const pinError = requirePin(event);
    if (pinError) return pinError;

    if (event.httpMethod === 'GET') {
      const settings = await getAlarmSettings();
      return json(200, { ok: true, settings });
    }

    if (event.httpMethod === 'POST') {
      const body = event.body ? JSON.parse(event.body) : {};
      const settings = await saveAlarmSettings(body.settings || body);
      return json(200, { ok: true, settings });
    }

    return json(405, { ok: false, error: 'Method not allowed.' });
  } catch (err) {
    return json(500, { ok: false, error: err.message || 'Alarm settings failed.' });
  }
};
