import { existsSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

export const DEFAULT_AUDIT_THRESHOLDS = Object.freeze({
  // Rule 1: WASTE_CACHE_BUST
  cacheBustPrevHitPct: 70,
  cacheBustMinInputTokens: 4000,
  cacheBustDropToPct: 15,
  cacheBustWasteFactor: 0.9,
  cacheBustTtlSec: 300,

  // Rule 2: WASTE_EAGER_MCP
  mcpRecentTurnsWindow: 10,
  mcpMinSchemaTokens: 1500,

  // Rule 3: WASTE_RULE_INLINE
  ruleInlineMinTokens: 1500,

  // Rule 4: WASTE_BG_AUTOMATION
  automationEstimatedTokensPerTask: 12000,
  creditsRiskEstimatedTokens: 10000,

  // Rule 5: WASTE_AGENT_LOOP
  loopReadRepeatCount: 3,
  loopReadWindowMs: 3 * 60 * 1000,
  loopErrorRepeatCount: 3,
  loopErrorSimilarity: 0.85,
  loopCompactionCount: 2,
  loopCompactionWindowMs: 10 * 60 * 1000,

  // Rule 6: WASTE_DIRTY_CTX
  dirtyFreshInputTokens: 30000,
  dirtyTotalContextTokens: 200000,
  dirtyOutputLines: 500,
  dirtyPathBlacklist: Object.freeze([
    "package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "node_modules",
    ".min.js",
    "dist/",
    "build/"
  ]),

  // Rule 7: WASTE_OVERTHINK
  overthinkMaxPromptChars: 50,
  overthinkMinRatio: 5,
  overthinkMinThinkingTokens: 300
});

const SEVERITY_DEDUCTION = {
  critical: 22,
  high: 14,
  medium: 8
};

const RULE_TITLES = {
  WASTE_CACHE_BUST: "前缀缓存击穿（12.5 倍价差黑洞）",
  WASTE_EAGER_MCP: "MCP 强制预加载空载税",
  WASTE_RULE_INLINE: "Rule 全文内联炸弹",
  WASTE_BG_AUTOMATION: "后台静默偷跑配额 / 付费兜底风险",
  WASTE_AGENT_LOOP: "Agent 死循环 / 异常重试",
  WASTE_DIRTY_CTX: "脏上下文与超长堆栈",
  WASTE_OVERTHINK: "简单任务重度思考 / 模型错配"
};

function mergeThresholds(custom) {
  if (!custom || typeof custom !== "object") return { ...DEFAULT_AUDIT_THRESHOLDS };
  return {
    ...DEFAULT_AUDIT_THRESHOLDS,
    ...custom,
    dirtyPathBlacklist: Array.isArray(custom.dirtyPathBlacklist)
      ? custom.dirtyPathBlacklist
      : DEFAULT_AUDIT_THRESHOLDS.dirtyPathBlacklist
  };
}

function getTurnFreshInput(turn) {
  return Number(turn?.freshInputTokens ?? turn?.inputTokens ?? 0) || 0;
}

function getTurnCacheRead(turn) {
  return Number(turn?.cacheReadTokens ?? 0) || 0;
}

function getTurnTotalInput(turn) {
  if (turn?.totalInputTokens != null) return Number(turn.totalInputTokens) || 0;
  return getTurnFreshInput(turn) + getTurnCacheRead(turn);
}

function getTurnThinking(turn) {
  return Number(turn?.thinkingTokens ?? 0) || 0;
}

function getTurnOutput(turn) {
  if (turn?.outputTokens != null) return Number(turn.outputTokens) || 0;
  const totalOut = Number(turn?.totalOutputTokens ?? 0) || 0;
  return Math.max(0, totalOut - getTurnThinking(turn));
}

function getTurnTotalContext(turn) {
  if (turn?.contextTokens != null && Number(turn.contextTokens) > 0) {
    return Number(turn.contextTokens);
  }
  const totalOut = Number(turn?.totalOutputTokens ?? (getTurnThinking(turn) + getTurnOutput(turn))) || 0;
  return getTurnTotalInput(turn) + totalOut;
}

function getTurnCacheHitPct(turn) {
  if (typeof turn?.cacheHitPct === "number" && Number.isFinite(turn.cacheHitPct)) {
    return turn.cacheHitPct;
  }
  const totalIn = getTurnTotalInput(turn);
  return totalIn > 0 ? (getTurnCacheRead(turn) / totalIn) * 100 : 0;
}

/**
 * Character 3-gram Jaccard similarity for comparing command error outputs.
 */
export function computeTextSimilarity(a, b) {
  const normA = String(a || "").replace(/\s+/g, " ").trim();
  const normB = String(b || "").replace(/\s+/g, " ").trim();
  if (!normA && !normB) return 0;
  if (normA === normB) return 1;
  if (!normA || !normB) return 0;

  const toShingles = (s) => {
    const set = new Set();
    if (s.length < 3) {
      for (const ch of s) set.add(ch);
      return set;
    }
    for (let i = 0; i <= s.length - 3; i++) {
      set.add(s.slice(i, i + 3));
    }
    return set;
  };

  const setA = toShingles(normA);
  const setB = toShingles(normB);
  let intersection = 0;
  for (const gram of setA) {
    if (setB.has(gram)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

// ---------------- Rule 1: WASTE_CACHE_BUST ----------------

function detectCacheBust(turns, compactionEvents, t) {
  const compactionStepsByConv = new Map();
  const addComp = (cid, stepIdx) => {
    const key = String(cid || "");
    if (!compactionStepsByConv.has(key)) compactionStepsByConv.set(key, []);
    compactionStepsByConv.get(key).push({ conversationId: key, stepIndex: stepIdx });
  };
  for (const ce of compactionEvents || []) {
    addComp(ce.conversationId, ce.stepIndex);
  }

  const plannerTurns = [];
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    if (!turn) continue;
    if (turn.isCompaction) {
      addComp(turn.conversationId, turn.stepIndex ?? i);
      continue;
    }
    plannerTurns.push(turn);
  }

  const evidence = [];
  let wastedTokens = 0;

  for (let i = 1; i < plannerTurns.length; i++) {
    const prev = plannerTurns[i - 1];
    const curr = plannerTurns[i];
    if (!prev || !curr) continue;

    // Must be consecutive turns within the same session/conversation
    if (curr.isNewSession === true) continue;
    if ((curr.conversationId || "") !== (prev.conversationId || "")) continue;
    if (curr.postCompaction === true || curr.isCompactionReset === true) continue;

    // Check if a compaction event sits between prev and curr stepIndex
    const cid = String(curr.conversationId || "");
    const cList = compactionStepsByConv.get(cid) || compactionStepsByConv.get("") || [];
    let compactedBetween = false;
    if (typeof prev.stepIndex === "number" && typeof curr.stepIndex === "number") {
      compactedBetween = cList.some(
        (ce) => typeof ce.stepIndex === "number" && ce.stepIndex > prev.stepIndex && ce.stepIndex < curr.stepIndex
      );
    }
    if (compactedBetween) continue;

    const prevHitPct = getTurnCacheHitPct(prev);
    const prevTotalIn = getTurnTotalInput(prev);
    const currHitPct = getTurnCacheHitPct(curr);
    const currFreshIn = getTurnFreshInput(curr);
    const currTotalIn = getTurnTotalInput(curr);

    if (
      prevHitPct >= t.cacheBustPrevHitPct &&
      prevTotalIn >= t.cacheBustMinInputTokens &&
      currTotalIn > 0 &&
      currHitPct < t.cacheBustDropToPct &&
      currFreshIn > 0
    ) {
      const wasted = Math.round(currFreshIn * t.cacheBustWasteFactor);
      wastedTokens += wasted;
      const prevTs = Number(prev.timestampMs || 0);
      const currTs = Number(curr.timestampMs || 0);
      const gapSec = (prevTs > 0 && currTs >= prevTs) ? Math.round((currTs - prevTs) / 1000) : null;
      const cause = (gapSec !== null && gapSec > t.cacheBustTtlSec) ? "ttl_idle_expired" : "prefix_mutated";
      evidence.push({
        stepIndex: curr.stepIndex ?? i,
        turnIndex: curr.turnIndex ?? i + 1,
        prevCacheHitPct: Number(prevHitPct.toFixed(1)),
        currCacheHitPct: Number(currHitPct.toFixed(1)),
        freshInputTokens: currFreshIn,
        wastedTokens: wasted,
        gapSec,
        cause
      });
    }
  }

  if (evidence.length === 0) return null;

  const ttlExpiredCount = evidence.filter((e) => e.cause === "ttl_idle_expired").length;
  const prefixMutatedCount = evidence.length - ttlExpiredCount;
  const ttlMins = Math.max(1, Math.round(t.cacheBustTtlSec / 60));

  let message;
  let suggestion;
  let fixLabel;
  if (prefixMutatedCount === 0 && ttlExpiredCount > 0) {
    message = `检测到 ${ttlExpiredCount} 次长对话空闲超时导致云端缓存过期（相邻间隔 > ${ttlMins} 分钟），命中率骤降至 <${t.cacheBustDropToPct}%，被迫全价重算约 ${wastedTokens.toLocaleString()} tokens。`;
    suggestion = `高上下文会话暂离超过 ${ttlMins} 分钟后云端缓存会自动过期，建议回来后先生成交接摘要再开新对话，避免为整段历史付全价 Fresh。`;
    fixLabel = "复制排障指令交给 AI";
  } else if (ttlExpiredCount > 0 && prefixMutatedCount > 0) {
    message = `检测到 ${evidence.length} 次缓存失效（${prefixMutatedCount} 次为 ${ttlMins} 分钟内疑似前缀变动击穿，${ttlExpiredCount} 次为空闲超时过期），白烧约 ${wastedTokens.toLocaleString()} tokens（12.5 倍价差）。`;
    suggestion = `短间隔击穿请排查 Rules/Hooks/MCP 动态注入或中途切工具；长对话暂离超 ${ttlMins} 分钟回来建议直接用交接摘要开新会话。`;
    fixLabel = "复制排障指令交给 AI";
  } else {
    message = `检测到 ${evidence.length} 次前缀缓存击穿，命中率自 >=${t.cacheBustPrevHitPct}% 骤降至 <${t.cacheBustDropToPct}%，白烧约 ${wastedTokens.toLocaleString()} tokens（12.5 倍价差）。`;
    suggestion = "避免在对话中途动态改动系统提示词、切换工具列表顺序或修改 MCP 定义，保持前缀稳定以维持 Prompt Cache 命中。";
    fixLabel = "复制排障指令交给 AI";
  }

  return {
    ruleId: "WASTE_CACHE_BUST",
    title: RULE_TITLES.WASTE_CACHE_BUST,
    severity: prefixMutatedCount > 0 ? "critical" : "high",
    wastedTokens,
    occurrences: evidence.length,
    message,
    evidence,
    suggestion,
    fixAction: {
      type: "copy_cache_bust_prompt",
      label: fixLabel,
      payload: {
        bustCount: evidence.length,
        ttlExpiredCount,
        prefixMutatedCount,
        wastedTokens,
        sampleTurns: evidence.slice(-5).map((e) => ({
          turnIndex: e.turnIndex,
          prevPct: e.prevCacheHitPct,
          currPct: e.currCacheHitPct,
          fresh: e.freshInputTokens,
          gapSec: e.gapSec,
          cause: e.cause
        }))
      }
    }
  };
}

// ---------------- Rule 2: WASTE_EAGER_MCP ----------------

function normalizeMcpServers(mcpServers) {
  if (!mcpServers) return [];
  if (Array.isArray(mcpServers)) {
    return mcpServers
      .filter((s) => s && typeof s === "object")
      .map((s) => ({
        name: String(s.name || s.id || s.serverName || "unknown-mcp"),
        scopeLabel: String(s.scopeLabel || ""),
        eager: Boolean(s.eager === true),
        disabled: Boolean(s.disabled === true || s.enabled === false),
        schemaTokens: Number(
          s.activeSchemaTokens ?? s.schemaTokens ?? s.totalSchemaTokens ?? s.activeTokens ?? s.totalTokens ?? s.estimatedTokens ?? s.tokens ?? (Number(s.toolCount || s.tools?.length || s.allTools?.length || 0) * 650)
        ) || 0
      }));
  }
  if (typeof mcpServers === "object") {
    return Object.entries(mcpServers).map(([name, s]) => {
      const obj = s && typeof s === "object" ? s : {};
      return {
        name,
        eager: Boolean(obj.eager === true),
        disabled: Boolean(obj.disabled === true || obj.enabled === false),
        schemaTokens: Number(
          obj.activeSchemaTokens ?? obj.schemaTokens ?? obj.totalSchemaTokens ?? obj.activeTokens ?? obj.totalTokens ?? obj.estimatedTokens ?? obj.tokens ?? (Number(obj.toolCount || obj.tools?.length || obj.allTools?.length || 0) * 650)
        ) || 0
      };
    });
  }
  return [];
}

function countMcpCallsInTurns(recentTurns, serverNames) {
  const counts = new Map();
  for (const name of serverNames) counts.set(name, 0);

  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  const normMap = new Map();
  for (const name of serverNames) {
    normMap.set(norm(name), name);
  }

  for (const turn of recentTurns) {
    for (const tc of turn?.toolCalls || []) {
      const toolName = String(tc?.name || "");
      const explicitServer = String(tc?.serverName || tc?.args?.ServerName || tc?.args?.serverName || "").trim();
      if (explicitServer) {
        const matched = normMap.get(norm(explicitServer));
        if (matched) {
          counts.set(matched, (counts.get(matched) || 0) + 1);
          continue;
        }
      }
      if (/^mcp[_:]/i.test(toolName)) {
        const stripped = toolName.replace(/^mcp_+/, "").replace(/^mcp:/i, "");
        const candidateServer = stripped.split(/__|[:/]/)[0];
        const matched = normMap.get(norm(candidateServer)) ||
          serverNames.find((n) => norm(stripped).startsWith(norm(n)));
        if (matched) {
          counts.set(matched, (counts.get(matched) || 0) + 1);
        }
      }
    }
  }
  return counts;
}

function detectEagerMcp(turns, controls, t) {
  const servers = normalizeMcpServers(controls?.mcpServers);
  if (servers.length === 0) return null;

  const recentTurns = turns.slice(-t.mcpRecentTurnsWindow);
  const callCounts = countMcpCallsInTurns(recentTurns, servers.map((s) => s.name));
  const turnMultiplier = Math.max(1, recentTurns.length);

  const evidence = [];
  let wastedTokens = 0;

  for (const srv of servers) {
    if (srv.disabled) continue;
    const recentCalls = callCounts.get(srv.name) || 0;
    const isEager = srv.eager === true;
    const isIdleHeavy = recentCalls === 0 && srv.schemaTokens >= t.mcpMinSchemaTokens;

    if (isEager || isIdleHeavy) {
      const reasons = [];
      if (isEager) reasons.push("eager_enabled");
      if (isIdleHeavy) reasons.push("idle_heavy_schema");
      const estWaste = Math.max(srv.schemaTokens, isEager ? 800 : 0) * turnMultiplier;
      wastedTokens += estWaste;
      evidence.push({
        server: srv.name,
        scopeLabel: srv.scopeLabel || "",
        displayName: srv.scopeLabel ? `${srv.name} (${srv.scopeLabel})` : srv.name,
        eager: isEager,
        recentCalls,
        schemaTokens: srv.schemaTokens,
        reasons,
        suggestion: isEager ? "切回 lazy 按需加载" : "近 10 轮零调用，建议直接关闭该空闲 MCP"
      });
    }
  }

  if (evidence.length === 0) return null;

  const maxSchema = Math.max(...evidence.map((e) => e.schemaTokens));
  const severity = maxSchema >= t.mcpMinSchemaTokens || evidence.length >= 2 ? "high" : "medium";
  const hasAnyEager = evidence.some((e) => e.eager);

  return {
    ruleId: "WASTE_EAGER_MCP",
    title: RULE_TITLES.WASTE_EAGER_MCP,
    severity,
    wastedTokens,
    occurrences: evidence.length,
    message: `发现 ${evidence.length} 个 MCP Server 存在${hasAnyEager ? "预加载/空闲空载" : "连续 10 轮空闲空载"}（${evidence.map((e) => e.displayName).join("、")}），持续占用上下文。`,
    evidence,
    suggestion: hasAnyEager
      ? "将预加载 MCP 切回 lazy，或直接关闭当前任务不用的空闲 Server。"
      : "这些 MCP 近期零调用，点击下方按钮即可写入 disabled: true 停用，新对话或重载后生效。",
    fixAction: {
      type: "mcp_set_lazy",
      label: hasAnyEager ? "一键切回 lazy / 关闭空闲 MCP" : "一键关闭空闲 MCP",
      targetServers: [...new Set(evidence.map((e) => e.server))],
      payload: {
        servers: evidence.map((e) => ({ name: e.server, eager: false, disableSuggested: e.recentCalls === 0 }))
      }
    }
  };
}

// ---------------- Rule 3: WASTE_RULE_INLINE ----------------

function estimateIncludeTokens(inc, rulePath) {
  if (typeof inc.inlineTokens === "number" && Number.isFinite(inc.inlineTokens)) return inc.inlineTokens;
  if (typeof inc.estimatedTokens === "number" && Number.isFinite(inc.estimatedTokens)) return inc.estimatedTokens;
  if (typeof inc.tokens === "number" && Number.isFinite(inc.tokens)) return inc.tokens;
  if (typeof inc.bytes === "number" && Number.isFinite(inc.bytes)) return Math.ceil(inc.bytes / 3.5);

  const rawTarget = String(inc.targetPath || inc.path || "").trim();
  if (rawTarget) {
    const candidates = [rawTarget];
    if (rulePath) candidates.push(resolve(dirname(rulePath), rawTarget));
    for (const c of candidates) {
      try {
        if (existsSync(c)) {
          const st = statSync(c);
          if (st.isFile()) return Math.ceil(st.size / 3.5);
        }
      } catch {}
    }
  }
  return 0;
}

function detectRuleInline(turns, controls, t) {
  const rawRules = Array.isArray(controls?.rules)
    ? controls.rules
    : (controls?.rules && typeof controls.rules === "object" ? Object.values(controls.rules) : []);

  if (rawRules.length === 0) return null;

  const evidence = [];
  let perTurnInlineTokens = 0;

  for (const rule of rawRules) {
    if (!rule || typeof rule !== "object") continue;
    const rulePath = String(rule.path || rule.file || rule.name || "rule.md");
    const fileName = basename(rulePath);

    const candidates = [];
    const rawIncs = [
      ...(Array.isArray(rule.inlineIncludes) ? rule.inlineIncludes : []),
      ...(Array.isArray(rule.inlineBombs) ? rule.inlineBombs : []),
      ...(Array.isArray(rule.inlineRefs) ? rule.inlineRefs : [])
    ];
    for (const inc of rawIncs) {
      if (!inc || typeof inc !== "object") continue;
      const lineNum = Number(inc.line || 1);
      const tPath = String(inc.targetPath || inc.path || "");
      if (candidates.some((c) => c.line === lineNum && c.targetPath === tPath)) continue;
      candidates.push({
        label: String(inc.label || ""),
        targetPath: tPath,
        line: lineNum,
        inlineTokens: estimateIncludeTokens(inc, rulePath)
      });
    }

    if (typeof rule.content === "string" && rule.content.includes("@[")) {
      const lines = rule.content.split(/\r?\n/);
      const re = /@\[([^\]]+)\]\(([^)]+)\)/g;
      for (let idx = 0; idx < lines.length; idx++) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(lines[idx])) !== null) {
          const lineNum = idx + 1;
          const alreadyListed = candidates.some((c) => c.line === lineNum && c.targetPath === m[2]);
          if (alreadyListed) continue;
          candidates.push({
            label: m[1],
            targetPath: m[2],
            line: lineNum,
            inlineTokens: estimateIncludeTokens({ targetPath: m[2] }, rulePath)
          });
        }
      }
    }

    for (const c of candidates) {
      if (c.inlineTokens >= t.ruleInlineMinTokens) {
        const downgradeTo = `@${basename(c.targetPath || c.label || "file")}`;
        perTurnInlineTokens += c.inlineTokens;
        evidence.push({
          file: fileName,
          filePath: rulePath,
          line: c.line,
          location: `${fileName}:${c.line}`,
          label: c.label,
          targetPath: c.targetPath,
          inlineTokens: c.inlineTokens,
          downgradeSuggestion: `将 @[${c.label}](${c.targetPath}) 降级为按需引用 ${downgradeTo}`
        });
      }
    }
  }

  if (evidence.length === 0) return null;

  const turnMultiplier = Math.max(1, turns.length || 1);
  const wastedTokens = perTurnInlineTokens * turnMultiplier;

  return {
    ruleId: "WASTE_RULE_INLINE",
    title: RULE_TITLES.WASTE_RULE_INLINE,
    severity: "high",
    wastedTokens,
    occurrences: evidence.length,
    message: `检测到 ${evidence.length} 处 Rule 全文内联膨胀（${evidence.map((e) => e.location).join(", ")}），每轮固定注入约 ${perTurnInlineTokens.toLocaleString()} tokens。`,
    evidence,
    suggestion: "将重型 @[label](path) 全文内联降级为 @filename 按需提及，仅在需要时由模型主动读取。",
    fixAction: {
      type: "downgrade_rule_inline",
      label: "降级为按需 @filename 引用",
      targets: evidence.map((e) => ({
        filePath: e.filePath,
        line: e.line,
        from: `@[${e.label}](${e.targetPath})`,
        to: `@${basename(e.targetPath || e.label || "file")}`
      }))
    }
  };
}

// ---------------- Rule 4: WASTE_BG_AUTOMATION ----------------

function detectBgAutomation(snapshot, controls, quota, t) {
  const automations = snapshot?.automations || controls?.automations || {};
  const credits = snapshot?.creditsStatus || controls?.creditsStatus || {};

  const activeItems = Array.isArray(automations.items)
    ? automations.items.filter((it) => it && it.enabled !== false)
    : [];
  const activeCount = Math.max(Number(automations.activeCount || 0), activeItems.length);
  const hasTranscriptSched = Boolean(automations.transcriptScheduledDetected);
  const hasActiveAutomation = activeCount > 0 || hasTranscriptSched;

  const useAiCredits = credits.useAiCredits === true;
  const useG1Credits = credits.useG1Credits === true;
  const hasCreditsFallback = useAiCredits || useG1Credits;

  if (!hasActiveAutomation && !hasCreditsFallback) return null;

  const evidence = [];
  if (hasActiveAutomation) {
    evidence.push({
      kind: "active_automation",
      activeCount: activeCount || 1,
      transcriptScheduledDetected: hasTranscriptSched,
      tasks: activeItems.map((it) => ({ id: it.id, name: it.name, schedule: it.schedule }))
    });
  }
  if (useAiCredits) {
    evidence.push({ kind: "paid_fallback", setting: "userSettings.useAiCredits", value: true });
  }
  if (useG1Credits) {
    evidence.push({ kind: "paid_fallback", setting: "antigravity-cli.useG1Credits", value: true });
  }

  const rem5h = quota?.activePool?.window5h?.remainingPct;
  const remWeekly = quota?.activePool?.windowWeekly?.remainingPct;
  const lowQuota = (typeof rem5h === "number" && rem5h <= 20) || (typeof remWeekly === "number" && remWeekly <= 20);

  const severity = (hasActiveAutomation && hasCreditsFallback) || (hasCreditsFallback && lowQuota)
    ? "critical"
    : "high";

  const wastedTokens =
    (Math.max(activeCount, hasTranscriptSched ? 1 : 0) * t.automationEstimatedTokensPerTask) +
    (hasCreditsFallback ? t.creditsRiskEstimatedTokens : 0);

  const parts = [];
  if (hasActiveAutomation) parts.push(`活跃定时任务 ${Math.max(activeCount, 1)} 项`);
  if (useAiCredits) parts.push("useAiCredits=true 付费兜底已开启");
  if (useG1Credits) parts.push("useG1Credits=true CLI 付费兜底已开启");

  return {
    ruleId: "WASTE_BG_AUTOMATION",
    title: RULE_TITLES.WASTE_BG_AUTOMATION,
    severity,
    wastedTokens,
    occurrences: evidence.length,
    message: `存在后台静默配额偷跑与超额扣费风险：${parts.join("；")}。`,
    evidence,
    suggestion: "建议暂停闲置 /automation 定时任务，并锁定 useAiCredits / useG1Credits 付费兜底开关以防额度耗尽后自动扣费。",
    fixAction: {
      type: "lock_credits_fallback",
      label: "一键锁定付费兜底开关",
      payload: {
        useAiCredits: false,
        useG1Credits: false
      }
    }
  };
}

// ---------------- Rule 5: WASTE_AGENT_LOOP ----------------

function isReadFileTool(name) {
  const n = String(name || "").toLowerCase();
  return n === "read_file" || n === "view_file" || n === "readfile";
}

function isCommandTool(name) {
  const n = String(name || "").toLowerCase();
  return n === "run_command" || n === "execute_command" || n === "bash" || n === "shell";
}

function unwrapQuotedStr(val) {
  let s = String(val ?? "").trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      const parsed = JSON.parse(s);
      if (typeof parsed === "string") s = parsed.trim();
    } catch {
      s = s.slice(1, -1).trim();
    }
  }
  return s;
}

function extractReadRange(args) {
  const a = args && typeof args === "object" ? args : {};
  const startLine = Number(a.StartLine ?? a.startLine ?? a.start_line ?? 0) || 0;
  const endLine = Number(a.EndLine ?? a.endLine ?? a.end_line ?? 0) || 0;
  const byteOffset = Number(a.ByteOffset ?? a.byteOffset ?? a.byte_offset ?? 0) || 0;
  const isFull = startLine <= 0 && endLine <= 0 && byteOffset <= 0;
  const effectiveStart = startLine > 0 ? startLine : 1;
  const effectiveEnd = endLine > 0 ? endLine : (startLine > 0 ? startLine + 800 : Infinity);
  return { isFull, startLine: effectiveStart, endLine: effectiveEnd, byteOffset };
}

function rangesOverlap(a, b) {
  if (a.isFull || b.isFull) return true;
  if (a.byteOffset !== b.byteOffset) return false;
  return Math.min(a.endLine, b.endLine) >= Math.max(a.startLine, b.startLine);
}

function detectAgentLoop(turns, compactionEvents, t) {
  const evidence = [];
  let wastedTokens = 0;

  // 5a: Repeated redundant read_file on same path (full-file or overlapping line ranges) >= 3 times within 3 minutes.
  // Disjoint paginated reads (e.g. lines 1-200, 500-600, 900-1000) are normal large-file inspection, NOT loops.
  const readsByConvPath = new Map();
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    const convId = String(turn?.conversationId || "");
    const ts = Number(turn?.timestampMs || 0);
    for (const tc of turn?.toolCalls || []) {
      if (!isReadFileTool(tc?.name)) continue;
      const fp = unwrapQuotedStr(
        tc.filePath || tc.args?.Path || tc.args?.path || tc.args?.file_path || tc.args?.filePath || tc.args?.TargetFile || ""
      );
      if (!fp) continue;
      const key = `${convId}\0${fp}`;
      if (!readsByConvPath.has(key)) readsByConvPath.set(key, []);
      readsByConvPath.get(key).push({
        filePath: fp,
        range: extractReadRange(tc.args),
        ts,
        turnIdx: i,
        stepIndex: turn.stepIndex ?? i,
        turnTokens: getTurnFreshInput(turn) + getTurnOutput(turn) + getTurnThinking(turn)
      });
    }
  }

  for (const [, list] of readsByConvPath) {
    if (list.length < t.loopReadRepeatCount) continue;
    let start = 0;
    for (let end = 0; end < list.length; end++) {
      const endTs = list[end].ts;
      while (start < end) {
        const startTs = list[start].ts;
        if (endTs > 0 && startTs > 0) {
          if (endTs - startTs > t.loopReadWindowMs) {
            start += 1;
            continue;
          }
        } else if (list[end].turnIdx - list[start].turnIdx > t.loopReadRepeatCount + 3) {
          start += 1;
          continue;
        }
        break;
      }
      const windowSlice = list.slice(start, end + 1);
      if (windowSlice.length < t.loopReadRepeatCount) continue;
      const anchor = windowSlice[windowSlice.length - 1];
      const overlapping = windowSlice.filter((item) => rangesOverlap(item.range, anchor.range));
      if (overlapping.length >= t.loopReadRepeatCount) {
        const spanMs = overlapping[overlapping.length - 1].ts > 0 && overlapping[0].ts > 0
          ? overlapping[overlapping.length - 1].ts - overlapping[0].ts
          : 0;
        const repeatWaste = overlapping.slice(1).reduce((s, r) => s + Math.max(400, Math.round(r.turnTokens * 0.5)), 0);
        wastedTokens += repeatWaste;
        evidence.push({
          kind: "repeated_read_file",
          filePath: overlapping[0].filePath,
          count: overlapping.length,
          spanMs,
          stepIndices: overlapping.map((s) => s.stepIndex)
        });
        break;
      }
    }
  }

  // 5b: Consecutive identical failing commands >= 3 with > 85% output similarity
  const turnsByConv = new Map();
  for (let i = 0; i < turns.length; i++) {
    const cid = String(turns[i]?.conversationId || "");
    if (!turnsByConv.has(cid)) turnsByConv.set(cid, []);
    turnsByConv.get(cid).push({ turn: turns[i], idx: i });
  }

  for (const [, convTurns] of turnsByConv) {
    let streak = [];
    for (const { turn, idx } of convTurns) {
      const cmdCalls = (turn?.toolCalls || []).filter((tc) => isCommandTool(tc?.name));
      if (cmdCalls.length === 0) {
        streak = [];
        continue;
      }

      const turnErrOutput = String(
        turn.errorText ||
        (Array.isArray(turn.errorTexts) && turn.errorTexts[0]) ||
        (Array.isArray(turn.toolOutputs) ? turn.toolOutputs.map((o) => o.text || "").join("\n") : "") ||
        ""
      ).trim();

      const hasErr = Boolean(
        turn.hasError ||
        turn.errorText ||
        (Array.isArray(turn.toolOutputs) && turn.toolOutputs.some((o) => o.hasError))
      );

      for (const tc of cmdCalls) {
        const cmd = unwrapQuotedStr(tc.command || tc.args?.CommandLine || tc.args?.command || tc.args?.cmd || "");
        if (!cmd || !hasErr || !turnErrOutput) {
          streak = [];
          continue;
        }
        if (streak.length === 0) {
          streak.push({ cmd, output: turnErrOutput, stepIndex: turn.stepIndex ?? idx, turn });
        } else {
          const prev = streak[streak.length - 1];
          const sim = computeTextSimilarity(prev.output, turnErrOutput);
          if (prev.cmd === cmd && sim > t.loopErrorSimilarity) {
            streak.push({ cmd, output: turnErrOutput, sim, stepIndex: turn.stepIndex ?? idx, turn });
          } else {
            streak = [{ cmd, output: turnErrOutput, stepIndex: turn.stepIndex ?? idx, turn }];
          }
        }

        if (streak.length >= t.loopErrorRepeatCount) {
          const wasted = streak.slice(1).reduce(
            (s, item) => s + Math.max(600, getTurnFreshInput(item.turn) + getTurnOutput(item.turn)),
            0
          );
          wastedTokens += wasted;
          evidence.push({
            kind: "repeated_error_command",
            command: cmd.slice(0, 140),
            count: streak.length,
            minSimilarity: Number(Math.min(...streak.slice(1).map((x) => x.sim)).toFixed(3)),
            stepIndices: streak.map((s) => s.stepIndex)
          });
          streak = [];
        }
      }
    }
  }

  // 5c: >= 2 hidden auto-compactions within 10 minutes
  const allCompactions = [];
  const seenComp = new Set();
  const pushComp = (ce) => {
    const key = `${ce.conversationId || ""}:${ce.stepIndex ?? ""}:${ce.timestampMs ?? 0}`;
    if (seenComp.has(key)) return;
    seenComp.add(key);
    allCompactions.push(ce);
  };
  for (const ce of compactionEvents || []) pushComp(ce);
  for (let i = 0; i < turns.length; i++) {
    if (turns[i]?.isCompaction) {
      pushComp({
        conversationId: turns[i].conversationId || "",
        stepIndex: turns[i].stepIndex ?? i,
        timestampMs: Number(turns[i].timestampMs || 0)
      });
    }
  }

  const compByConv = new Map();
  for (const ce of allCompactions) {
    const cid = String(ce.conversationId || "");
    if (!compByConv.has(cid)) compByConv.set(cid, []);
    compByConv.get(cid).push(ce);
  }
  for (const [, list] of compByConv) {
    list.sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0));
    let start = 0;
    for (let end = 0; end < list.length; end++) {
      const endTs = Number(list[end].timestampMs || 0);
      while (start < end) {
        const startTs = Number(list[start].timestampMs || 0);
        if (endTs > 0 && startTs > 0 && endTs - startTs > t.loopCompactionWindowMs) {
          start += 1;
          continue;
        }
        break;
      }
      if (end - start + 1 >= t.loopCompactionCount) {
        const slice = list.slice(start, end + 1);
        const spanMs = slice[slice.length - 1].timestampMs > 0 && slice[0].timestampMs > 0
          ? slice[slice.length - 1].timestampMs - slice[0].timestampMs
          : 0;
        if (slice[slice.length - 1].timestampMs > 0 && slice[0].timestampMs > 0 && spanMs <= t.loopCompactionWindowMs) {
          wastedTokens += 8000 * (slice.length - 1);
          evidence.push({
            kind: "rapid_compaction",
            count: slice.length,
            spanMs,
            stepIndices: slice.map((s) => s.stepIndex)
          });
          break;
        }
      }
    }
  }

  if (evidence.length === 0) return null;

  return {
    ruleId: "WASTE_AGENT_LOOP",
    title: RULE_TITLES.WASTE_AGENT_LOOP,
    severity: "critical",
    wastedTokens,
    occurrences: evidence.length,
    message: `检测到 ${evidence.length} 处 Agent 死循环/异常重试信号（重复读文件、相同报错命令重试或高频自动 Compaction）。`,
    evidence,
    suggestion: "建议立即中断当前死循环步骤，补充明确排查线索或开启新会话拆分任务。",
    fixAction: {
      type: "copy_loop_escape_handoff",
      label: "生成避坑交接摘要",
      payload: {
        loopCount: evidence.length,
        wastedTokens,
        repeatedFiles: [...new Set(
          evidence.filter((e) => e.kind === "repeated_read_file" && e.filePath).map((e) => basename(e.filePath))
        )].slice(0, 6),
        repeatedCommands: [...new Set(
          evidence.filter((e) => e.kind === "repeated_error_command" && e.command).map((e) => String(e.command).slice(0, 80))
        )].slice(0, 4),
        compactionEvents: evidence.filter((e) => e.kind === "rapid_compaction").length
      }
    }
  };
}

// ---------------- Rule 6: WASTE_DIRTY_CTX ----------------

function matchBlacklist(str, blacklist) {
  if (!str || typeof str !== "string") return null;
  for (const item of blacklist) {
    const token = String(item || "").trim();
    if (!token) continue;
    if (token.endsWith("/")) {
      const dirName = token.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(?:^|[\\/\\\\\\s"'\`])${dirName}(?:[\\/\\\\]|$)`, "i");
      if (re.test(str)) return token;
    } else if (token.startsWith(".")) {
      const ext = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`${ext}(?:$|[\\s"'\`,;:])`, "i");
      if (re.test(str)) return token;
    } else {
      const esc = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(?:^|[\\/\\\\\\s"'\`])${esc}(?:$|[\\/\\\\\\s"'\`,;:])`, "i");
      if (re.test(str)) return token;
    }
  }
  return null;
}

function collectArgStrings(args) {
  const out = [];
  const visit = (val) => {
    if (typeof val === "string") {
      out.push(val);
    } else if (Array.isArray(val)) {
      for (const it of val) visit(it);
    } else if (val && typeof val === "object") {
      for (const v of Object.values(val)) visit(v);
    }
  };
  visit(args);
  return out;
}

function detectDirtyContext(turns, t) {
  const evidence = [];
  let wastedTokens = 0;

  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    if (!turn) continue;
    const stepIndex = turn.stepIndex ?? i;
    const freshIn = getTurnFreshInput(turn);
    const totalCtx = getTurnTotalContext(turn);
    const reasons = [];

    if (freshIn > t.dirtyFreshInputTokens) {
      reasons.push(`fresh_input>${t.dirtyFreshInputTokens}`);
      wastedTokens += Math.round((freshIn - t.dirtyFreshInputTokens) * 0.6);
    }

    if (totalCtx >= t.dirtyTotalContextTokens || turn.exceeds200kTokens === true || turn.exceeds_200k_tokens === true) {
      reasons.push(`context>=${t.dirtyTotalContextTokens}`);
      if (freshIn <= t.dirtyFreshInputTokens) {
        wastedTokens += Math.round(totalCtx * 0.15);
      }
    }

    const blacklistHits = [];
    for (const tc of turn.toolCalls || []) {
      const strs = collectArgStrings(tc?.args || {});
      if (tc?.filePath) strs.push(tc.filePath);
      if (tc?.command) strs.push(tc.command);
      for (const s of strs) {
        const hit = matchBlacklist(s, t.dirtyPathBlacklist);
        if (hit && !blacklistHits.includes(hit)) {
          blacklistHits.push(hit);
        }
      }
    }
    if (blacklistHits.length > 0) {
      reasons.push(`blacklist:${blacklistHits.join(",")}`);
      wastedTokens += blacklistHits.length * 4000;
    }

    const maxLines = Math.max(
      Number(turn.maxToolOutputLines || 0),
      Number(turn.toolOutputLines || 0),
      ...(Array.isArray(turn.toolOutputs) ? turn.toolOutputs.map((o) => Number(o?.lineCount || 0)) : [0])
    );
    if (maxLines > t.dirtyOutputLines) {
      reasons.push(`output_lines>${t.dirtyOutputLines}`);
      wastedTokens += Math.round((maxLines - t.dirtyOutputLines) * 12);
    }

    if (reasons.length > 0) {
      evidence.push({
        stepIndex,
        freshInputTokens: freshIn,
        contextTokens: totalCtx,
        maxOutputLines: maxLines,
        blacklistHits,
        reasons
      });
    }
  }

  if (evidence.length === 0) return null;

  return {
    ruleId: "WASTE_DIRTY_CTX",
    title: RULE_TITLES.WASTE_DIRTY_CTX,
    severity: "high",
    wastedTokens,
    occurrences: evidence.length,
    message: `检测到 ${evidence.length} 轮脏上下文或超长堆栈注入（单轮 Fresh > 30K / 总上下文 >= 200K / 命中 lockfile 或构建产物目录 / 输出 > 500 行）。`,
    evidence,
    suggestion: "配置 .antigravityignore 屏蔽 node_modules、dist、build、*.min.js 与 lockfile，并对终端日志做 tail/grep 截断。",
    fixAction: {
      type: "generate_antigravityignore",
      label: "一键生成 .antigravityignore",
      payload: {
        entries: ["node_modules/", "dist/", "build/", "*.min.js", "package-lock.json", "yarn.lock", "pnpm-lock.yaml"]
      }
    }
  };
}

// ---------------- Rule 7: WASTE_OVERTHINK ----------------

function detectOverthink(turns, t) {
  const evidence = [];
  let wastedTokens = 0;

  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    if (!turn) continue;

    const promptChars = turn.userPromptChars;
    if (promptChars === null || promptChars === undefined) continue;
    const nChars = Number(promptChars);
    if (!Number.isFinite(nChars) || nChars <= 0 || nChars >= t.overthinkMaxPromptChars) continue;

    const thinking = getTurnThinking(turn);
    const output = getTurnOutput(turn);

    if (thinking >= t.overthinkMinThinkingTokens && thinking > output * t.overthinkMinRatio) {
      const wasted = Math.max(0, thinking - Math.max(100, output * 2));
      wastedTokens += wasted;
      evidence.push({
        stepIndex: turn.stepIndex ?? i,
        userPromptChars: nChars,
        thinkingTokens: thinking,
        outputTokens: output,
        ratio: output > 0 ? Number((thinking / output).toFixed(1)) : Infinity,
        wastedTokens: wasted
      });
    }
  }

  if (evidence.length === 0) return null;

  return {
    ruleId: "WASTE_OVERTHINK",
    title: RULE_TITLES.WASTE_OVERTHINK,
    severity: "medium",
    wastedTokens,
    occurrences: evidence.length,
    message: `发现 ${evidence.length} 次简单提问触发重度思考（输入 < ${t.overthinkMaxPromptChars} 字而思考链超出正文 ${t.overthinkMinRatio} 倍以上）。`,
    evidence,
    suggestion: "对简单问答/短指令任务，建议将 Gemini 思考深度滑块调至省流档位（Low/Minimal）或切换轻量模型。",
    fixAction: {
      type: "set_thinking_level",
      label: "联动 Gemini 思考深度滑块自动省流档位",
      payload: {
        recommendedEffort: "low"
      }
    }
  };
}

// ---------------- Health Score & Hakimi Alert ----------------

function computeGrade(score) {
  if (score >= 85) return "优";
  if (score >= 65) return "良";
  if (score >= 40) return "警";
  return "危";
}

function buildHakimiAlert(findings) {
  const criticalTriggerIds = ["WASTE_CACHE_BUST", "WASTE_AGENT_LOOP", "WASTE_BG_AUTOMATION"];
  const hit = findings.filter((f) => criticalTriggerIds.includes(f.ruleId));
  if (hit.length === 0) {
    return {
      shouldAlert: false,
      level: "calm",
      rules: [],
      message: ""
    };
  }

  const ruleIds = hit.map((f) => f.ruleId);
  const snippets = [];
  if (ruleIds.includes("WASTE_CACHE_BUST")) {
    snippets.push("前缀缓存被击穿了喵！Fresh 输入贵 12.5 倍，快把变动内容挪到消息末尾");
  }
  if (ruleIds.includes("WASTE_AGENT_LOOP")) {
    snippets.push("Agent 正在原地打转空烧额度！建议立刻暂停并换个切入点");
  }
  if (ruleIds.includes("WASTE_BG_AUTOMATION")) {
    snippets.push("后台定时任务或付费兜底开关正在亮红灯，小心额度偷偷跑光");
  }

  return {
    shouldAlert: true,
    level: "alert",
    rules: ruleIds,
    message: `哈基米警报拉响：${snippets.join("；")}！`
  };
}

/**
 * Run all 7 red-light waste audit rules on a conversation snapshot, controls config, and quota state.
 */
export function runWasteAudit({
  snapshot = {},
  controls = {},
  quota = {},
  thresholds = {}
} = {}) {
  const t = mergeThresholds(thresholds);
  const turns = Array.isArray(snapshot?.turns) ? snapshot.turns : [];
  const compactionEvents = Array.isArray(snapshot?.compactionEvents) ? snapshot.compactionEvents : [];

  const detectors = [
    ["WASTE_CACHE_BUST", () => detectCacheBust(turns, compactionEvents, t)],
    ["WASTE_EAGER_MCP", () => detectEagerMcp(turns, controls, t)],
    ["WASTE_RULE_INLINE", () => detectRuleInline(turns, controls, t)],
    ["WASTE_BG_AUTOMATION", () => detectBgAutomation(snapshot, controls, quota, t)],
    ["WASTE_AGENT_LOOP", () => detectAgentLoop(turns, compactionEvents, t)],
    ["WASTE_DIRTY_CTX", () => detectDirtyContext(turns, t)],
    ["WASTE_OVERTHINK", () => detectOverthink(turns, t)]
  ];

  const findings = [];
  const rulesSummary = {};

  for (const [ruleId, run] of detectors) {
    const res = run();
    if (res) {
      findings.push(res);
      rulesSummary[ruleId] = {
        ruleId,
        title: res.title,
        triggered: true,
        severity: res.severity,
        wastedTokens: res.wastedTokens,
        occurrences: res.occurrences
      };
    } else {
      rulesSummary[ruleId] = {
        ruleId,
        title: RULE_TITLES[ruleId],
        triggered: false,
        severity: "none",
        wastedTokens: 0,
        occurrences: 0
      };
    }
  }

  const totalWastedTokens = findings.reduce((sum, f) => sum + (Number(f.wastedTokens) || 0), 0);
  const totalSessionTokens = Number(snapshot?.totals?.totalTokens || 0) ||
    turns.reduce((sum, turn) => sum + getTurnTotalInput(turn) + getTurnThinking(turn) + getTurnOutput(turn), 0);

  let deduction = 0;
  for (const f of findings) {
    deduction += SEVERITY_DEDUCTION[f.severity] || 8;
  }

  const wasteRatio = totalSessionTokens > 0
    ? Math.min(1, totalWastedTokens / totalSessionTokens)
    : (totalWastedTokens > 0 ? Math.min(1, totalWastedTokens / 100000) : 0);

  if (findings.length > 0) {
    deduction += Math.round(wasteRatio * 18);
  }

  const healthScore = Math.max(0, Math.min(100, Math.round(100 - deduction)));
  const grade = computeGrade(healthScore);
  const hakimiAlert = buildHakimiAlert(findings);

  return {
    healthScore,
    grade,
    totalWastedTokens,
    wasteRatioPct: Number((wasteRatio * 100).toFixed(1)),
    triggeredCount: findings.length,
    rulesSummary,
    findings,
    hakimiAlert,
    thresholds: t
  };
}
