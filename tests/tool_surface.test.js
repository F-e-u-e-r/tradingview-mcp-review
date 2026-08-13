/**
 * Tool-surface gate for the review build.
 *
 * The server must expose EXACTLY the 9 allowlisted tools — and none of the
 * denylisted upstream capabilities. Runs fully offline (tools/list is static;
 * no TradingView needed). If a future upstream merge reintroduces a tool
 * registration or import, this test fails in CI before it ships.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'server.js');

const ALLOWLIST = [
  'tv_health_check',
  'chart_get_state',
  'chart_set_symbol',
  'chart_set_timeframe',
  'chart_set_visible_range',
  'data_get_ohlcv',
  'draw_shape',
  'draw_clear',
  'capture_screenshot',
].sort();

// Upstream capabilities that must never come back silently. Set-equality with
// ALLOWLIST already implies their absence — this explicit list exists so a
// regression names the exact capability that leaked.
const DENYLIST = [
  // self-update / process control / discovery
  'tv_update', 'tv_launch', 'tv_discover', 'tv_ui_state',
  // arbitrary JS + UI automation
  'ui_evaluate', 'ui_click', 'ui_keyboard', 'ui_type_text', 'ui_mouse_click',
  'ui_open_panel', 'ui_hover', 'ui_scroll', 'ui_find_element', 'ui_fullscreen',
  // Pine editor (read and write)
  'pine_get_source', 'pine_set_source', 'pine_compile', 'pine_smart_compile',
  'pine_save', 'pine_open', 'pine_new', 'pine_list_scripts', 'pine_check',
  'pine_analyze', 'pine_get_errors', 'pine_get_console',
  // account-state writes
  'alert_create', 'alert_list', 'alert_delete',
  'watchlist_get', 'watchlist_add', 'watchlist_add_bulk', 'watchlist_remove',
  // replay / simulated orders
  'replay_start', 'replay_step', 'replay_autoplay', 'replay_stop', 'replay_trade', 'replay_status',
  // batch / tabs / panes / layouts
  'batch_run', 'tab_list', 'tab_new', 'tab_close', 'tab_switch',
  'pane_list', 'pane_set_layout', 'pane_focus', 'pane_set_symbol',
  'layout_list', 'layout_switch', 'layout_new',
  // indicator management + dropped chart/data surface
  'indicator_add', 'indicator_search', 'indicator_set_inputs', 'indicator_toggle_visibility',
  'chart_manage_indicator', 'chart_set_type', 'chart_scroll_to_date', 'chart_get_visible_range',
  'symbol_search', 'symbol_info', 'quote_get', 'depth_get',
  'data_get_study_values', 'data_get_pine_lines', 'data_get_pine_labels',
  'data_get_pine_tables', 'data_get_pine_boxes', 'data_get_indicator',
  'data_get_strategy_results', 'data_get_trades', 'data_get_equity',
  'draw_list', 'draw_remove_one', 'draw_get_properties',
];

let child;
let tools;

function lineRpc(proc) {
  let buf = '';
  const pending = new Map();
  proc.stdout.on('data', (d) => {
    buf += d.toString();
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id != null && pending.has(msg.id)) {
          pending.get(msg.id)(msg);
          pending.delete(msg.id);
        }
      } catch { /* ignore non-JSON */ }
    }
  });
  return (id, method, params, timeoutMs = 15000) => new Promise((resolve, reject) => {
    pending.set(id, resolve);
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), timeoutMs).unref();
  });
}

describe('tool surface (allowlist + denylist gate)', () => {
  before(async () => {
    child = spawn('node', [SERVER], { stdio: ['pipe', 'pipe', 'ignore'] });
    const rpc = lineRpc(child);
    await rpc(1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'tool-surface-gate', version: '0.0.0' },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const res = await rpc(2, 'tools/list', {});
    tools = res.result?.tools || [];
  });

  after(() => {
    if (child) child.kill();
  });

  it('exposes exactly the 9 allowlisted tools', () => {
    assert.deepEqual(tools.map(t => t.name).sort(), ALLOWLIST);
  });

  it('exposes none of the denylisted upstream tools', () => {
    const names = new Set(tools.map(t => t.name));
    const leaked = DENYLIST.filter(n => names.has(n));
    assert.deepEqual(leaked, [], `denylisted tools leaked back in: ${leaked.join(', ')}`);
  });

  // Exact-schema assertions (xcheck round 1: name-only and spot-check gates
  // let a widened schema through — assert full property sets, exact enums,
  // and strict number types with no coercion).
  const prop = (name, key) => tools.find(t => t.name === name).inputSchema.properties[key];
  const propKeys = (name) => {
    const s = tools.find(t => t.name === name).inputSchema;
    return Object.keys(s.properties || {}).sort();
  };

  it('no-argument tools accept no arguments', () => {
    for (const name of ['tv_health_check', 'chart_get_state']) {
      assert.deepEqual(propKeys(name), [], `${name} must take no inputs`);
    }
  });

  it('draw_clear: exactly {all}, boolean, defaults to session-scoped', () => {
    assert.deepEqual(propKeys('draw_clear'), ['all']);
    assert.equal(prop('draw_clear', 'all').type, 'boolean');
  });

  it('chart_set_symbol: exactly {symbol}, string, length 1..32', () => {
    assert.deepEqual(propKeys('chart_set_symbol'), ['symbol']);
    const s = prop('chart_set_symbol', 'symbol');
    assert.equal(s.type, 'string');
    assert.equal(s.minLength, 1);
    assert.equal(s.maxLength, 32);
  });

  it('chart_set_timeframe: exactly {timeframe}, exact enum', () => {
    assert.deepEqual(propKeys('chart_set_timeframe'), ['timeframe']);
    assert.deepEqual(
      [...prop('chart_set_timeframe', 'timeframe').enum].sort(),
      ['1', '120', '15', '240', '3', '30', '45', '5', '60', 'D', 'M', 'W'],
    );
  });

  it('chart_set_visible_range: exactly {from,to}, strict integer seconds', () => {
    assert.deepEqual(propKeys('chart_set_visible_range'), ['from', 'to']);
    assert.equal(prop('chart_set_visible_range', 'from').type, 'integer');
    assert.equal(prop('chart_set_visible_range', 'to').type, 'integer');
  });

  it('data_get_ohlcv: exactly {count,from,summary,to}, strict types', () => {
    assert.deepEqual(propKeys('data_get_ohlcv'), ['count', 'from', 'summary', 'to']);
    assert.equal(prop('data_get_ohlcv', 'count').type, 'integer');
    assert.equal(prop('data_get_ohlcv', 'count').maximum, 500);
    assert.equal(prop('data_get_ohlcv', 'from').type, 'integer');
    assert.equal(prop('data_get_ohlcv', 'to').type, 'integer');
    assert.equal(prop('data_get_ohlcv', 'summary').type, 'boolean');
  });

  it('draw_shape: exactly {shape,point}, exact shape enum, strict point {time,price}', () => {
    assert.deepEqual(propKeys('draw_shape'), ['point', 'shape']);
    assert.deepEqual([...prop('draw_shape', 'shape').enum].sort(), ['horizontal_line', 'vertical_line']);
    const point = prop('draw_shape', 'point');
    assert.deepEqual(Object.keys(point.properties).sort(), ['price', 'time'], 'point must carry only time+price');
    assert.deepEqual([...point.required].sort(), ['price', 'time']);
    assert.equal(point.properties.time.type, 'integer');
    assert.equal(point.properties.price.type, 'number');
    assert.equal(point.additionalProperties, false, 'point must reject extra keys');
    const t = tools.find(t => t.name === 'draw_shape');
    assert.deepEqual([...t.inputSchema.required].sort(), ['point', 'shape']);
  });

  it('capture_screenshot: exactly {region,wait_for_render}, exact region enum', () => {
    assert.deepEqual(propKeys('capture_screenshot'), ['region', 'wait_for_render']);
    assert.deepEqual([...prop('capture_screenshot', 'region').enum].sort(), ['chart', 'full']);
    assert.equal(prop('capture_screenshot', 'wait_for_render').type, 'boolean');
  });
});
