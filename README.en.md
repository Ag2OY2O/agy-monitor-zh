# agy-monitor-zh

[中文](README.md)

A lean, zero-invasive telemetry monitor and Simplified Chinese localization plugin for **Google Antigravity** ([MAL-1.0](LICENSE) licensed; no ASAR patching, powered by `--remote-debugging-port` and a local Node sidecar).

## Features

- **Zero-Invasive Host UI Localization**: Runtime DOM localization via CDP (`MutationObserver` + `WeakMap` restoration), combining [`Antigravity-Chinese-Localization`](https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization) (v2.39.0 `export:i18n` corpus) and [`antigravity-langpack`](https://github.com/CHANPAJN/antigravity-langpack) (6,770 entries, enabled by default, toggleable in Settings; skips code blocks, editors, terminals, and chat bodies).
- **Context Window & Cache Hit Rate**: Live context usage breakdown and prompt cache hit percentage in the composer capsule.
- **5h & Weekly Quotas + Reset Countdown**: Real-time quota rings and reset timers.
- **Generation Speed (`tok/s`)**: Latest request and weighted session average throughput.
- **Token Heatmap & Model Breakdown**: Daily/weekly activity heatmap and per-model token distribution.
- **Thinking Effort Slider**: Enhanced model picker with inline effort controls.
- **Error Classification & Retry Estimates**: Categorized request failure alerts and retry wait notices.
- **Thought Chain Translation (Optional, Off by Default)**: Opt-in translation for thinking blocks.
- **Token Audit & Cost Control**: Built-in sidebar panel for read-only 4-color token breakdown (Fresh / Cache / Thinking / Output), 7-point waste audit, MCP/Rules/Plugins switches, and credits protection lock.
- **Lean Footprint**: Decorative modules (desktop pet, input pet, launch panel, background wallpapers) have been removed; right-edge timeline defaults to off (overlapping with the native scale points feature on the left side of the client).

## Installation

Launch Antigravity with `--remote-debugging-port=0`, then run:

- **Windows**: `install.bat`
- **macOS / Linux**: `./install.sh`

Enable **`agy-monitor-zh`** in Antigravity's **Plugins** panel after installation.

## Tests

```bash
node --test test/*.test.mjs
```

## License & Upstream Credits

This project is licensed under the [MisAnthropic License 1.0 (MAL-1.0)](LICENSE). Original MIT copyright notices for upstream components are preserved in [`agy-monitor-zh/THIRD-PARTY-NOTICES.md`](agy-monitor-zh/THIRD-PARTY-NOTICES.md).

Upstream MIT projects integrated or adapted:

- [`Lumidarin/agy-capsule`](https://github.com/Lumidarin/agy-capsule)
- [`antigravity-cn-community/Antigravity-Chinese-Localization`](https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization)
- [`CHANPAJN/antigravity-langpack`](https://github.com/CHANPAJN/antigravity-langpack)
- [`WhiteBr1ck/agy-powertools`](https://github.com/WhiteBr1ck/agy-powertools)
- [`cool-boy2024/antigravity-studio-kit`](https://github.com/cool-boy2024/antigravity-studio-kit)
