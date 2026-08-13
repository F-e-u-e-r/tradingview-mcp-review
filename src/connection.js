import CDP from 'chrome-remote-interface';

let client = null;
let targetInfo = null;
// Review build: the CDP endpoint is pinned to local loopback by design.
// No env override — a config file cannot redirect the bridge to another host.
// 127.0.0.1 rather than localhost: on some machines localhost resolves to ::1
// first, and Electron's --remote-debugging-port only listens on IPv4.
export const CDP_HOST = '127.0.0.1';
export const CDP_PORT = 9222;
const MAX_RETRIES = 5;
const BASE_DELAY = 500;

// Known direct API paths discovered via live probing (inherited from upstream)
const KNOWN_PATHS = {
  chartApi: 'window.TradingViewApi._activeChartWidgetWV.value()',
  mainSeriesBars: 'window.TradingViewApi._activeChartWidgetWV.value()._chartWidget.model().mainSeries().bars()',
};

export { KNOWN_PATHS };

/**
 * Sanitize a string for safe interpolation into JavaScript code evaluated via CDP.
 * Uses JSON.stringify to produce a properly escaped JS string literal (with quotes).
 * Prevents injection via quotes, backticks, template literals, or control chars.
 */
export function safeString(str) {
  return JSON.stringify(String(str));
}

/**
 * Validate that a value is a finite number. Throws if NaN, Infinity, or non-numeric.
 * Prevents corrupt values from reaching TradingView APIs that persist to cloud state.
 */
export function requireFinite(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a finite number, got: ${value}`);
  return n;
}

export async function getClient() {
  if (client) {
    try {
      // Quick liveness check
      await client.Runtime.evaluate({ expression: '1', returnByValue: true });
      return client;
    } catch {
      client = null;
      targetInfo = null;
    }
  }
  return connect();
}

// The CDP target list is fetched from the local debug port, but its entries
// are attacker-influenceable if something other than TradingView Desktop is
// listening (or a page controls its own URL/title). To keep ALL traffic on
// loopback (xcheck round 1, findings on redirect-following and target-host
// trust), the local fetch refuses to follow redirects, and any target's
// webSocketDebuggerUrl host must itself be loopback before we connect.
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function isLoopbackWsUrl(wsUrl) {
  if (!wsUrl) return true; // no explicit ws url → chrome-remote-interface builds one from CDP_HOST
  try {
    const u = new URL(wsUrl);
    if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return false;
    return LOOPBACK_HOSTS.has(u.hostname) && (u.port === '' || u.port === String(CDP_PORT));
  } catch {
    return false;
  }
}

// Only require the URL to be TradingView's real chart origin — never a page
// that merely contains the substring "tradingview" somewhere in an
// attacker-chosen URL.
function isTradingViewChartUrl(url) {
  try {
    const u = new URL(url);
    return (u.protocol === 'https:' || u.protocol === 'http:')
      && /(^|\.)tradingview\.com$/i.test(u.hostname)
      && /^\/chart(\/|$)/.test(u.pathname);
  } catch {
    return false;
  }
}

export async function connect() {
  let lastError;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const target = await findChartTarget();
      if (!target) {
        throw new Error('No TradingView chart target found. Is TradingView open with a chart?');
      }
      if (!isLoopbackWsUrl(target.webSocketDebuggerUrl)) {
        throw new Error(`Refusing CDP target whose debugger URL is not loopback: ${target.webSocketDebuggerUrl}`);
      }
      targetInfo = target;
      client = await CDP({ host: CDP_HOST, port: CDP_PORT, target: target.id });

      // Enable required domains
      await client.Runtime.enable();
      await client.Page.enable();
      await client.DOM.enable();

      return client;
    } catch (err) {
      lastError = err;
      const delay = Math.min(BASE_DELAY * Math.pow(2, attempt), 30000);
      await new Promise(r => setTimeout(r, delay));
    }
  }
  throw new Error(`CDP connection failed after ${MAX_RETRIES} attempts: ${lastError?.message}`);
}

async function fetchTargets() {
  // redirect:'manual' → a 3xx from whatever is on the port is NOT followed to
  // an external host; we only accept a direct 200 from loopback.
  const resp = await fetch(`http://${CDP_HOST}:${CDP_PORT}/json/list`, { redirect: 'manual' });
  if (!resp.ok) {
    throw new Error(`CDP /json/list returned ${resp.status} ${resp.statusText || ''} (expected a direct 200 from ${CDP_HOST}:${CDP_PORT})`);
  }
  return resp.json();
}

async function findChartTarget() {
  const targets = await fetchTargets();
  return targets.find(t => t.type === 'page' && isTradingViewChartUrl(t.url)) || null;
}

export async function getTargetInfo() {
  if (!targetInfo) {
    await getClient();
  }
  return targetInfo;
}

export async function evaluate(expression, opts = {}) {
  const c = await getClient();
  const result = await c.Runtime.evaluate({
    expression,
    returnByValue: true,
    awaitPromise: opts.awaitPromise ?? false,
    ...opts,
  });
  if (result.exceptionDetails) {
    const msg = result.exceptionDetails.exception?.description
      || result.exceptionDetails.text
      || 'Unknown evaluation error';
    throw new Error(`JS evaluation error: ${msg}`);
  }
  return result.result?.value;
}

export async function evaluateAsync(expression) {
  return evaluate(expression, { awaitPromise: true });
}

export async function disconnect() {
  if (client) {
    try { await client.close(); } catch {}
    client = null;
    targetInfo = null;
  }
}

// --- Direct API path helpers ---
// Returns the STRING expression path after verifying it exists.
// Callers use the returned string in their own evaluate() calls.

async function verifyAndReturn(path, name) {
  const exists = await evaluate(`typeof (${path}) !== 'undefined' && (${path}) !== null`);
  if (!exists) {
    throw new Error(`${name} not available at ${path}`);
  }
  return path;
}

export async function getChartApi() {
  return verifyAndReturn(KNOWN_PATHS.chartApi, 'Chart API');
}
