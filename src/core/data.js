/**
 * Core data access logic — review subset (OHLCV only).
 * summary defaults to TRUE in this build: reviews want compact context,
 * and raw-bar dumps are opt-in via summary=false.
 *
 * Window selection: by default returns the most recent `count` loaded bars.
 * For reviewing a past trade, pass from/to (unix seconds) to get bars WITHIN
 * that window instead — otherwise a historical review would silently get the
 * newest bars regardless of where the chart was navigated (xcheck round 1,
 * sol finding 2). Pair with chart_set_visible_range, which pages the same
 * history into the loaded set.
 */
import { evaluate as _evaluate, KNOWN_PATHS, requireFinite } from '../connection.js';

const MAX_OHLCV_BARS = 500;

// Round to 8 dp — enough to kill float noise (29899.999999997 → 29900) without
// destroying precision on forex/crypto prices (upstream issue #77).
const roundPrice = (v) => (v == null ? null : Math.round(v * 1e8) / 1e8);
const BARS_PATH = KNOWN_PATHS.mainSeriesBars;

export async function getOhlcv({ count, summary = true, from, to, _deps } = {}) {
  const evaluate = _deps?.evaluate || _evaluate;
  const limit = Math.min(Math.max(1, Math.floor(count || 100)), MAX_OHLCV_BARS);

  // Validate the optional window up front; both bounds must be present together.
  let f = null, t = null;
  if (from != null || to != null) {
    if (from == null || to == null) throw new Error('Provide both from and to (unix seconds), or neither.');
    f = requireFinite(from, 'from');
    t = requireFinite(to, 'to');
    if (t <= f) throw new Error(`to (${t}) must be greater than from (${f})`);
  }
  const windowed = f != null;

  let data;
  try {
    data = await evaluate(`
      (function() {
        var bars = ${BARS_PATH};
        if (!bars || typeof bars.lastIndex !== 'function') return null;
        var first = bars.firstIndex();
        var end = bars.lastIndex();
        var windowed = ${windowed ? 'true' : 'false'};
        var loadedFrom = null, loadedTo = null;
        var fv = bars.valueAt(first); if (fv) loadedFrom = fv[0];
        var lv = bars.valueAt(end); if (lv) loadedTo = lv[0];
        var result = [];
        var truncated = false;
        if (windowed) {
          // Collect bars inside the requested [from, to] window (finite-checked
          // numbers interpolated below), newest-biased if over the cap.
          var picked = [];
          for (var i = first; i <= end; i++) {
            var v = bars.valueAt(i);
            if (!v) continue;
            if (v[0] < ${f}) continue;
            if (v[0] > ${t}) break;
            picked.push({time: v[0], open: v[1], high: v[2], low: v[3], close: v[4], volume: v[5] || 0});
          }
          if (picked.length > ${limit}) { picked = picked.slice(picked.length - ${limit}); truncated = true; }
          result = picked;
        } else {
          var start = Math.max(first, end - ${limit} + 1);
          for (var j = start; j <= end; j++) {
            var w = bars.valueAt(j);
            if (w) result.push({time: w[0], open: w[1], high: w[2], low: w[3], close: w[4], volume: w[5] || 0});
          }
        }
        return {bars: result, total_bars: bars.size(), loaded_from: loadedFrom, loaded_to: loadedTo, truncated: truncated, source: 'direct_bars'};
      })()
    `);
  } catch { data = null; }

  if (!data) {
    throw new Error('Could not extract OHLCV data. The chart may still be loading.');
  }
  if (!data.bars || data.bars.length === 0) {
    if (windowed) {
      throw new Error(`No loaded bars fall within [${f}, ${t}]. Call chart_set_visible_range for that window first so the chart pages the history in, then retry.`);
    }
    throw new Error('Could not extract OHLCV data. The chart may still be loading.');
  }

  const meta = windowed ? { requested_window: { from: f, to: t }, truncated_to_newest: !!data.truncated } : {};

  if (summary) {
    const bars = data.bars;
    const highs = bars.map(b => b.high);
    const lows = bars.map(b => b.low);
    const volumes = bars.map(b => b.volume);
    const first = bars[0];
    const last = bars[bars.length - 1];
    return {
      success: true, bar_count: bars.length,
      period: { from: first.time, to: last.time },
      ...meta,
      open: first.open, close: last.close,
      high: Math.max(...highs), low: Math.min(...lows),
      range: roundPrice(Math.max(...highs) - Math.min(...lows)),
      change: roundPrice(last.close - first.open),
      change_pct: Math.round(((last.close - first.open) / first.open) * 10000) / 100 + '%',
      avg_volume: Math.round(volumes.reduce((a, b) => a + b, 0) / volumes.length),
      last_5_bars: bars.slice(-5),
    };
  }

  return { success: true, bar_count: data.bars.length, total_available: data.total_bars, ...meta, source: data.source, bars: data.bars };
}
