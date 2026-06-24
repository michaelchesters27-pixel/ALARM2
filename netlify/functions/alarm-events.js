const { json, requirePin, getActiveEvents, getRuntime, patchEventById, patchEvents } = require('./_alarm-core');

exports.handler = async function(event) {
  try {
    const pinError = requirePin(event);
    if (pinError) return pinError;

    if (event.httpMethod === 'GET') {
      const [events, runtime] = await Promise.all([getActiveEvents(50), getRuntime()]);
      return json(200, { ok: true, events, runtime });
    }

    if (event.httpMethod === 'POST') {
      const body = event.body ? JSON.parse(event.body) : {};
      const action = String(body.action || '').toLowerCase();
      if (action === 'ack' && body.id) {
        const rows = await patchEventById(body.id, { acknowledged: true, acknowledged_at: new Date().toISOString() });
        return json(200, { ok: true, events: rows });
      }
      if (action === 'ack_all') {
        const rows = await patchEvents('status=eq.active', { acknowledged: true, acknowledged_at: new Date().toISOString() });
        return json(200, { ok: true, events: rows });
      }
      if (action === 'clear_all') {
        const rows = await patchEvents('status=eq.active', { status: 'cleared', acknowledged: true, cleared_at: new Date().toISOString() });
        return json(200, { ok: true, events: rows });
      }
      return json(400, { ok: false, error: 'Unknown event action.' });
    }

    return json(405, { ok: false, error: 'Method not allowed.' });
  } catch (err) {
    return json(500, { ok: false, error: err.message || 'Alarm events failed.' });
  }
};
