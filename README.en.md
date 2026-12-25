# agy-monitor-zh

[中文](README.md)

A lean, zero-invasive telemetry monitor plugin for **Google Antigravity** ([MAL-1.0](LICENSE) licensed; no ASAR patching, powered by `--remote-debugging-port` and a local Node sidecar).

## Features

- **Context Window & Cache Hit Rate**: Live context usage breakdown and prompt cache hit percentage in the composer capsule.
- **5h & Weekly Quotas + Reset Countdown**: Real-time quota rings and reset timers.
- **Generation Speed (`tok/s`)**: Latest request and weighted session average throughput.
- **Token Heatmap & Model Breakdown**: Daily/weekly activity heatmap and per-model token distribution.
- **Thinking Effort Slider**: Streamlined model picker (Codex style, gravity icon command dock, highlight ticks, fast motion) with inline effort controls.
- **Error Classification & Retry Estimates**: Categorized request failure alerts and retry wait notices.
- **Token Audit & Cost Control**: Built-in sidebar panel for read-only 4-color token breakdown (Fresh / Cache / Thinking / Output), 7-point waste audit, MCP/Rules/Plugins switches, and credits protection lock.
- **Lean Footprint**: Host UI localization, thought chain translation, extra model picker styles/settings tab, desktop pet, input pet, launch panel, and background wallpapers have been removed; right-edge timeline defaults to off (overlapping with the native scale points feature on the left side of the client).

## Installation

Launch Antigravity with `--remote-debugging-port=0`, then run:

- **Windows**: `install.bat`
- **macOS / Linux**: `./install.sh`

Enable **`agy-monitor-zh`** in Antigravity's **Plugins** panel after installation.

## Tests

```bash
node --test test/*.test.mjs
```

## License

This project is licensed under the [MisAnthropic License 1.0 (MAL-1.0)](LICENSE).
