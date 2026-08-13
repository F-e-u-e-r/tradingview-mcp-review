# tradingview-mcp-review

A **review-only derivative** of [tradesdontlie/tradingview-mcp](https://github.com/tradesdontlie/tradingview-mcp): 9 MCP tools for reviewing trade records against a live TradingView Desktop chart over Chrome DevTools Protocol on `127.0.0.1:9222`.

This is not the general-purpose bridge. The upstream project exposes 84 tools including Pine Script editing, alerts, watchlists, replay trading, UI automation, arbitrary JS evaluation, process control, and self-update. This build removes all of that at the code level and keeps only what a trade-record review needs: navigate the chart to where a trade happened, read price context, mark entry/exit levels, screenshot.

> Not affiliated with, endorsed by, or associated with TradingView Inc. or Anthropic, PBC. Programmatic interaction with TradingView may conflict with [TradingView's Terms of Use](https://www.tradingview.com/policies/) — you are solely responsible for ensuring your usage complies. See the upstream project's disclaimer, which applies here in full.

## Security boundary (by design)

- **Loopback only, enforced not just configured.** The CDP endpoint is hard-pinned to `127.0.0.1:9222` (no env/config override); the `/json/list` fetch refuses to follow redirects; a discovered CDP target is used only if its URL is a real `tradingview.com/chart` origin *and* its `webSocketDebuggerUrl` host is itself loopback. So a rogue listener on 9222 cannot redirect the bridge to an external host. (This governs the Node→CDP traffic the bridge itself makes. The TradingView *page* still fetches market data from TradingView's own servers as it normally does — e.g. paging in older history for `chart_set_visible_range` — which is the app working, not this bridge reaching out.)
- **No high-privilege primitives.** No self-update, no process launch/kill, no arbitrary JS evaluation, no Pine editor, no alert/watchlist/replay/order capabilities. Removed at the source level (files deleted), not just unregistered — the repo ships no launch/kill helper either.
- **No arbitrary inputs.** No caller-controlled file paths (screenshots go to `generated/screenshots/` with program-generated, collision-resistant names), no arbitrary drawing styles or text, timeframes are an enum, symbols are length-capped, numeric fields are strict (no `false`/`null`→0 coercion).
- **Chart mutations are treated as potentially persistent.** Changing symbol/timeframe, **zooming the visible range**, and adding drawings can dirty the saved TradingView layout (and persist if layout autosave is on). Work on a dedicated scratch layout. `draw_clear` removes only drawings this session created — pass `all=true` to remove everything, which can delete your own manual drawings.
- **Local-only health check.** The upstream GitHub update check was removed; the bridge itself makes no network requests beyond the local debug port.
- **Enforced in CI.** `tests/tool_surface.test.js` asserts the tool list equals exactly the 9-tool allowlist, that named upstream capabilities are absent, and that each kept schema is exactly as narrow as documented; `tests/sanitization.test.js` audits the loopback pin, fixed screenshot path, and that no core module spawns a process. An upstream merge cannot silently widen the surface.

## The 9 tools

| Tool | Purpose in a review |
|---|---|
| `tv_health_check` | Verify the local CDP connection and current chart |
| `chart_get_state` | Read symbol / timeframe / indicators |
| `chart_set_symbol` | Switch to the trade's instrument |
| `chart_set_timeframe` | Switch to the trade's resolution (enum) |
| `chart_set_visible_range` | Jump/zoom to the trade's time window (pages in older history; flags `history_complete`/`clamped`) |
| `data_get_ohlcv` | Price context (summary by default; pass `from`/`to` for a past-trade window) |
| `draw_shape` | Mark entry/exit price (`horizontal_line`) or trade time (`vertical_line`) |
| `draw_clear` | Remove this session's annotations (`all=true` removes every drawing) |
| `capture_screenshot` | Screenshot to `generated/screenshots/` (fixed path) |

Intended architecture: **your trade records are the source of truth → analysis happens locally → the TradingView debug instance provides visual context only.**

## Setup

Requirements: TradingView Desktop (with your subscription), Node.js 18+.

```bash
git clone https://github.com/F-e-u-e-r/tradingview-mcp-review.git
cd tradingview-mcp-review
npm ci --ignore-scripts
```

**Launch TradingView Desktop with the debug port yourself** (the server deliberately cannot, and this repo ships no launch/kill helper — process control is out of scope):

```bash
# macOS
/Applications/TradingView.app/Contents/MacOS/TradingView --remote-debugging-port=9222
# Windows
"%LOCALAPPDATA%\TradingView\TradingView.exe" --remote-debugging-port=9222
# Linux
/opt/TradingView/tradingview --remote-debugging-port=9222
```

The port must be `9222` — the server is pinned to it. Only enable the debug port for review sessions — while it is on, any local process can control that TradingView instance. Close and relaunch normally when done. Use TradingView **Desktop**, not a Chrome tab with remote debugging (that would expose your whole browser profile).

Add to your MCP client config (e.g. a project `.mcp.json`):

```json
{
  "mcpServers": {
    "tradingview-review": {
      "command": "node",
      "args": ["/path/to/tradingview-mcp-review/src/server.js"]
    }
  }
}
```

## Gates

```bash
npm run lint   # eslint no-undef guard (catches unfinished refactors)
npm test       # tool-surface allowlist/denylist gate + sanitization + unit tests (all offline)
```

## Provenance

Forked from the upstream tree at a security-vetted commit; every change since is enumerated in [UPSTREAM.md](UPSTREAM.md), which also defines the re-vet procedure for pulling upstream updates. License: MIT (see [LICENSE](LICENSE), copyright upstream author).
