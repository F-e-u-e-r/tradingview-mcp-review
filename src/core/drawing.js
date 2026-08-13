/**
 * Core drawing logic — review subset.
 * Single-point annotations only (entry/exit levels, trade-time markers),
 * fixed default style: no overrides, no free text, no two-point shapes.
 *
 * draw_clear removes only annotations THIS session created (tracked by id),
 * never the user's pre-existing drawings — a review cleanup must not delete
 * persistent user state (xcheck round 1, finding 4). Removing everything is
 * possible but must be asked for explicitly (all=true).
 *
 * NOTE: drawings can still persist into the saved TradingView layout —
 * callers should work on a scratch layout.
 */
import { evaluate as _evaluate, getChartApi as _getChartApi, safeString, requireFinite } from '../connection.js';

function _resolve(deps) {
  return { evaluate: deps?.evaluate || _evaluate, getChartApi: deps?.getChartApi || _getChartApi };
}

export const SHAPES = ['horizontal_line', 'vertical_line'];

// Ids of shapes created by this server process, in creation order.
const _created = new Set();

// Test-only: reset the session ledger between cases.
export function _resetCreated() { _created.clear(); }

export async function drawShape({ shape, point, _deps }) {
  const { evaluate, getChartApi } = _resolve(_deps);
  if (!SHAPES.includes(shape)) {
    throw new Error(`shape must be one of: ${SHAPES.join(', ')}`);
  }
  const p1time = requireFinite(point?.time, 'point.time');
  const p1price = requireFinite(point?.price, 'point.price');
  const apiPath = await getChartApi();

  const before = await evaluate(`${apiPath}.getAllShapes().map(function(s) { return s.id; })`);

  await evaluate(`
    ${apiPath}.createShape(
      { time: ${p1time}, price: ${p1price} },
      { shape: ${safeString(shape)}, overrides: {} }
    )
  `);

  await new Promise(r => setTimeout(r, 200));
  const after = await evaluate(`${apiPath}.getAllShapes().map(function(s) { return s.id; })`);
  const beforeSet = new Set(before || []);
  const newId = (after || []).find(id => !beforeSet.has(id)) || null;
  if (newId != null) _created.add(newId);
  return { success: true, shape, entity_id: newId };
}

export async function clearAll({ all = false, _deps } = {}) {
  const { evaluate, getChartApi } = _resolve(_deps);
  const apiPath = await getChartApi();

  if (all) {
    // Explicit opt-in: remove every drawing on the chart, including any the
    // user placed. Only reachable when the caller passes all=true.
    await evaluate(`${apiPath}.removeAllShapes()`);
    _created.clear();
    return { success: true, action: 'all_shapes_removed', scope: 'all' };
  }

  const ids = [...(_created)];
  if (ids.length === 0) {
    return { success: true, action: 'noop', scope: 'session', removed: 0, note: 'No review-created drawings to remove. Pass all=true to remove every drawing on the chart.' };
  }

  const present = new Set(await evaluate(`${apiPath}.getAllShapes().map(function(s) { return s.id; })`) || []);
  let removed = 0;
  for (const id of ids) {
    if (present.has(id)) {
      await evaluate(`${apiPath}.removeEntity(${safeString(id)})`);
      removed++;
    }
    _created.delete(id);
  }
  return { success: true, action: 'session_shapes_removed', scope: 'session', removed };
}
