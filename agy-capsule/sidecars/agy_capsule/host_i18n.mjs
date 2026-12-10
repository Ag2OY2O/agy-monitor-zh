import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CORPUS_DIR = join(HERE, 'i18n-corpus');
const RUNTIME_PATH = join(HERE, 'host_i18n_runtime.js');

let cachedRuntime = null;
const cachedDicts = new Map();

function readJsonSafe(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return {};
  }
}

export function getHostI18nRuntimeScript() {
  if (cachedRuntime === null) {
    try {
      cachedRuntime = readFileSync(RUNTIME_PATH, 'utf8');
    } catch {
      cachedRuntime = '';
    }
  }
  return cachedRuntime;
}

export function getHostI18nDict(locale = 'zh-CN') {
  const key = locale === 'zh-TW' ? 'zh-TW' : 'zh-CN';
  if (cachedDicts.has(key)) return cachedDicts.get(key);
  let dict;
  if (key === 'zh-TW') {
    dict = readJsonSafe(join(CORPUS_DIR, 'base.zh-TW.json'));
  } else {
    const base = readJsonSafe(join(CORPUS_DIR, 'base.zh-CN.json'));
    const latest = readJsonSafe(join(CORPUS_DIR, 'zh-CN.json'));
    dict = { ...base, ...latest };
  }
  cachedDicts.set(key, dict);
  return dict;
}

export function buildHostI18nPayload(prefs = {}) {
  const enabled = prefs.localizeHostUi !== false;
  const locale = prefs.language === 'zh-TW' ? 'zh-TW' : (prefs.language === 'en' ? 'en' : 'zh-CN');
  if (!enabled || locale === 'en') {
    return {
      enabled: false,
      locale: 'en',
      sig: 'off',
      payload: null,
    };
  }
  const dict = getHostI18nDict(locale);
  const sig = `${locale}:${Object.keys(dict).length}`;
  return {
    enabled: true,
    locale,
    sig,
    payload: {
      buildId: 'agy-monitor-zh-1.0.0',
      locale,
      enabled: true,
      syncAiOutputLang: false,
      collectUntranslated: false,
      dict,
    },
  };
}
