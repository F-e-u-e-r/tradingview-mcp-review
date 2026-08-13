import { z } from 'zod';
import { jsonResult } from './_format.js';
import * as core from '../core/data.js';

export function registerDataTools(server) {
  server.tool('data_get_ohlcv', 'Get OHLCV bar data from the chart. Defaults to summary=true (compact stats + last 5 bars). Pass summary=false for individual bars. For a past trade, pass from/to (unix seconds) to get bars WITHIN that window — otherwise the newest loaded bars are returned regardless of chart navigation. Pair with chart_set_visible_range so the history is loaded.', {
    count: z.number().int().min(1).max(500).optional().describe('Number of bars (max 500, default 100)'),
    summary: z.boolean().default(true).describe('Summary stats instead of all bars (default true)'),
    from: z.number().int().optional().describe('Window start (unix seconds). Provide together with to.'),
    to: z.number().int().optional().describe('Window end (unix seconds). Provide together with from.'),
  }, async ({ count, summary, from, to }) => {
    try { return jsonResult(await core.getOhlcv({ count, summary, from, to })); }
    catch (err) { return jsonResult({ success: false, error: err.message }, true); }
  });
}
