# Google Antigravity Simplified Chinese (`zh-CN`) Pure i18n Corpus
# Google Antigravity 简体中文（`zh-CN`）纯净国际化语料包

## Overview / 概览

This directory contains a **100% pure-data** Simplified Chinese (`zh-CN`) localization corpus for **Google Antigravity**, exported directly from community-maintained translation dictionaries for upstream i18n review and adoption.

本目录包含面向 **Google Antigravity** 的 **100% 纯数据** 简体中文（`zh-CN`）本地化语料，直接导出自社区维护的翻译词库，便于官方上游审阅与原生国际化采纳。

- **Target Product**: Google Antigravity (`v2.39.0`)
- **Locale**: `zh-CN` (source: `en`)
- **Static String Entries (`zh-CN.json`)**: 6226
- **ICU MessageFormat Templates (`zh-CN.icu.json`)**: 58
- **License**: MIT
- **Attribution**: `antigravity-cn-community/Antigravity-Chinese-Localization`

## Contents / 文件清单

| File | Description / 说明 |
| --- | --- |
| `zh-CN.json` | Deterministically sorted UTF-8 key-value map of all static English-to-Chinese UI strings (validated for zero duplicates, zero empty values, and zero case-insensitive value conflicts). |
| `zh-CN.icu.json` | Curated catalog of dynamic UI sentence templates expressed in standard ICU MessageFormat (`{ id, category, en, zhCN, example }`). |
| `GLOSSARY.md` | Bilingual canonical terminology table and Simplified Chinese typography / spacing style guide. |
| `manifest.json` | Machine-readable metadata, schema version, entry counts, and SHA-256 checksums for verification. |
| `README.md` | Bilingual overview for upstream i18n review. |
| `LICENSE` | MIT License text. |

## Reproducible Export / 可复现导出

All files are generated deterministically (UTF-8, LF line endings, stable code-point key sorting) with zero external dependencies:

```bash
npm run export:i18n
# or specify a custom output directory:
node scripts/export-i18n-corpus.js --out /path/to/output
```
