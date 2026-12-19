import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const DEFAULT_SETTINGS = Object.freeze({ language: 'zh-CN', settingsLanguage: 'zh-CN', localizeHostUi: true, fontFamily: 'sourceHan', customLatinFont: '', customCjkFont: '', panelLayout: 'natural', density: 'compact', panelAnimation: 'fast', panelShadow: 'rich', panelTransparency: 0, panelBgLight: '', panelBgDark: '', quotaIndicator: 'ring', cacheIndicator: 'icon', labelCase: 'lowercase', resetFormat: 'compact', contextLayout: 'columns', turnLayout: 'columns', contextMarker: 'square', turnMarker: 'square', showSessionCapsule: true, showSessionSidebar: true, showQuotaCapsule: true, showQuotaSidebar: true, showUsageSidebar: true, showAlertCapsule: true, showAlertSidebar: true, showContextBreakdown: true, columnLabel: true, columnValue: true, columnPercent: false, columnOrder: 'label,value,percent', highlightActiveModel: false, modelEffortPicker: true, hideUnavailableQuota: true, exportQuotaJson: false, showCacheHitInFooter: true, cacheHitDecimal: false, showCacheWarnings: true, cacheWarnMin: 3, cacheColdMin: 4, showContextWarnings: true, contextWarnPct: 75, contextCriticalPct: 90, showRequestErrors: true, notifyCdpRestart: true, dismissCdpNotice: false, showSideChatCapsules: false, showTimeline: false, thoughtTranslate: false, notifyUpdates: true, showUpdateCapsule: true, showSpeed: true, speedAnimation: false, showRequestMetrics: true, showAvgTps: true, showTurnMetrics: false, showCompactionCount: false, showConversationUsage: false, showQueueWarnings: true, queueWarnSec: 30, showUsageCapsule: true, showUsageActivity: true, showModelUsage: true, usageTooltipDelay: false, collapsedSettingsSections: Object.freeze([]), themeColor: 'blue', customBubbleColorEnabled: false, launchPanel: false, launchLayout: 'bottom-right', launchArrangement: 'horizontal-fill', launchStyle: 'split', launchHeaderStyle: 'poster', launchImageEdge: 'crisp', launchWallpaper: 'none', launchShowQuota: true, launchShowUsage: true, launchShowHeatmap: true, launchShowModels: true, launchModelsStyle: 'vertical', launchPanelWidth: 780, launchPanelHeight: 0, launchInfoWidth: 60, launchInfoTransparency: 40, launchFocusX: 50, launchFocusY: 20, launchImageZoom: 100, launchGreeting: '', sshBridgeEnabled: true, sshBridgeTargets: '' });
const choices = {
  language: ['en', 'zh-CN', 'zh-TW'],
  settingsLanguage: ['en', 'zh-CN', 'zh-TW'],
  localizeHostUi: [true, false],
  fontFamily: ['sourceHan', 'googleSans', 'system', 'custom'],
  panelLayout: ['natural', 'matched'],
  density: ['compact', 'standard', 'spacious'],
  panelAnimation: ['none', 'slow', 'fast'],
  panelShadow: ['none', 'subtle', 'rich'],
  quotaIndicator: ['ring', 'bar'],
  cacheIndicator: ['icon', 'ring', 'bar'],
  labelCase: ['lowercase', 'titlecase'],
  resetFormat: ['compact', 'localized'],
  contextLayout: ['columns', 'rows'],
  turnLayout: ['columns', 'rows'],
  contextMarker: ['square', 'dot'],
  turnMarker: ['square', 'dot'],
  showSessionCapsule: [true, false],
  showSessionSidebar: [true, false],
  showQuotaCapsule: [true, false],
  showQuotaSidebar: [true, false],
  showUsageSidebar: [true, false],
  showAlertCapsule: [true, false],
  showAlertSidebar: [true, false],
  showContextBreakdown: [true, false],
  columnLabel: [true, false],
  columnValue: [true, false],
  columnPercent: [true, false],
  columnOrder: ['label,value,percent', 'label,percent,value', 'value,label,percent', 'value,percent,label', 'percent,label,value', 'percent,value,label'],
  modelEffortPicker: [true, false],
  highlightActiveModel: [true, false],
  hideUnavailableQuota: [true, false],
  exportQuotaJson: [true, false],
  showCacheHitInFooter: [true, false],
  cacheHitDecimal: [true, false],
  showCacheWarnings: [true, false],
  showContextWarnings: [true, false],
  showRequestErrors: [true, false],
  notifyCdpRestart: [true, false],
  dismissCdpNotice: [true, false],
  showSideChatCapsules: [true, false],
  showTimeline: [true, false],
  thoughtTranslate: [true, false],
  notifyUpdates: [true, false],
  showUpdateCapsule: [true, false],
  showSpeed: [true, false],
  speedAnimation: [true, false],
  showRequestMetrics: [true, false],
  showAvgTps: [true, false],
  showTurnMetrics: [true, false],
  showCompactionCount: [true, false],
  showConversationUsage: [true, false],
  showQueueWarnings: [true, false],
  showUsageCapsule: [true, false],
  showUsageActivity: [true, false],
  showModelUsage: [true, false],
  usageTooltipDelay: [true, false],
  themeColor: ['blue', 'green', 'amber', 'rose', 'violet', 'teal'],
  customBubbleColorEnabled: [true, false],
  launchPanel: [true, false],
  launchLayout: ['top-left', 'bottom-left', 'top-right', 'bottom-right'],
  launchArrangement: ['vertical', 'horizontal-compact', 'horizontal-fill'],
  launchStyle: ['glass', 'dock', 'split'],
  launchHeaderStyle: ['poster', 'poster-bottom', 'pill'],
  launchImageEdge: ['crisp', 'frame'],
  launchShowQuota: [true, false],
  launchShowUsage: [true, false],
  launchShowHeatmap: [true, false],
  launchShowModels: [true, false],
  launchModelsStyle: ['vertical', 'horizontal'],
  sshBridgeEnabled: [true, false],
};
const numericRanges = {
  panelTransparency: [0, 100],
  cacheWarnMin: [1, 998],
  cacheColdMin: [2, 999],
  contextWarnPct: [1, 98],
  contextCriticalPct: [2, 99],
  queueWarnSec: [1, 999],
  launchPanelWidth: [560, 1440],
  launchPanelHeight: [0, 960],
  launchInfoWidth: [18, 76],
  launchInfoTransparency: [0, 100],
  launchFocusX: [0, 100],
  launchFocusY: [0, 100],
  launchImageZoom: [100, 300],
};

// Shown as text on the launch panel; lines are separated by "|".
function cleanGreeting(value) {
  return String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
}

function cleanFontString(value) {
  return String(value).replace(/[;{}\r\n]/g, '').trim().slice(0, 120);
}

function cleanSshTargets(value) {
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, 240);
}

export function validateSettings(raw) {
  const validChoices = Object.entries(choices)
    .filter(([key, values]) => values.includes(raw?.[key]))
    .map(([key]) => [key, raw[key]]);
  const validNumbers = Object.entries(numericRanges)
    .filter(([key, [min, max]]) => typeof raw?.[key] === 'number' && Number.isInteger(raw[key]) && raw[key] >= min && raw[key] <= max)
    .map(([key]) => [key, raw[key]]);
  const validStrings = ['customLatinFont', 'customCjkFont']
    .filter(key => typeof raw?.[key] === 'string')
    .map(key => [key, cleanFontString(raw[key])]);
  for (const key of ['panelBgLight', 'panelBgDark']) {
    if (typeof raw?.[key] === 'string') {
      const bg = raw[key].trim().toLowerCase();
      if (bg === '' || /^#[0-9a-f]{6}$/.test(bg)) validStrings.push([key, bg]);
    }
  }
  if (typeof raw?.launchGreeting === 'string') validStrings.push(['launchGreeting', cleanGreeting(raw.launchGreeting)]);
  if (typeof raw?.sshBridgeTargets === 'string') validStrings.push(['sshBridgeTargets', cleanSshTargets(raw.sshBridgeTargets)]);
  if (typeof raw?.launchWallpaper === 'string') {
    const wp = raw.launchWallpaper.trim();
    if (wp === 'none' || wp === 'custom' || /^wp-[a-z0-9_-]{1,56}$/i.test(wp)) validStrings.push(['launchWallpaper', wp]);
  }
  const validLists = [];
  if (Array.isArray(raw?.collapsedSettingsSections)) {
    validLists.push(['collapsedSettingsSections', ['appearance', 'session', 'quota', 'usage', 'alert', 'chat', 'launch', 'ssh'].filter(scope => raw.collapsedSettingsSections.includes(scope))]);
  }
  return Object.fromEntries([...validChoices, ...validNumbers, ...validStrings, ...validLists]);
}

export function normalizeSettings(raw = {}) {
  const valid = validateSettings(raw);
  const legacyReqKeys = ['showRequestSpeed', 'showOutput', 'showTtft', 'showTotalTime'];
  const hasLegacyReq = legacyReqKeys.some(key => typeof raw?.[key] === 'boolean');
  const migrated = typeof raw?.showRequestMetrics === 'boolean' ? {}
    : hasLegacyReq ? { showRequestMetrics: legacyReqKeys.some(key => raw?.[key] === true) }
    : typeof raw?.showGenerationDetails === 'boolean' ? { showRequestMetrics: raw.showGenerationDetails } : {};
  const legacyCustomFont = typeof raw?.customFont === 'string' && !('customLatinFont' in valid) && !('customCjkFont' in valid)
    ? { customLatinFont: cleanFontString(raw.customFont) }
    : {};
  // Read old style-only settings once without restoring a selectable preset.
  const legacyStyle = raw?.panelStyle === 'modern' ? { density: 'standard', quotaIndicator: 'bar' } : {};
  const migratedSurfaces = {};
  if (typeof raw?.showUsageSidebar !== 'boolean' && (raw?.showUsageActivity === true || raw?.showModelUsage === true)) {
    migratedSurfaces.showUsageSidebar = true;
  }
  if (typeof raw?.showAlertCapsule !== 'boolean' && raw?.showRequestErrors === false && raw?.showQueueWarnings === false) {
    migratedSurfaces.showAlertCapsule = false;
  }
  const next = { ...DEFAULT_SETTINGS, ...legacyStyle, ...migrated, ...legacyCustomFont, ...migratedSurfaces, ...valid };
  if (next.cacheColdMin <= next.cacheWarnMin) {
    if (next.cacheWarnMin < 999) next.cacheColdMin = next.cacheWarnMin + 1;
    else next.cacheWarnMin = next.cacheColdMin - 1;
  }
  if (next.contextCriticalPct <= next.contextWarnPct) {
    if (next.contextWarnPct < 99) next.contextCriticalPct = next.contextWarnPct + 1;
    else next.contextWarnPct = next.contextCriticalPct - 1;
  }
  if (next.showSpeed === false) next.speedAnimation = false;
  next.collapsedSettingsSections = [...(next.collapsedSettingsSections || [])];
  return next;
}

export function createSettingsStore(filePath = join(homedir(), '.gemini', 'config', 'agy-monitor-zh', 'settings.json')) {
  let cached = { ...DEFAULT_SETTINGS };
  let lastStat = '';
  function read() {
    try {
      const stat = statSync(filePath, { bigint: true });
      const key = `${stat.ino}:${stat.size}:${stat.mtimeNs}`;
      if (key !== lastStat) {
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        cached = normalizeSettings(raw);
        lastStat = key;
      }
    } catch (error) {
      if (error?.code === 'ENOENT' || error instanceof SyntaxError) {
        cached = { ...DEFAULT_SETTINGS };
        lastStat = '';
      }
    }
    return { ...cached, collapsedSettingsSections: [...(cached.collapsedSettingsSections || [])] };
  }
  function update(patch) {
    const current = read();
    const valid = validateSettings(patch);
    if ('cacheColdMin' in valid && !('cacheWarnMin' in valid) && valid.cacheColdMin <= current.cacheWarnMin) {
      valid.cacheWarnMin = Math.max(1, valid.cacheColdMin - 1);
    } else if ('cacheWarnMin' in valid && !('cacheColdMin' in valid) && valid.cacheWarnMin >= current.cacheColdMin) {
      valid.cacheColdMin = Math.min(999, valid.cacheWarnMin + 1);
    }
    if ('contextCriticalPct' in valid && !('contextWarnPct' in valid) && valid.contextCriticalPct <= current.contextWarnPct) {
      valid.contextWarnPct = Math.max(1, valid.contextCriticalPct - 1);
    } else if ('contextWarnPct' in valid && !('contextCriticalPct' in valid) && valid.contextWarnPct >= current.contextCriticalPct) {
      valid.contextCriticalPct = Math.min(99, valid.contextWarnPct + 1);
    }
    if (!('showUsageSidebar' in valid) && (valid.showUsageActivity === true || valid.showModelUsage === true)) {
      valid.showUsageSidebar = true;
    }
    const next = normalizeSettings({ ...current, ...valid });
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
    renameSync(tmp, filePath);
    lastStat = '';
    return read();
  }
  return { read, update };
}
