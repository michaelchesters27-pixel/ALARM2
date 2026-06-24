# XAUUSD Price Alarm Machine — Private V1.4 Server-Side

This is a separate Netlify project from the XAUUSD Smart Money Machine scanner.

V1.4 moves the actual alarm checking server-side.

The browser is now only the dashboard and sound panel. The alarm runner continues on Netlify even if the laptop is closed, the browser tab is shut, or the phone sleeps.

## What V1.4 changes

- Adds a Netlify Scheduled Function: `netlify/functions/alarm-runner.js`
- Server alarm checks run at:
  - `:03`
  - `:08`
  - `:13`
  - `:18`
  - `:23`
  - `:28`
  - `:33`
  - `:38`
  - `:43`
  - `:48`
  - `:53`
  - `:58`
- Alarm settings are saved in Supabase, not browser localStorage.
- Alarm events are written into Supabase, so the machine remembers active alarms even when the browser is closed.
- Optional Telegram notifications can be sent from the server when a new alarm fires.
- The dashboard can manually trigger one server check with **Run server check now**.

## Important truth

Browser sound cannot ring if the laptop is closed. That is a browser/device limitation.

Server-side checking still works, and active alarm events are stored in Supabase. For alerts while the laptop is closed, use the optional Telegram notification variables.

## Data flow

- Scanner levels: existing XAUUSD Smart Money Machine Supabase tables
- Server alarm settings: `xau_price_alarm_settings`
- Server alarm events: `xau_price_alarm_events`
- Server runtime/health: `xau_price_alarm_runtime`
- Live price: Twelve Data, fetched from Netlify functions
- Optional notification: Telegram bot message

## Files added in V1.4

- `supabase_alarm_machine_v1_4_server_side.sql`
- `netlify/functions/_alarm-core.js`
- `netlify/functions/alarm-runner.js`
- `netlify/functions/alarm-run-once.js`
- `netlify/functions/alarm-settings.js`
- `netlify/functions/alarm-events.js`

## Required setup

### 1. Supabase

Run this file once in Supabase SQL Editor:

```sql
supabase_alarm_machine_v1_4_server_side.sql
```

This creates the server-side settings, events and runtime tables.

### 2. Netlify environment variables

Required:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `TWELVE_DATA_API_KEY` or `TWELVE_DATA_KEY`

Optional:

- `XAU_SYMBOL` default: `XAU/USD`
- `ALARM_PIN` protects the private dashboard and manual function calls
- `TELEGRAM_BOT_TOKEN` enables server-side Telegram notifications
- `TELEGRAM_CHAT_ID` sends notifications to your chosen Telegram chat/group

No Stripe variables are needed.

## How to use

1. Deploy this ZIP as a separate Netlify project.
2. Run the SQL file in Supabase.
3. Add the Netlify environment variables.
4. Open the dashboard.
5. Tick the alarm boxes you want.
6. The ticked settings save into Supabase.
7. Netlify keeps checking the alarms server-side at the M5 +3 rhythm.

## Alarm types

The server runner watches only:

- Supply
- Demand
- CHOCH
- BOS
- Fib

It does not create trade ideas. It only alarms around the existing scanner levels.

## Deploy notes

Create a new Netlify project for this ZIP. Do not deploy this over the Smart Money Machine scanner project.

Because V1.4 uses Netlify Scheduled Functions, Netlify must install dependencies from `package.json`, including `@netlify/functions`.
