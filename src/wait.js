import { evaluate } from './connection.js';

const DEFAULT_TIMEOUT = 10000;
const POLL_INTERVAL = 200;

// Normalize TradingView resolution spellings so a request of "D" matches the
// API's "1D", "60" matches "60", etc. Both sides are compared after this.
function normTf(tf) {
  if (tf == null) return null;
  const s = String(tf).trim().toUpperCase();
  const m = s.match(/^1([DWM])$/);        // 1D → D, 1W → W, 1M → M
  return m ? m[1] : s;
}

/**
 * Wait until the chart API reports the EXPECTED symbol and/or timeframe and a
 * non-empty bar series, then holds stable across two polls.
 *
 * Correctness note (xcheck round 1, finding 4): readiness is verified against
 * the chart API's own symbol()/resolution(), not DOM heuristics, and the
 * expected timeframe is actually checked. When an expectation is not met by
 * the deadline this returns false — callers surface that as chart_ready:false
 * rather than reporting a successful navigation to stale state.
 */
export async function waitForChartReady(expectedSymbol = null, expectedTf = null, timeout = DEFAULT_TIMEOUT) {
  const start = Date.now();
  const wantSym = expectedSymbol ? String(expectedSymbol).toUpperCase() : null;
  const wantTf = normTf(expectedTf);
  let lastBarCount = -1;
  let stableCount = 0;

  while (Date.now() - start < timeout) {
    const state = await evaluate(`
      (function() {
        var out = { ok: false };
        try {
          var chart = window.TradingViewApi._activeChartWidgetWV.value();
          out.symbol = chart.symbol();
          out.resolution = chart.resolution();
          var bars = chart._chartWidget.model().mainSeries().bars();
          out.barCount = bars && typeof bars.size === 'function' ? bars.size() : 0;
          out.ok = true;
        } catch (e) { out.error = e.message; }
        var spinner = document.querySelector('[class*="loader"]')
          || document.querySelector('[class*="loading"]')
          || document.querySelector('[data-name="loading"]');
        out.isLoading = !!(spinner && spinner.offsetParent !== null);
        return out;
      })()
    `);

    if (!state || !state.ok || state.isLoading || !state.barCount) {
      stableCount = 0;
      await new Promise(r => setTimeout(r, POLL_INTERVAL));
      continue;
    }

    // Expectations must actually match — an unmet symbol/timeframe never
    // counts as ready (empty/undefined API value fails the match, not skips it).
    if (wantSym) {
      const cur = (state.symbol || '').toUpperCase();
      if (!cur || !cur.includes(wantSym)) { stableCount = 0; await new Promise(r => setTimeout(r, POLL_INTERVAL)); continue; }
    }
    if (wantTf) {
      if (normTf(state.resolution) !== wantTf) { stableCount = 0; await new Promise(r => setTimeout(r, POLL_INTERVAL)); continue; }
    }

    // Bar count stable across two polls → data settled.
    if (state.barCount === lastBarCount) stableCount++;
    else stableCount = 0;
    lastBarCount = state.barCount;

    if (stableCount >= 2) return true;
    await new Promise(r => setTimeout(r, POLL_INTERVAL));
  }

  return false; // expectation not met within timeout — caller reports not-ready
}

/**
 * Wait for the chart to finish (re)rendering before a screenshot so a capture
 * right after a symbol/timeframe/range change doesn't grab a stale frame.
 * Waits for any loading spinner to clear, then for the
 * symbol/resolution/canvas signature to hold stable across 3 polls.
 * Returns false on timeout so the caller can report waited_for_render honestly.
 */
export async function waitForChartRender(timeout = 5000) {
  const start = Date.now();
  let lastSignature = null;
  let stableCount = 0;

  while (Date.now() - start < timeout) {
    const state = await evaluate(`
      (function() {
        var canvas = document.querySelector('[data-name="pane-canvas"] canvas')
          || document.querySelector('[data-name="pane-canvas"]')
          || document.querySelector('canvas');
        var rect = canvas ? canvas.getBoundingClientRect() : null;
        var symbol = '', resolution = '';
        try {
          var chart = window.TradingViewApi._activeChartWidgetWV.value();
          symbol = chart.symbol();
          resolution = chart.resolution();
        } catch(e) {}
        var spinner = document.querySelector('[class*="loader"]')
          || document.querySelector('[class*="loading"]')
          || document.querySelector('[data-name="loading"]');
        return {
          symbol: symbol,
          resolution: resolution,
          isLoading: !!(spinner && spinner.offsetParent !== null),
          canvasWidth: rect ? Math.round(rect.width) : 0,
          canvasHeight: rect ? Math.round(rect.height) : 0
        };
      })()
    `);

    if (!state || state.isLoading || !state.canvasWidth || !state.canvasHeight) {
      stableCount = 0;
      await new Promise(r => setTimeout(r, POLL_INTERVAL));
      continue;
    }

    const signature = [state.symbol, state.resolution, state.canvasWidth, state.canvasHeight].join('|');
    if (signature === lastSignature) stableCount++;
    else { stableCount = 0; lastSignature = signature; }

    if (stableCount >= 3) return true;
    await new Promise(r => setTimeout(r, POLL_INTERVAL));
  }

  return false;
}
