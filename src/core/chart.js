/**
 * Core chart control logic — review subset.
 * Kept: getState, setSymbol, setTimeframe, setVisibleRange.
 * chart_set_visible_range also serves as jump-to-date: it pages in older
 * history until the requested window is loaded, which the upstream
 * chart_scroll_to_date never did.
 */
import { evaluate as _evaluate, evaluateAsync as _evaluateAsync, safeString, requireFinite } from '../connection.js';
import { waitForChartReady as _waitForChartReady } from '../wait.js';

const CHART_API = 'window.TradingViewApi._activeChartWidgetWV.value()';

function _resolve(deps) {
  return {
    evaluate: deps?.evaluate || _evaluate,
    evaluateAsync: deps?.evaluateAsync || _evaluateAsync,
    waitForChartReady: deps?.waitForChartReady || _waitForChartReady,
  };
}

export async function getState({ _deps } = {}) {
  const { evaluate } = _resolve(_deps);
  const state = await evaluate(`
    (function() {
      var chart = ${CHART_API};
      var studies = [];
      try {
        var allStudies = chart.getAllStudies();
        studies = allStudies.map(function(s) {
          return { id: s.id, name: s.name || s.title || 'unknown' };
        });
      } catch(e) {}
      return {
        symbol: chart.symbol(),
        resolution: chart.resolution(),
        chartType: chart.chartType(),
        studies: studies,
      };
    })()
  `);
  return { success: true, ...state };
}

export async function setSymbol({ symbol, _deps }) {
  const { evaluateAsync, waitForChartReady } = _resolve(_deps);
  await evaluateAsync(`
    (function() {
      var chart = ${CHART_API};
      return new Promise(function(resolve) {
        chart.setSymbol(${safeString(symbol)}, {});
        setTimeout(resolve, 500);
      });
    })()
  `);
  const ready = await waitForChartReady(symbol);
  return { success: true, symbol, chart_ready: ready };
}

export async function setTimeframe({ timeframe, _deps }) {
  const { evaluate, waitForChartReady } = _resolve(_deps);
  await evaluate(`
    (function() {
      var chart = ${CHART_API};
      chart.setResolution(${safeString(timeframe)}, {});
    })()
  `);
  const ready = await waitForChartReady(null, timeframe);
  return { success: true, timeframe, chart_ready: ready };
}

const MAX_HISTORY_PAGES = 25;

export async function setVisibleRange({ from, to, _deps }) {
  const { evaluate } = _resolve(_deps);
  const f = requireFinite(from, 'from');
  const t = requireFinite(to, 'to');
  if (t <= f) throw new Error(`to (${t}) must be greater than from (${f})`);

  // Ensure enough history is loaded to cover `from`. The chart lazy-loads bars
  // (~300 initially), so without this a multi-year range clamps to whatever is
  // already loaded. Page back via requestMoreData until the earliest loaded bar
  // reaches `from`, the feed runs out, or the page cap trips. Track whether we
  // stopped because history was covered (complete) vs. hit the cap with the
  // feed still offering older bars (incomplete) — reported to the caller so a
  // silently-truncated window is never presented as a clean success.
  let historyComplete = true;
  for (let i = 0; i <= MAX_HISTORY_PAGES; i++) {
    const state = await evaluate(`(function() {
      var ms = ${CHART_API}._chartWidget.model().mainSeries();
      var b = ms.bars(); var fv = b.valueAt(b.firstIndex());
      var more = true; try { more = ms.requestMoreDataAvailable(); } catch (e) {}
      return { firstTime: fv && fv[0], more: more };
    })()`);
    if (!state || state.firstTime == null) { historyComplete = true; break; } // can't tell — don't cry incomplete
    if (state.firstTime <= f) { historyComplete = true; break; }             // covered
    if (!state.more) { historyComplete = false; break; }                     // feed exhausted before reaching from
    if (i === MAX_HISTORY_PAGES) { historyComplete = false; break; }         // cap hit, older bars still exist
    await evaluate(`(function() { try { ${CHART_API}._chartWidget.model().mainSeries().requestMoreData(1000); } catch (e) {} })()`);
    await new Promise(r => setTimeout(r, 1800));
  }

  // Select the tightest loaded bar window [fromIdx, toIdx] that covers
  // [f, t]: the last bar with time <= f, and the first bar with time >= t,
  // clamped to loaded bounds. This never inverts and never sentinel-skips the
  // earliest bar (xcheck round 1: fromIdx===startIdx guard skipped the first
  // match; toIdx defaulted to the newest bar when the whole window predated
  // loaded history, pulling current data into a historical zoom).
  const sel = await evaluate(`
    (function() {
      var chart = ${CHART_API};
      var m = chart._chartWidget.model();
      var ts = m.timeScale();
      var bars = m.mainSeries().bars();
      var startIdx = bars.firstIndex();
      var endIdx = bars.lastIndex();
      var fromIdx = null, toIdx = null;
      for (var i = startIdx; i <= endIdx; i++) {
        var v = bars.valueAt(i);
        if (!v) continue;
        if (v[0] <= ${f}) fromIdx = i;               // last bar at/before from
        if (toIdx === null && v[0] >= ${t}) toIdx = i; // first bar at/after to
      }
      var clamped = false;
      if (fromIdx === null) { fromIdx = startIdx; clamped = true; } // window starts before earliest loaded bar
      if (toIdx === null) { toIdx = endIdx; clamped = true; }        // window ends after newest loaded bar
      if (toIdx < fromIdx) { toIdx = fromIdx; clamped = true; }      // sub-bar window — collapse, never invert
      ts.zoomToBarsRange(fromIdx, toIdx);
      return { fromIdx: fromIdx, toIdx: toIdx, clamped: clamped };
    })()
  `);
  await new Promise(r => setTimeout(r, 500));
  const actual = await evaluate(`
    (function() {
      var chart = ${CHART_API};
      try { var r = chart.getVisibleRange(); return { from: r.from || 0, to: r.to || 0 }; }
      catch(e) { return { from: 0, to: 0, error: e.message }; }
    })()
  `);
  const clamped = !!(sel && sel.clamped);
  const result = {
    success: true,
    requested: { from, to },
    actual: actual || { from: 0, to: 0 },
    history_complete: historyComplete,
    clamped,
  };
  if (!historyComplete) {
    result.note = 'Requested window predates loadable history; the chart stopped paging at its limit and the view is clamped to the oldest available bars.';
  } else if (clamped) {
    result.note = 'Requested window is not fully covered by loaded bars; the view was clamped to the nearest available bars.';
  }
  return result;
}
