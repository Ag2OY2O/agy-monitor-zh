import { createSidebarHtml, PANEL_VERSION } from './sidebar_ui.mjs';
import { parseGenRow, parseUsageRow, readConversationSnapshot, readConversationTimeline, readConversationUsage } from './conversation_db.mjs';
import { readdirSync, readFileSync, statSync, realpathSync } from 'node:fs';
import { homedir, release } from 'node:os';
import { join, basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDeckInjector } from './deck_injector.mjs';
import { BUBBLE_COLOR_PRESETS, createBubbleColorStore } from './bubble_colors.mjs';
import { createSettingsStore } from './settings.mjs';
import { createPresentation } from './ui.mjs';
import { summarizeGeneration } from './metrics.mjs';
import { classifyRequestError } from './errors.mjs';
import { createSqliteSnapshotCache } from './sqlite_cache.mjs';
import { startLsWatchdog } from './ls_watchdog.mjs';
import { loopbackFetch } from './loopback_fetch.mjs';
import { startSelfReloadWatcher } from './reload.mjs';
import { installAsyncHostRoutes, installEpipeGuard, runAgentApi } from './host_bridge.mjs';
import { createCdpNoticeManager } from './cdp_notice.mjs';
import { createCloudTelemetryStore } from './cloud_telemetry.mjs';
import { createUsageHistory } from './usage_history.mjs';
import { createUsageLifecycle, hasActiveQuotaConsumer, hasBackgroundQuotaConsumer, hasDeckConversationConsumer, hasDeckUsageConsumers, hasSidebarConversationConsumer, hasSidebarQuotaConsumer, hasSidebarUsageConsumer } from './usage_lifecycle.mjs';
import { CURRENT_VERSION, RELEASES_URL, VERSION_ROUTE, createVersionChecker } from './version_check.mjs';
import { createPluginUpdater, UPDATE_ROUTE } from './version_update.mjs';
import { classifyQuotaFailure, createQuotaScheduler } from './quota_scheduler.mjs';
import { createQuotaExporter } from './quota_export.mjs';
import { createSshCdpBridge } from './ssh_cdp_bridge.mjs';
import { createThinkingTranslator } from './thought_translate/translator.mjs';
import { buildHostI18nPayload, getHostI18nRuntimeScript } from './host_i18n.mjs';
import {
  applyPulseSwitch,
  getPulseOverview,
  getPulseSwitches,
  runPulseToolbox,
} from './pulse/control_center_bridge.mjs';

const SIDECAR_STARTED_AT = Date.now();
let thinkingTranslator = null;
function getThinkingTranslator() {
  if (!thinkingTranslator) {
    thinkingTranslator = createThinkingTranslator({
      cachePath: join(homedir(), '.gemini', 'config', 'agy-monitor-zh', 'thought-translate-cache.json'),
    });
  }
  return thinkingTranslator;
}
async function translateThoughts(items) {
  const prefs = settingsStore.read();
  if (prefs.thoughtTranslate !== true || !Array.isArray(items) || !items.length) return [];
  const translator = getThinkingTranslator();
  const results = [];
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || typeof item.text !== 'string') continue;
    try {
      const res = await translator.translate({
        text: item.text,
        targetLang: item.targetLang || (prefs.language === 'zh-TW' ? 'zh-TW' : 'zh-CN'),
        engine: 'free',
        useCache: true,
      });
      results.push({ id: item.id, ok: res?.ok !== false, text: res?.text || '', skipped: Boolean(res?.skipped) });
    } catch {
      results.push({ id: item.id, ok: false, text: '' });
    }
  }
  return results;
}
const settingsStore = createSettingsStore();
const quotaExporter = createQuotaExporter();
const bubbleColorStore = createBubbleColorStore();
const checkVersion = createVersionChecker({ getPrefs: () => settingsStore.read() });
const updatePlugin = createPluginUpdater({ sidecarDirectory: dirname(fileURLToPath(import.meta.url)), checkVersion });
const updateFlow = {
  autoBusy: false,
  manualBusy: false,
  manualResult: null,
  update: null,
  installResult: null,
  dismissedVersion: null,
  revision: 0,
};
const isUpdateInstalling = () => ['updating', 'updated'].includes(updateFlow.installResult?.status);
function applyCheckOutcome(mode, data) {
  if (!data || typeof data !== 'object') return;
  if (mode === 'auto') {
    if (['update', 'current'].includes(data.status) && updateFlow.manualResult?.reason === 'rateLimit') {
      updateFlow.manualResult = null;
    }
    if (data.status === 'update') {
      if (updateFlow.update?.latestVersion !== data.latestVersion || updateFlow.installResult?.reason === 'rateLimit') {
        updateFlow.installResult = null;
      }
      if (!updateFlow.update?.manual || updateFlow.update.latestVersion !== data.latestVersion) {
        updateFlow.update = data;
      }
      if (updateFlow.manualResult?.status === 'current') updateFlow.manualResult = null;
    } else if (data.status === 'current') {
      updateFlow.update = null;
    }
  } else if (mode === 'manual') {
    updateFlow.manualResult = ['current', 'update', 'error'].includes(data.status) ? data : { status: 'error', reason: 'sidecar' };
    if (updateFlow.manualResult.status === 'update') {
      updateFlow.update = { ...updateFlow.manualResult, manual: true };
    } else if (updateFlow.manualResult.status === 'current') {
      updateFlow.update = null;
    }
  }
}
function triggerAutoVersionCheck() {
  const prefs = settingsStore.read();
  if (prefs.notifyUpdates !== true || updateFlow.autoBusy || updateFlow.manualBusy || isUpdateInstalling()) return;
  const started = updateFlow.revision;
  updateFlow.autoBusy = true;
  checkVersion('auto').then(data => {
    if (started !== updateFlow.revision || settingsStore.read().notifyUpdates !== true) return;
    applyCheckOutcome('auto', data);
    void deckInjector?.tick?.();
  }, () => {}).finally(() => { updateFlow.autoBusy = false; });
}
function readUpdateState() {
  const prefs = settingsStore.read();
  const notifyUpdates = prefs.notifyUpdates === true;
  const showUpdateCapsule = notifyUpdates && prefs.showUpdateCapsule !== false;
  if (notifyUpdates && showUpdateCapsule) triggerAutoVersionCheck();
  else if (!updateFlow.update?.manual && !isUpdateInstalling()) updateFlow.update = null;
  const update = updateFlow.update;
  const showUpdate = Boolean(
    showUpdateCapsule && update && (isUpdateInstalling() || update.manual || notifyUpdates)
    && update.latestVersion !== updateFlow.dismissedVersion
  );
  const state = {
    notifyUpdates,
    showUpdateCapsule,
    currentVersion: CURRENT_VERSION,
    releasesUrl: RELEASES_URL,
    diagnosticSystem,
    checking: showUpdateCapsule ? updateFlow.manualBusy : false,
    checkResult: showUpdateCapsule ? updateFlow.manualResult : null,
    update: showUpdate ? update : null,
    install: showUpdate ? updateFlow.installResult : null,
  };
  return { state, sig: JSON.stringify(state) };
}
function handleUpdateAction(action) {
  if (!action || typeof action !== 'object') return;
  const type = action.type;
  if (type === 'toggleNotify') {
    const enabled = Boolean(action.enabled);
    settingsStore.update({ notifyUpdates: enabled });
    if (!enabled) {
      updateFlow.revision++;
      if (!updateFlow.update?.manual && !isUpdateInstalling()) updateFlow.update = null;
    } else {
      triggerAutoVersionCheck();
    }
    void deckInjector?.tick?.();
    return;
  }
  if (type === 'dismiss') {
    if (isUpdateInstalling() || updateFlow.manualBusy) return;
    updateFlow.dismissedVersion = (typeof action.version === 'string' && action.version) || updateFlow.update?.latestVersion || null;
    updateFlow.manualResult = null;
    void deckInjector?.tick?.();
    return;
  }
  if (type === 'check') {
    if (updateFlow.manualBusy || isUpdateInstalling()) return;
    updateFlow.revision++;
    updateFlow.dismissedVersion = null;
    updateFlow.update = null;
    updateFlow.installResult = null;
    updateFlow.manualResult = null;
    updateFlow.manualBusy = true;
    void deckInjector?.tick?.();
    checkVersion('manual').then(data => {
      applyCheckOutcome('manual', data);
    }, error => {
      updateFlow.manualResult = { status: 'error', reason: error?.name === 'TimeoutError' ? 'timeout' : 'sidecar' };
    }).finally(() => {
      updateFlow.manualBusy = false;
      void deckInjector?.tick?.();
    });
    return;
  }
  if (type === 'install') {
    if (isUpdateInstalling()) return;
    const version = (typeof action.version === 'string' && action.version) || updateFlow.update?.latestVersion;
    if (!version || !updateFlow.update) return;
    updateFlow.revision++;
    updateFlow.update = { ...updateFlow.update, manual: true };
    updateFlow.installResult = { status: 'updating' };
    void deckInjector?.tick?.();
    updatePlugin(version).then(result => {
      updateFlow.installResult = ['updated', 'error'].includes(result?.status) ? result : { status: 'error', reason: 'sidecar' };
    }, error => {
      updateFlow.installResult = { status: 'error', reason: error?.name === 'TimeoutError' ? 'timeout' : 'sidecar' };
    }).finally(() => {
      void deckInjector?.tick?.();
    });
  }
}
const cloudTelemetryStore = createCloudTelemetryStore();
const diagnosticSystem = [process.platform, release().match(/^\d+(?:\.\d+)*/)?.[0]].filter(Boolean).join(' ');
const presentation = createPresentation();
export function getNotifyText(shortcutState, prefs) {
  const t = presentation.dictionaries[prefs?.settingsLanguage] || presentation.dictionaries['zh-CN'];
  if (shortcutState === 'S5') return { title: t.healthSidebarTitle, body: t.healthS5 };
  return { title: t.cdpNotifyTitle, body: shortcutState === 'missing' ? t.cdpNotifyBodyMissing : t.cdpNotifyBodyOk };
}
const cdpNotice = createCdpNoticeManager({ getPrefs: () => settingsStore.read(), getNotifyText });

function conversationDirectories(dataDir) {
  if (dataDir) {
    // The host passes <appData>/sidecar_data/<plugin>/<sidecar>/data.
    const root = resolve(dataDir);
    for (let dir = root; dir !== dirname(dir); dir = dirname(dir)) {
      if (basename(dir) === 'sidecar_data') return [join(dirname(dir), 'conversations')];
    }
    return [join(root, 'conversations')]; // An explicitly supplied app data root.
  }
  return ['antigravity', 'antigravity-ide', 'antigravity-cli'].map(product =>
    join(homedir(), '.gemini', product, 'conversations'));
}
const conversationDirs = conversationDirectories(process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR);
const petSupported = process.platform === 'win32' && basename(dirname(conversationDirs[0])).toLowerCase() === 'antigravity';

const NO_QUOTA = { quotaGroups: [], cloudPaygo: false, hideQuota: false, quotaPaused: false, quotaStaleAt: null };
let cachedQuota = null;
let lastQuotaSuccessAt = 0;
let quotaManaged = false;
let deckPageActive = false;
let sidebarLastSeenAt = 0;
let sidebarIdleTimer = null;
const SIDEBAR_ACTIVE_TTL_MS = 3500;
const convTurnState = new Map();

async function loadQuotaOnce() {
  const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddr || !csrf) return { ok: false, kind: 'transient' };
  const request = method => loopbackFetch(`http://${lsAddr}/exa.language_server_pb.LanguageServerService/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-codeium-csrf-token': csrf },
    body: '{}',
    signal: AbortSignal.timeout(3000),
  });
  try {
    const res = await request('RetrieveUserQuotaSummary');
    if (!res.ok) {
      let body = null;
      try { body = await res.json(); } catch {}
      return { ok: false, kind: classifyQuotaFailure({ status: res.status, body }), status: res.status, body };
    }
    const data = await res.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, kind: 'transient' };
    }
    const groups = data?.response?.groups ?? data?.groups;
    const quotaGroups = Array.isArray(groups) ? groups : [];
    let cloudPaygo = false;
    if (quotaGroups.length === 0) {
      // A missing summary alone is not a billing-mode signal. The local user
      // status identifies Cloud pay-as-you-go separately from subscriptions.
      cloudPaygo = cachedQuota?.cloudPaygo ?? false;
      try {
        const status = await request('GetUserStatus');
        if (status.ok) cloudPaygo = (await status.json())?.userStatus?.userTier?.id === 'agy-business-paygo-tier';
      } catch {} // Optional detection must not restart the sidecar.
    }
    const firstQuota = cachedQuota === null;
    cachedQuota = { quotaGroups, cloudPaygo, hideQuota: quotaGroups.length === 0 };
    lastQuotaSuccessAt = Date.now();
    // Export only the existing successful observation; disk failures must not
    // affect quota scheduling, cache state or upstream retry decisions.
    if (settingsStore.read().exportQuotaJson === true) quotaExporter.publish(groups, lastQuotaSuccessAt);
    if (firstQuota) void deckInjector?.tick?.();
    return { ok: true, quota: cachedQuota };
  } catch (error) {
    return { ok: false, kind: classifyQuotaFailure({ error }), error };
  }
}

const quotaScheduler = createQuotaScheduler({
  fetcher: loadQuotaOnce,
  initialActive: false,
});

function isSidebarActive() {
  return sidebarLastSeenAt > 0 && Date.now() - sidebarLastSeenAt < SIDEBAR_ACTIVE_TTL_MS;
}

function touchSidebarActivity() {
  sidebarLastSeenAt = Date.now();
  if (sidebarIdleTimer) clearTimeout(sidebarIdleTimer);
  sidebarIdleTimer = setTimeout(() => {
    sidebarIdleTimer = null;
    syncQuotaActivity();
  }, SIDEBAR_ACTIVE_TTL_MS + 100);
  sidebarIdleTimer.unref?.();
}

function syncQuotaActivity() {
  if (!quotaManaged) return;
  const prefs = settingsStore.read();
  quotaScheduler.setActive(hasActiveQuotaConsumer(prefs, {
    deckPageActive,
    sidebarActive: isSidebarActive(),
  }));
}

function observeConversationCompletion(convId, snapshot) {
  if (!quotaManaged || !convId || !snapshot?.turnSpeed) return;
  const isActive = snapshot.turnSpeed.hasActiveStep === true;
  const completedAtMs = Number(snapshot.turnSpeed.completedAtMs || 0);
  const prev = convTurnState.get(convId);
  if (prev) {
    if ((prev.active && !isActive) || (!isActive && completedAtMs > prev.completedAtMs)) {
      quotaScheduler.notifyCompletion();
    }
  }
  if (convTurnState.size > 64 && !convTurnState.has(convId)) convTurnState.clear();
  convTurnState.set(convId, { active: isActive, completedAtMs });
}

function buildQuotaPayload() {
  const st = quotaScheduler.getState();
  const base = cachedQuota || NO_QUOTA;
  const paused = st.paused === true;
  const stale = paused || (st.consecutiveErrors > 0 && lastQuotaSuccessAt > 0);
  return {
    quotaGroups: base.quotaGroups,
    cloudPaygo: base.cloudPaygo,
    hideQuota: paused ? false : base.hideQuota,
    quotaPaused: paused,
    quotaStaleAt: stale && lastQuotaSuccessAt > 0 ? lastQuotaSuccessAt : null,
  };
}

async function fetchQuota() {
  // In managed sidecar mode, readers strictly read cached memory and never
  // bypass the scheduler to hit upstream on 1s ticks.
  if (quotaManaged) return buildQuotaPayload();
  // Unmanaged mode (e.g. direct unit tests importing inspectConversation):
  // allow on-demand fetch when cache is cold or due.
  const st = quotaScheduler.getState();
  const now = Date.now();
  if (!st.paused && (lastQuotaSuccessAt === 0 || now >= st.nextDueAt)) {
    await quotaScheduler.refreshNow({ reason: 'on-demand', force: true });
  }
  return buildQuotaPayload();
}

let lastDeckConvId = null; // '' when on New Conversation page, or uuid when on /c/<uuid>

function resolveConversationDb(id, allowLatest) {
  if (id) {
    if (typeof id !== 'string' || !/^[0-9a-zA-Z_-]+$/.test(id)) return null;
    for (const dir of conversationDirs) {
      const path = join(dir, `${id}.db`);
      if (statSync(path, { throwIfNoEntry: false })?.isFile()) return path;
    }
    return null;
  }
  // Before a composer selects a chat, the sidebar may follow the newest DB
  // in one product only. Check at read time: a fresh profile may not exist yet.
  if (!allowLatest) return null;
  const dir = conversationDirs.find(path => statSync(path, { throwIfNoEntry: false })?.isDirectory());
  if (!dir) return null;
  let latest = null, newest = -Infinity;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.db')) continue;
    const path = join(dir, file);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.mtimeMs > newest) { latest = path; newest = stat.mtimeMs; }
  }
  return latest;
}

async function makeEmptyContextResult(health = null, { includeQuota = true, prefs = settingsStore.read() } = {}) {
  return {
    health,
    uiVersion: PANEL_VERSION,
    turnSpeed: null,
    turnQueue: null,
    turnMetrics: null,
    requestError: classifyRequestError(),
    generation: summarizeGeneration(),
    prefs,
    cachedIn: 0,
    uncachedIn: 0,
    contextTokens: 0,
    maxContextTokens: 0,
    lastStepEpochMs: 0,
    turn0Tokens: 0,
    totalOutputTokens: 0,
    totalThinkingTokens: 0,
    ...(includeQuota ? await fetchQuota() : NO_QUOTA),
  };
}

const ACTIVE_CONV_TTL_MS = 60_000;
const recentActiveConversations = new Map();
function touchActiveConversation(id) {
  if (typeof id === 'string' && /^[0-9a-zA-Z_-]+$/.test(id)) {
    const now = Date.now();
    recentActiveConversations.set(id, now);
    if (recentActiveConversations.size > 16) {
      const cutoff = now - ACTIVE_CONV_TTL_MS;
      for (const [entryId, seenAt] of recentActiveConversations) {
        if (seenAt < cutoff) recentActiveConversations.delete(entryId);
      }
    }
  }
}
function getActiveConversationIds() {
  const cutoff = Date.now() - ACTIVE_CONV_TTL_MS;
  for (const [id, seenAt] of recentActiveConversations) {
    if (seenAt < cutoff) recentActiveConversations.delete(id);
  }
  const active = new Set(recentActiveConversations.keys());
  if (lastDeckConvId) active.add(lastDeckConvId);
  return [...active];
}

async function inspectConversation(convId, exact = false, subagentOnly = false, estimate = null) {
  if (exact === true && !subagentOnly) lastDeckConvId = convId || '';
  if (subagentOnly && !convId) return null;
  const targetId = subagentOnly ? convId : (exact === 'pane' ? (convId || '') : (lastDeckConvId ?? convId));
  return readSelectedConversation(targetId, !subagentOnly && exact !== 'pane' && lastDeckConvId === null, subagentOnly, estimate);
}

async function readSelectedConversation(convId, allowLatest, subagentOnly = false, estimate = null, surface = 'deck') {
  touchActiveConversation(convId);
  const prefs = settingsStore.read();
  const side = subagentOnly === 'side';
  const needConv = surface === 'sidebar'
    ? hasSidebarConversationConsumer(prefs)
    : hasDeckConversationConsumer(prefs);
  const needQuota = surface === 'sidebar'
    ? hasSidebarQuotaConsumer(prefs)
    : ((!subagentOnly || side) && prefs.showQuotaCapsule !== false);
  if (!needConv) {
    if (subagentOnly && !side) return null;
    if (side && !needQuota) return null;
    return makeEmptyContextResult(null, { includeQuota: needQuota, prefs });
  }
  const dbPath = resolveConversationDb(convId, allowLatest);
  if (subagentOnly && !dbPath) return null;
  if (!dbPath) {
    const cloudSnapshot = cloudTelemetryStore.read(convId, prefs.showTurnMetrics);
    if (cloudSnapshot) {
      return {
        health: null,
        uiVersion: PANEL_VERSION,
        ...cloudSnapshot,
        ...(estimate && { contextEstimate: estimate }),
        prefs,
        ...(needQuota ? await fetchQuota() : NO_QUOTA),
      };
    }
    const empty = await makeEmptyContextResult(conversationDirs.some(dir => statSync(dir, { throwIfNoEntry: false })?.isDirectory()) ? null : { code: 'S3' }, { includeQuota: needQuota, prefs });
    return estimate ? { ...empty, contextEstimate: estimate } : empty;
  }
  touchActiveConversation(basename(dbPath, '.db'));

  const snapshot = conversationCache.read(dbPath, wantsTurnMetrics(prefs));
  if (snapshot && !subagentOnly) observeConversationCompletion(basename(dbPath, '.db'), snapshot);
  // Desktop pet reads the same cache. Keep turn metrics hidden in the capsule
  // payload when their own setting is turned off.
  // 'side': a full conversation shown in a side chat tab. Render it through the
  // child-strip path, mounted inside the native footer (native model picker stays).
  if (side && !snapshot) return null;
  if (subagentOnly && !side && !snapshot?.subagent) return null;
  const health = conversationCache.health(dbPath);
  if (!snapshot) {
    const empty = await makeEmptyContextResult(health, { includeQuota: needQuota, prefs });
    return estimate ? { ...empty, contextEstimate: estimate } : empty;
  }
  // Prefer a newer measured request if SQLite has already caught up, even
  // when the renderer is still holding the preceding compaction update.
  const showEstimate = estimate && !snapshot.subagent && !(snapshot.contextRequestIndex > estimate.generatorMetadataIndex);
  return {
    health,
    uiVersion: PANEL_VERSION,
    ...snapshot,
    ...(!prefs.showTurnMetrics && { turnMetrics: null }),
    ...(showEstimate && { contextEstimate: estimate }),
    ...(side && { subagent: { model: '', side: true } }),
    prefs,
    ...(needQuota ? await fetchQuota() : NO_QUOTA),
  };
}

const conversationCache = createSqliteSnapshotCache(readConversationSnapshot);
const timelineCache = createSqliteSnapshotCache(readConversationTimeline);
const THEME_HEX = Object.fromEntries(BUBBLE_COLOR_PRESETS.map(p => [p.id, p.hex]));
const wantsTurnMetrics = prefs => prefs.showTurnMetrics;

function readTimeline(convId) {
  const prefs = settingsStore.read();
  const accentHex = THEME_HEX[prefs.themeColor] || '#3b82f6';
  if (prefs.showTimeline === false) return { enabled: false, accentHex, turns: [] };
  const dbPath = convId ? resolveConversationDb(convId, false) : null;
  const rawTurns = dbPath ? (timelineCache.read(dbPath, false) || []) : [];
  const colorMap = convId ? bubbleColorStore.readConversation(convId) : {};
  const turns = rawTurns.map(t => {
    const colorId = colorMap[String(t.idx)];
    const accent = colorId ? (THEME_HEX[colorId] || '') : '';
    return accent ? { ...t, accent } : t;
  });
  return { enabled: true, accentHex, turns };
}

const usageHistory = createUsageHistory({
  directories: conversationDirs,
  readRequests: readConversationUsage,
  getActiveIds: getActiveConversationIds,
});

// Conversations are scanned only while a setting shows their history.
async function inspectUsage(prefs = settingsStore.read(), activeConversationId = '') {
  usageLifecycle.sync(prefs);
  if (!hasSidebarUsageConsumer(prefs)) return { enabled: false };
  return { enabled: true, ...await usageHistory.read({ activeId: activeConversationId }) };
}

const usageLifecycle = createUsageLifecycle({
  history: usageHistory,
  onFirstScan: () => { void deckInjector?.tick?.(); },
});
const launchUsage = usageLifecycle.launch;
const refreshLaunchUsage = usageLifecycle.refresh;
function readUsageData() {
  const prefs = settingsStore.read();
  usageLifecycle.sync(prefs);
  if (prefs.showUsageCapsule !== true) return null;
  refreshLaunchUsage();
  return { data: launchUsage.data, sig: launchUsage.sig || 'loading' };
}

const UI_HTML = createSidebarHtml({ version: CURRENT_VERSION, releasesUrl: RELEASES_URL, versionRoute: VERSION_ROUTE,
  updateRoute: UPDATE_ROUTE, diagnosticSystem, desktopPet: false });

const rememberCloudTelemetry = cloudTelemetryStore.set;
export { inspectConversation, inspectUsage, UI_HTML, parseGenRow, parseUsageRow, readConversationSnapshot, readConversationTimeline, readConversationUsage, rememberCloudTelemetry };

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) installEpipeGuard();
let deckInjector = null;
let sshBridge = null;
export async function startPanel(loadSdk = () => import('sidecar_sdk'), env = process.env, notices = cdpNotice) {
  // The SDK skips authentication for GET, and for every method without a UI token.
  // Do not start its listener (including built-in host routes) in the latter case.
  if (!env.ANTIGRAVITY_SIDECAR_UI_TOKEN?.trim()) {
    console.error('[agy-monitor-zh] sidebar disabled: host did not supply a UI token');
    await notices.notifyPanelUnavailable();
    return;
  }
  const { SidecarApp } = await loadSdk();
  const app = new SidecarApp();
  app.page('/', () => UI_HTML);
  app.page('/ui.html', () => UI_HTML);
  // A panel left open during update reads this version even on HTTP 405, then reloads.
  app.api('/api/context', () => ({ status: 405, headers: { Allow: 'POST' }, contentType: 'application/json',
    body: JSON.stringify({ uiVersion: PANEL_VERSION }) }), 'GET');
  app.api('/api/context', async (data) => {
    touchSidebarActivity();
    syncQuotaActivity();
    const deckCdp = deckInjector?.status?.() ?? 'unknown';
    // Full View changes the sidecar's conversation; opening a child tab
    // beside its parent does not. Neither should depend on the last CDP footer.
    const conversationId = data?.conversationId ?? app.config?.conversationId ?? '';
    return {
      ...await readSelectedConversation(conversationId, false, false, deckInjector?.contextEstimate(conversationId), 'sidebar'),
      deckCdp,
      deckCdpInfo: cdpNotice.info(deckCdp),
      sshBridge: sshBridge?.status?.() ?? null,
      availableModels: deckInjector?.models?.(conversationId) ?? [],
    };
  }, 'POST');
  app.api('/api/quota/refresh', () => {
    quotaScheduler.requestManualRefresh();
    return { ok: true };
  }, 'POST');
  app.api('/api/usage', (data) => inspectUsage(settingsStore.read(), data?.conversationId ?? app.config?.conversationId ?? ''), 'POST');
  app.api('/api/pulse/overview', (data) => getPulseOverview({
    workspaceDir: data?.workspaceDir || '',
    conversationId: data?.conversationId ?? app.config?.conversationId ?? '',
  }), 'POST');
  app.api('/api/pulse/switches', (data) => {
    if (!data?.action || data.action === 'list') {
      return getPulseSwitches({ workspaceDir: data?.workspaceDir || '' });
    }
    return applyPulseSwitch(data);
  }, 'POST');
  app.api('/api/pulse/toolbox', (data) => runPulseToolbox(data || {}), 'POST');
  app.api('/api/settings', (data) => {
    const wasExporting = settingsStore.read().exportQuotaJson === true;
    const prefs = settingsStore.update(data);
    if (wasExporting && !prefs.exportQuotaJson) quotaExporter.clear();
    if (!wasExporting && prefs.exportQuotaJson && cachedQuota !== null && lastQuotaSuccessAt > 0) {
      quotaExporter.publish(cachedQuota.quotaGroups, lastQuotaSuccessAt);
    }
    usageLifecycle.sync(prefs);
    syncQuotaActivity();
    void sshBridge?.sync?.();
    void deckInjector?.tick?.();
    return prefs;
  }, 'POST');
  app.api(VERSION_ROUTE, async data => {
    const res = await checkVersion(data?.mode);
    if (data?.mode === 'auto' || data?.mode === 'manual') {
      if (data.mode === 'manual') { updateFlow.dismissedVersion = null; updateFlow.installResult = null; }
      applyCheckOutcome(data.mode, res);
      void deckInjector?.tick?.();
    }
    return res;
  }, 'POST');
  app.api(UPDATE_ROUTE, async data => {
    updateFlow.installResult = { status: 'updating' };
    void deckInjector?.tick?.();
    const res = await updatePlugin(data?.version);
    updateFlow.installResult = ['updated', 'error'].includes(res?.status) ? res : { status: 'error', reason: 'sidecar' };
    void deckInjector?.tick?.();
    return res;
  }, 'POST');
  app.api('/api/fix-cdp-shortcut', () => cdpNotice.fixShortcuts(), 'POST');
  app.api('/api/ssh-bridge/restart', async () => ({
    ok: true,
    sshBridge: (await sshBridge?.restart?.()) ?? null,
  }), 'POST');
  const ready = app.run();
  installAsyncHostRoutes(app);
  await ready;
  return app;
}
if (isMain && (process.env.ANTIGRAVITY_LS_ADDRESS || process.env.ANTIGRAVITY_SIDECAR_WEB_PORT)) {
  quotaManaged = true;
  const injector = deckInjector = startDeckInjector(inspectConversation, {
    productRoots: conversationDirs.map(dir => dirname(dir)),
    needsCloudTelemetry: convId => {
      const prefs = settingsStore.read();
      const needed = hasDeckConversationConsumer(prefs) || (isSidebarActive() && hasSidebarConversationConsumer(prefs));
      return needed && !resolveConversationDb(convId, false);
    },
    onCloudTelemetry: rememberCloudTelemetry,
    onStatus: state => cdpNotice.observe(state),
    onActivityState: active => { deckPageActive = active === true; syncQuotaActivity(); },
    onManualQuotaRefresh: () => quotaScheduler.requestManualRefresh(),
    onEffortSettingsPatch: patch => settingsStore.update(patch),
    onBubbleColorPatch: patches => bubbleColorStore.applyPatches(patches),
    readBubbleColors: convId => bubbleColorStore.readConversation(convId),
    readDefaultBubbleColor: () => { const s = settingsStore.read(); return s.customBubbleColorEnabled ? (s.themeColor || 'blue') : 'none'; },
    readTimeline,
    sideChatEnabled: () => settingsStore.read().showSideChatCapsules === true,
    readUsageData,
    readUpdateState,
    onUpdateAction: handleUpdateAction,
    translateThoughts,
    readHostI18n: () => buildHostI18nPayload(settingsStore.read()),
    getHostI18nRuntime: getHostI18nRuntimeScript,
  });
  const startupPrefs = settingsStore.read();
  if (!startupPrefs.exportQuotaJson) quotaExporter.clear();
  usageLifecycle.sync(startupPrefs);
  if (hasDeckUsageConsumers(startupPrefs)) refreshLaunchUsage();
  if (hasBackgroundQuotaConsumer(startupPrefs)) quotaScheduler.setActive(true);
  void injector.tick();
  sshBridge = createSshCdpBridge({
    productRoots: conversationDirs.map(dir => dirname(dir)),
    getPrefs: () => settingsStore.read(),
  });
  sshBridge.start();
  let stopping = false;
  const shutdown = async (reason) => {
    if (stopping) return;
    stopping = true;
    stopLsWatchdog();
    stopWatching();
    if (sidebarIdleTimer) { clearTimeout(sidebarIdleTimer); sidebarIdleTimer = null; }
    quotaScheduler.dispose();
    console.log('[agy-monitor-zh] restarting/stopping:', reason);
    try { await Promise.all([injector.stop(), sshBridge?.stop?.()]); }
    finally { process.exit(0); }
  };
  const stopWatching = startSelfReloadWatcher(dirname(fileURLToPath(import.meta.url)), () => void shutdown('plugin files changed'));
  const stopLsWatchdog = startLsWatchdog(process.env.ANTIGRAVITY_LS_ADDRESS, shutdown);
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void shutdown(signal));
  if (process.env.ANTIGRAVITY_SIDECAR_WEB_PORT) await startPanel();
}
