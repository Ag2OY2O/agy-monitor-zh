import { homedir } from 'node:os';
import { createPlatformAdapter } from './adapters/platformAdapter.mjs';
import { collectAuditSnapshot } from './audit/sqliteReader.mjs';
import { normalizeTokenBreakdown } from './audit/tokenNormalizer.mjs';
import { runWasteAudit } from './audit/wasteDetector.mjs';
import {
  generateAntigravityIgnore,
  getCreditsLockStatus,
  setCreditsLock,
} from './toolbox/tokenToolbox.mjs';

const HOME = homedir();

function createAdapter(workspaceDir = '') {
  return createPlatformAdapter('antigravity', {
    homeDir: HOME,
    workspaceDir: workspaceDir || undefined,
  });
}

export async function getPulseOverview({ workspaceDir = '', conversationId = '' } = {}) {
  const adapter = createAdapter(workspaceDir);
  const snapshot = collectAuditSnapshot({
    homeDir: HOME,
    conversationId: conversationId && conversationId !== 'auto' ? conversationId : undefined,
    workspaceDir: workspaceDir || undefined,
  });
  const tokenBreakdown = normalizeTokenBreakdown(snapshot?.totals || {});
  const audit = runWasteAudit({
    snapshot,
    adapter,
    workspaceDir: workspaceDir || undefined,
  });
  const creditsLock = getCreditsLockStatus({ homeDir: HOME });

  return {
    ok: true,
    workspaceDir: workspaceDir || '',
    tokenBreakdown,
    audit,
    creditsLock,
  };
}

export async function getPulseSwitches({ workspaceDir = '' } = {}) {
  const adapter = createAdapter(workspaceDir);
  const cfg = adapter.readConfig ? adapter.readConfig() : {};
  return {
    ok: true,
    mcpServers: cfg.mcpServers || [],
    rules: cfg.rules || [],
    plugins: cfg.plugins || [],
    skills: cfg.skills || [],
  };
}

export async function applyPulseSwitch(payload = {}) {
  const adapter = createAdapter(payload.workspaceDir || '');
  const { action, target, value } = payload;

  if (action === 'toggleMcpServer' && target && adapter.setMcpServerDisabled) {
    return { ok: true, result: adapter.setMcpServerDisabled(target, Boolean(value)) };
  }
  if (action === 'setMcpToolMode' && target && adapter.setMcpServerLoadMode) {
    return { ok: true, result: adapter.setMcpServerLoadMode(target, value === 'lazy' ? 'lazy' : 'eager') };
  }
  if (action === 'toggleRule' && target && adapter.setRuleEnabled) {
    return { ok: true, result: adapter.setRuleEnabled(target, Boolean(value)) };
  }
  if (action === 'togglePlugin' && target && adapter.setPluginEnabled) {
    return { ok: true, result: adapter.setPluginEnabled(target, Boolean(value)) };
  }
  return { ok: false, error: 'unsupported_switch_action' };
}

export async function runPulseToolbox(payload = {}) {
  const { action, workspaceDir = '', enabled } = payload;
  if (action === 'previewIgnore') {
    return { ok: true, preview: generateAntigravityIgnore({ workspaceDir, previewOnly: true }) };
  }
  if (action === 'mergeIgnore') {
    return { ok: true, result: generateAntigravityIgnore({ workspaceDir, previewOnly: false }) };
  }
  if (action === 'setCreditsLock') {
    return { ok: true, status: setCreditsLock({ homeDir: HOME, enabled: Boolean(enabled) }) };
  }
  return { ok: false, error: 'unsupported_toolbox_action' };
}
