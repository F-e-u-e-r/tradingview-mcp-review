/**
 * Execution tests for setVisibleRange's in-page bar-index selection.
 *
 * The selection logic runs inside a page-context IIFE, so a mock that only
 * counts evaluate() calls cannot catch selection bugs (xcheck round 1,
 * luna finding 9). Here the mock EXECUTES every evaluated expression with
 * `new Function` against a synthetic TradingViewApi world, so the chosen
 * zoom indices are asserted for real.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setVisibleRange } from '../src/core/chart.js';

/**
 * Synthetic page world.
 * @param {number[]} times — unix-second timestamps of loaded bars, ascending
 * @param {number[][]} moreBatches — older-bar batches prepended per requestMoreData()
 */
function makeWorld(times, moreBatches = []) {
  let loaded = [...times];
  const batches = moreBatches.map((b) => [...b]);
  const zoomCalls = [];

  const ms = {
    bars: () => ({
      firstIndex: () => 0,
      lastIndex: () => loaded.length - 1,
      valueAt: (i) => (i >= 0 && i < loaded.length ? [loaded[i]] : null),
      size: () => loaded.length,
    }),
    requestMoreDataAvailable: () => batches.length > 0,
    requestMoreData: () => { const b = batches.shift(); if (b) loaded = [...b, ...loaded]; },
  };
  const model = {
    mainSeries: () => ms,
    timeScale: () => ({ zoomToBarsRange: (a, b) => zoomCalls.push([a, b]) }),
  };
  const chart = {
    _chartWidget: { model: () => model },
    getVisibleRange: () => {
      const last = zoomCalls[zoomCalls.length - 1];
      if (!last) return { from: 0, to: 0 };
      const clamp = (i) => Math.max(0, Math.min(loaded.length - 1, i));
      return { from: loaded[clamp(last[0])], to: loaded[clamp(last[1])] };
    },
  };
  const windowObj = { TradingViewApi: { _activeChartWidgetWV: { value: () => chart } } };

  const evaluate = async (expr) => new Function('window', 'document', `return (${expr});`)(windowObj, {});
  const deps = { _deps: { evaluate, evaluateAsync: evaluate, waitForChartReady: async () => true } };
  return { deps, zoomCalls, loadedRef: () => loaded };
}

describe('setVisibleRange() — index selection (executed in-page logic)', () => {
  it('selects the exact bar window for an interior range', async () => {
    const { deps, zoomCalls } = makeWorld([500, 600, 700, 800, 900, 1000]);
    const res = await setVisibleRange({ from: 700, to: 900, ...deps });
    assert.deepEqual(zoomCalls.at(-1), [2, 4]);
    assert.deepEqual(res.actual, { from: 700, to: 900 });
    assert.equal(res.history_complete, true);
    assert.equal(res.clamped, false);
  });

  it('includes the earliest bar when the window starts at or before it', async () => {
    const { deps, zoomCalls } = makeWorld([500, 600, 700, 800, 900, 1000]);
    const res = await setVisibleRange({ from: 500, to: 900, ...deps });
    assert.deepEqual(zoomCalls.at(-1), [0, 4], 'first bar must be included, not skipped');
    assert.deepEqual(res.actual, { from: 500, to: 900 });
  });

  it('never produces an inverted zoom for a narrow left-edge window', async () => {
    // [500,550] has no bar strictly inside; the enclosing bars are 500 (idx 0)
    // and 600 (idx 1). Must be non-inverted and start at the earliest bar.
    const { deps, zoomCalls } = makeWorld([500, 600, 700, 800, 900, 1000]);
    await setVisibleRange({ from: 500, to: 550, ...deps });
    const [a, b] = zoomCalls.at(-1);
    assert.ok(a <= b, `zoom range inverted: [${a}, ${b}]`);
    assert.equal(a, 0, 'window at the left edge must include the earliest bar');
  });

  it('clamps and flags a window newer than every loaded bar', async () => {
    // Future window: no bar >= to, so toIdx clamps to the newest bar.
    const { deps, zoomCalls } = makeWorld([500, 1000, 1500]);
    const res = await setVisibleRange({ from: 2000, to: 3000, ...deps });
    const [a, b] = zoomCalls.at(-1);
    assert.ok(a <= b, `zoom range inverted: [${a}, ${b}]`);
    assert.equal(res.clamped, true);
    assert.equal(res.history_complete, true); // earliest bar predates `from`, so paging is not the issue
  });

  it('reports history_complete: false when the window predates loadable history', async () => {
    const { deps, zoomCalls } = makeWorld([5000, 6000, 7000]);
    const res = await setVisibleRange({ from: 1000, to: 2000, ...deps });
    const [a, b] = zoomCalls.at(-1);
    assert.ok(a <= b, `zoom range inverted: [${a}, ${b}]`);
    assert.equal(res.history_complete, false);
    assert.equal(res.clamped, true);
  });

  it('pages in older history until the window is covered', async () => {
    const { deps, zoomCalls, loadedRef } = makeWorld([5000, 6000], [[1000, 2000, 3000, 4000]]);
    const res = await setVisibleRange({ from: 1000, to: 9000, ...deps });
    assert.deepEqual(loadedRef(), [1000, 2000, 3000, 4000, 5000, 6000], 'one batch paged in');
    assert.deepEqual(zoomCalls.at(-1), [0, 5]);
    assert.equal(res.history_complete, true);
  });

  it('rejects an empty or inverted request without touching the page', async () => {
    const { deps, zoomCalls } = makeWorld([500, 600]);
    await assert.rejects(() => setVisibleRange({ from: 900, to: 900, ...deps }), /must be greater than from/);
    assert.equal(zoomCalls.length, 0);
  });
});
