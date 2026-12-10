import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, parse, resolve } from "node:path";

let platformEstimateMixedTokens = null;
try {
  const adapterMod = await import("../adapters/platformAdapter.mjs");
  if (typeof adapterMod?.estimateMixedTokens === "function") {
    platformEstimateMixedTokens = adapterMod.estimateMixedTokens;
  }
} catch {
  // Parallel adapter module may not be present yet during isolated checks; fallback stays active.
}

function estimateTokens(text) {
  const s = String(text || "");
  if (!s) return 0;
  if (platformEstimateMixedTokens) {
    try {
      const n = Number(platformEstimateMixedTokens(s));
      if (Number.isFinite(n) && n >= 0) return n;
    } catch {}
  }
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x30ff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++;
    }
  }
  const other = s.length - cjk;
  return Math.max(1, Math.round(cjk * 1.4 + other / 4));
}

export const DEFAULT_IGNORE_GROUPS = [
  {
    group: "锁文件（避免无意义全量读取）",
    patterns: [
      "package-lock.json",
      "yarn.lock",
      "pnpm-lock.yaml",
      "bun.lockb",
      "Cargo.lock",
      "poetry.lock"
    ]
  },
  {
    group: "依赖与构建产物（高 Token 黑洞目录）",
    patterns: [
      "node_modules/",
      "dist/",
      "build/",
      ".next/",
      ".nuxt/",
      "out/",
      "coverage/",
      "__pycache__/",
      ".venv/",
      "target/"
    ]
  },
  {
    group: "压缩文件与源码映射",
    patterns: [
      "*.min.js",
      "*.min.css",
      "*.map",
      "*.bundle.js"
    ]
  },
  {
    group: "版本控制与系统元数据",
    patterns: [
      ".git/",
      ".DS_Store",
      "Thumbs.db"
    ]
  },
  {
    group: "大体积媒体与归档文件",
    patterns: [
      "*.mp4",
      "*.mov",
      "*.avi",
      "*.mkv",
      "*.wav",
      "*.flac",
      "*.zip",
      "*.tar.gz",
      "*.dmg",
      "*.iso",
      "*.psd",
      "*.ai"
    ]
  }
];

export const DEFAULT_IGNORE_PATTERNS = [
  "# ============================================================================",
  "# Antigravity Studio Kit · 智能省流黑洞规则 (.antigravityignore)",
  "# 阻止 Agent 索引或误读依赖目录、锁文件、构建产物及大体积二进制文件",
  "# ============================================================================",
  "",
  ...DEFAULT_IGNORE_GROUPS.flatMap((g) => [`# ${g.group}`, ...g.patterns, ""])
].join("\n").trimEnd() + "\n";

function normalizeIgnoreRule(line) {
  return String(line || "").trim();
}

function parseIgnoreRuleSet(content) {
  const rules = new Set();
  for (const rawLine of String(content || "").split(/\r?\n/)) {
    const trimmed = normalizeIgnoreRule(rawLine);
    if (!trimmed || trimmed.startsWith("#")) continue;
    rules.add(trimmed);
  }
  return rules;
}

export function generateAntigravityIgnore({ workspaceDir, previewOnly = false, extraPatterns = [] } = {}) {
  const rawDir = String(workspaceDir || "").trim();
  if (!rawDir) {
    return { ok: false, error: "missing_workspace_dir", message: "未提供有效的工作区目录" };
  }

  const resolvedDir = resolve(rawDir);
  let st;
  try {
    st = statSync(resolvedDir);
  } catch {
    return { ok: false, error: "workspace_not_found", message: `工作区目录不存在：${resolvedDir}` };
  }
  if (!st.isDirectory()) {
    return { ok: false, error: "workspace_not_directory", message: `目标路径不是目录：${resolvedDir}` };
  }
  if (parse(resolvedDir).root === resolvedDir) {
    return { ok: false, error: "root_workspace_refused", message: "出于安全考虑，拒绝在磁盘根目录生成 .antigravityignore" };
  }

  const filePath = join(resolvedDir, ".antigravityignore");
  const backupPath = join(resolvedDir, ".antigravityignore.bak");
  const existed = existsSync(filePath);
  const existingContent = existed ? readFileSync(filePath, "utf8") : "";
  const existingRuleSet = parseIgnoreRuleSet(existingContent);

  const normalizedExtras = [];
  const seenExtras = new Set();
  for (const p of Array.isArray(extraPatterns) ? extraPatterns : []) {
    const clean = normalizeIgnoreRule(p);
    if (!clean || clean.startsWith("#") || seenExtras.has(clean)) continue;
    seenExtras.add(clean);
    normalizedExtras.push(clean);
  }

  const addedPatterns = [];
  const appendGroups = [];

  for (const grp of DEFAULT_IGNORE_GROUPS) {
    const missing = [];
    for (const pat of grp.patterns) {
      if (!existingRuleSet.has(pat)) {
        missing.push(pat);
        addedPatterns.push(pat);
        existingRuleSet.add(pat);
      }
    }
    if (missing.length > 0) {
      appendGroups.push({ group: grp.group, patterns: missing });
    }
  }

  const extraMissing = [];
  for (const pat of normalizedExtras) {
    if (!existingRuleSet.has(pat)) {
      extraMissing.push(pat);
      addedPatterns.push(pat);
      existingRuleSet.add(pat);
    }
  }
  if (extraMissing.length > 0) {
    appendGroups.push({ group: "自定义补充黑洞规则", patterns: extraMissing });
  }

  let nextContent = existingContent;
  let appendedSnippet = "";
  if (!existed) {
    nextContent = DEFAULT_IGNORE_PATTERNS;
    if (extraMissing.length > 0) {
      nextContent = nextContent.trimEnd() + "\n\n# 自定义补充黑洞规则\n" + extraMissing.join("\n") + "\n";
    }
    appendedSnippet = nextContent;
  } else if (appendGroups.length > 0) {
    const blockLines = [
      "",
      "# --- Antigravity Studio Kit 智能省流补充规则 ---",
      ...appendGroups.flatMap((g) => [`# ${g.group}`, ...g.patterns, ""])
    ];
    appendedSnippet = blockLines.join("\n").trimEnd() + "\n";
    const base = existingContent.replace(/\s+$/, "");
    nextContent = (base ? base + "\n" : "") + appendedSnippet;
  }

  const changed = !existed || addedPatterns.length > 0;
  let wroteBackup = false;

  if (!previewOnly && changed) {
    if (existed) {
      copyFileSync(filePath, backupPath);
      wroteBackup = true;
    }
    writeFileSync(filePath, nextContent, "utf8");
  }

  return {
    ok: true,
    previewOnly: Boolean(previewOnly),
    workspaceDir: resolvedDir,
    filePath,
    backupPath: wroteBackup ? backupPath : null,
    existed,
    changed,
    addedCount: addedPatterns.length,
    addedPatterns,
    existingLineCount: existingContent ? existingContent.split(/\r?\n/).length : 0,
    totalLineCount: nextContent ? nextContent.split(/\r?\n/).length : 0,
    content: nextContent,
    appendedSnippet
  };
}

export function truncateTerminalOutput(text, { headLines = 30, tailLines = 50 } = {}) {
  const raw = String(text ?? "");
  const h = Math.max(1, Math.min(500, Math.floor(Number(headLines) || 30)));
  const t = Math.max(1, Math.min(500, Math.floor(Number(tailLines) || 50)));
  const lines = raw.split(/\r?\n/);
  const originalLines = lines.length;
  const originalTokens = estimateTokens(raw);

  if (originalLines <= h + t) {
    return {
      truncated: false,
      output: raw,
      originalLines,
      keptLines: originalLines,
      omittedLines: 0,
      originalTokens,
      outputTokens: originalTokens,
      savedTokens: 0
    };
  }

  const head = lines.slice(0, h);
  const tail = lines.slice(originalLines - t);
  const omitted = lines.slice(h, originalLines - t);
  const omittedLines = omitted.length;

  const omittedTokens = estimateTokens(omitted.join("\n"));
  const markerPreview = `\n... [Studio Kit 已智能折叠中间 ${omittedLines} 行冗余日志，节省约 ~${omittedTokens} Tokens] ...\n`;
  const markerTokens = estimateTokens(markerPreview);
  const savedTokens = Math.max(0, omittedTokens - markerTokens);
  const marker = `\n... [Studio Kit 已智能折叠中间 ${omittedLines} 行冗余日志，节省约 ~${savedTokens} Tokens] ...\n`;
  const output = `${head.join("\n")}${marker}${tail.join("\n")}`;

  return {
    truncated: true,
    output,
    originalLines,
    keptLines: h + t,
    omittedLines,
    originalTokens,
    outputTokens: estimateTokens(output),
    savedTokens
  };
}

function extractTextField(raw) {
  if (!raw) return "";
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    return raw
      .map((p) => (typeof p === "string" ? p : (p && typeof p.text === "string" ? p.text : "")))
      .filter(Boolean)
      .join("\n");
  }
  if (typeof raw === "object" && typeof raw.text === "string") return raw.text;
  return "";
}

function cleanUserText(raw) {
  const s = extractTextField(raw);
  if (!s) return "";
  const reqMatch = s.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  const body = reqMatch ? reqMatch[1] : s.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, "");
  return body.replace(/\r\n/g, "\n").trim();
}

function clipText(str, maxLen) {
  const s = String(str || "").trim();
  if (!s || s.length <= maxLen) return s;
  return s.slice(0, Math.max(0, maxLen - 1)).trimEnd() + "…";
}

function formatCompactNum(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v)) return "0";
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}

function resolveTranscriptPath({ convId = "auto", agyDir, brainDir, snapshot }) {
  const resolvedAgy = agyDir || join(homedir(), ".gemini", "antigravity");
  const resolvedBrain = brainDir || join(resolvedAgy, "brain");
  const targetId =
    convId && convId !== "auto"
      ? String(convId).trim()
      : String(snapshot?.activeConversationId || snapshot?.conversationId || "").trim();

  if (targetId) {
    const direct = join(resolvedBrain, targetId, ".system_generated", "logs", "transcript.jsonl");
    if (existsSync(direct)) return { convId: targetId, logPath: direct };
  }

  if (!existsSync(resolvedBrain)) return { convId: targetId || null, logPath: "" };
  const candidates = [];
  try {
    for (const ent of readdirSync(resolvedBrain, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const lp = join(resolvedBrain, ent.name, ".system_generated", "logs", "transcript.jsonl");
      if (!existsSync(lp)) continue;
      try {
        const st = statSync(lp);
        candidates.push({ id: ent.name, logPath: lp, mtimeMs: st.mtimeMs });
      } catch {}
    }
  } catch {}
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (candidates.length > 0) {
    return { convId: candidates[0].id, logPath: candidates[0].logPath };
  }
  return { convId: targetId || null, logPath: "" };
}

function unwrapQuotedPath(val) {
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

function summarizeGoalSnippet(rawText, maxLen) {
  let s = String(rawText || "").replace(/\r\n/g, "\n").trim();
  if (!s) return "";
  // Unwrap nested handoff summaries so repeated handoffs never embed recursive headings
  if (/^#\s*新对话(?:无缝)?交接摘要/.test(s)) {
    const focusMatch = s.match(/^\s*-\s*最新追问焦点：([^\n]+)/m);
    const goalMatch = s.match(/^\s*-\s*初始目标：([^\n]+)/m);
    const extracted = (focusMatch && focusMatch[1].trim()) || (goalMatch && goalMatch[1].trim()) || "";
    if (extracted && !/^#\s*新对话(?:无缝)?交接摘要/.test(extracted)) {
      s = `承接上轮交接：${extracted}`;
    } else {
      s = "承接上一会话的交接任务";
    }
  }
  const singleLine = s.replace(/\s*\n+\s*/g, " ⏎ ").replace(/\s{2,}/g, " ").trim();
  return clipText(singleLine, maxLen);
}

function extractFilePathFromToolArgs(argsRaw) {
  let obj = argsRaw;
  if (typeof argsRaw === "string") {
    try {
      obj = JSON.parse(argsRaw);
    } catch {
      return "";
    }
  }
  if (!obj || typeof obj !== "object") return "";
  return unwrapQuotedPath(
    obj.Path ||
      obj.path ||
      obj.TargetFile ||
      obj.target_file ||
      obj.file_path ||
      obj.AbsolutePath ||
      obj.absolute_path ||
      obj.File ||
      ""
  );
}

export function buildHandoffSummary({ convId = "auto", agyDir, brainDir, snapshot } = {}) {
  const resolved = resolveTranscriptPath({ convId, agyDir, brainDir, snapshot });
  if (!resolved.logPath || !existsSync(resolved.logPath)) {
    return {
      ok: false,
      convId: resolved.convId,
      error: "transcript_not_found",
      message: "未找到活跃会话的 transcript.jsonl，无法生成交接摘要",
      prompt: ""
    };
  }

  let raw = "";
  try {
    raw = readFileSync(resolved.logPath, "utf8");
  } catch (err) {
    return {
      ok: false,
      convId: resolved.convId,
      error: "transcript_read_failed",
      message: String(err?.message || err),
      prompt: ""
    };
  }

  const FILE_EDIT_TOOLS = new Set([
    "write_file",
    "edit_file",
    "write_to_file",
    "replace_file_content",
    "multi_replace_file_content",
    "create_file",
    "delete_file",
    "apply_patch"
  ]);

  let initialGoal = "";
  let latestUserGoal = "";
  let latestResponse = "";
  let lastEventType = "";
  let activeModel = "";
  let turns = 0;
  let steps = 0;
  let totalInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let latestContextTokens = 0;
  let thinkingChars = 0;
  let toolIoChars = 0;
  let messageChars = 0;

  const toolCounts = new Map();
  const modifiedFiles = new Set();
  const recentErrors = [];

  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    let ev;
    try {
      ev = JSON.parse(t);
    } catch {
      continue;
    }
    if (ev.type) lastEventType = String(ev.type);

    if (ev.source === "USER_EXPLICIT" && ev.type === "USER_INPUT") {
      turns += 1;
      const txt = cleanUserText(ev.content);
      if (txt) {
        messageChars += txt.length;
        const cleanSnippet = summarizeGoalSnippet(txt, 260);
        if (!initialGoal) initialGoal = cleanSnippet;
        latestUserGoal = cleanSnippet;
      }
      continue;
    }

    if (ev.type === "TOOL_RESULT" || ev.type === "OBSERVATION" || ev.source === "TOOL") {
      const serialized = JSON.stringify(ev);
      toolIoChars += serialized.length;
      const errMsg = ev.error || (ev.status === "ERROR" ? extractTextField(ev.content || ev.output || ev.result) : "");
      if (errMsg) {
        recentErrors.push(clipText(String(errMsg).replace(/\s+/g, " "), 220));
      } else if (/error|exception|failed|enoent|syntaxerror|typeerror/i.test(serialized.slice(0, 600))) {
        const snippet = extractTextField(ev.content || ev.output || ev.result || "").replace(/\s+/g, " ").trim();
        if (snippet && /error|failed|exception|exit code [1-9]/i.test(snippet)) {
          recentErrors.push(clipText(snippet, 220));
        }
      }
      continue;
    }

    if (ev.type === "PLANNER_RESPONSE") {
      steps += 1;
      if (ev.model) activeModel = String(ev.model);
      const inTok = Number(ev.input_tokens || 0);
      const cacheTok = Number(ev.cache_read_tokens || 0);
      const outTok = Number(ev.output_tokens || 0);
      totalInput += inTok;
      totalCacheRead += cacheTok;
      totalOutput += outTok;
      if (inTok + cacheTok + outTok > 0) {
        latestContextTokens = inTok + cacheTok + outTok;
      }
      if (ev.thinking) thinkingChars += String(ev.thinking).length;
      const resp = extractTextField(ev.response ?? ev.content ?? ev.text ?? "").trim();
      if (resp) {
        messageChars += resp.length;
        latestResponse = clipText(resp.replace(/\n{3,}/g, "\n\n"), 650);
      }
      if (Array.isArray(ev.tool_calls)) {
        toolIoChars += JSON.stringify(ev.tool_calls).length;
        for (const call of ev.tool_calls) {
          const toolName = String(call?.name || call?.function?.name || call?.toolName || "").trim();
          if (!toolName) continue;
          toolCounts.set(toolName, (toolCounts.get(toolName) || 0) + 1);
          if (FILE_EDIT_TOOLS.has(toolName)) {
            const p = extractFilePathFromToolArgs(call?.arguments ?? call?.function?.arguments ?? call?.args ?? call?.input);
            if (p) modifiedFiles.add(p);
          }
        }
      }
    }
  }

  const totalPrompt = totalInput + totalCacheRead;
  const cacheHitPct = totalPrompt > 0 ? Number(((totalCacheRead / totalPrompt) * 100).toFixed(1)) : 0;
  const ctxTokens = Number(snapshot?.latestContextTokens || snapshot?.totals?.totalTokens || latestContextTokens || 0);
  const effectiveIn = Number(snapshot?.totalInput ?? snapshot?.totals?.freshInputTokens ?? totalInput);
  const effectiveCache = Number(snapshot?.totalCacheRead ?? snapshot?.totals?.cacheReadTokens ?? totalCacheRead);
  const effectiveOut = Number(snapshot?.totalOutput ?? snapshot?.totals?.totalOutputTokens ?? snapshot?.totals?.outputTokens ?? totalOutput);
  const effectiveCachePct = Number(snapshot?.cacheHitPct ?? snapshot?.totals?.avgCacheHitPct ?? cacheHitPct);

  // Four-color token estimation (System/Rules vs Tool/History vs Thinking vs Fresh Input/Output)
  const totalEstWeight = Math.max(1, messageChars + toolIoChars + thinkingChars);
  const toolSharePct = Math.round((toolIoChars / totalEstWeight) * 100);
  const thinkSharePct = Math.round((thinkingChars / totalEstWeight) * 100);
  const msgSharePct = Math.max(0, 100 - toolSharePct - thinkSharePct);

  const topTools = [...toolCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([name, count]) => `${name}×${count}`);

  const fileList = [...modifiedFiles].slice(-20);
  const uniqueErrors = [...new Set(recentErrors)].slice(-4);

  const blockerLines = [];
  if (uniqueErrors.length > 0) {
    blockerLines.push(...uniqueErrors.map((e) => `- 最近报错/异常：${e}`));
  }
  if (lastEventType && lastEventType !== "PLANNER_RESPONSE") {
    blockerLines.push(`- 原会话结束状态：${lastEventType}（可能存在未收尾的工具执行或中断步骤）`);
  }
  if (Array.isArray(snapshot?.findings)) {
    for (const f of snapshot.findings.filter((x) => x?.triggered).slice(0, 3)) {
      blockerLines.push(`- 体检告警 [${f.title || f.id}]：${f.detail || f.summary || "需关注"}`);
    }
  }
  if (blockerLines.length === 0) {
    blockerLines.push("- 暂无明确阻塞报错；请承接下方最新进度继续推进。");
  }

  const lines = [
    "# 新对话无缝交接摘要（由 Antigravity Studio Kit 生成）",
    "",
    "## 1. 核心任务目标",
    `- 原会话 ID：\`${resolved.convId || "unknown"}\`${activeModel ? `（模型：\`${activeModel}\`，共 ${turns} 轮 / ${steps} 步）` : ""}`,
    `- 初始目标：${initialGoal || "（未提取到明确初始提问）"}`
  ];
  if (latestUserGoal && latestUserGoal !== initialGoal) {
    lines.push(`- 最新追问焦点：${latestUserGoal}`);
  }

  lines.push("", "## 2. 已修改文件与工具调用摘要");
  if (fileList.length > 0) {
    lines.push("- 已变更文件：");
    for (const fp of fileList) lines.push(`  - \`${fp}\``);
  } else {
    lines.push("- 已变更文件：暂未检测到显式文件写入/编辑记录（或以只读排查为主）");
  }
  lines.push(`- 高频工具统计：${topTools.length > 0 ? topTools.join("、") : "暂无工具调用记录"}`);

  lines.push("", "## 3. 当前进展与卡点");
  if (latestResponse) {
    lines.push(`- 最近助手结论摘要：${latestResponse}`);
  }
  lines.push(...blockerLines);

  lines.push(
    "",
    "## 4. 四色 Token 消耗参考（省流诊断）",
    `- 上下文峰值：${formatCompactNum(ctxTokens)} Tokens`,
    `- 累计四色分布：新增输入 \`${formatCompactNum(effectiveIn)}\` · 缓存读取 \`${formatCompactNum(effectiveCache)}\`（命中率 \`${effectiveCachePct}%\`）· 模型输出 \`${formatCompactNum(effectiveOut)}\``,
    `- 动态内容占比估算：工具与终端输出 ~${toolSharePct}% · 思考链 ~${thinkSharePct}% · 对话正文 ~${msgSharePct}%`,
    "",
    "## 5. 新对话接续指令",
    "请基于上述交接上下文直接继续推进：先核对「已变更文件」当前内容，再优先处理「当前卡点」并完成剩余目标；避免对已验证过的无关目录做全量扫描。"
  );

  const prompt = lines.join("\n");
  return {
    ok: true,
    convId: resolved.convId,
    activeModel,
    turns,
    steps,
    prompt,
    estimatedTokens: estimateTokens(prompt),
    sections: {
      initialGoal,
      latestUserGoal,
      modifiedFiles: fileList,
      topTools,
      latestResponse,
      blockers: blockerLines,
      tokenStats: {
        contextTokens: ctxTokens,
        totalInput: effectiveIn,
        totalCacheRead: effectiveCache,
        totalOutput: effectiveOut,
        cacheHitPct: effectiveCachePct,
        toolSharePct,
        thinkSharePct,
        msgSharePct
      }
    }
  };
}

function resolveCreditsFiles(opts = {}) {
  const home = String(opts.homeDir || homedir());
  const configPath = opts.configPath
    ? resolve(String(opts.configPath))
    : join(home, ".gemini", "config", "config.json");
  const cliSettingsPath = opts.cliSettingsPath
    ? resolve(String(opts.cliSettingsPath))
    : join(home, ".gemini", "antigravity-cli", "settings.json");
  return { configPath, cliSettingsPath };
}

function readJsonSafe(filePath) {
  if (!existsSync(filePath)) return { exists: false, data: null, error: null };
  try {
    const raw = readFileSync(filePath, "utf8");
    const data = JSON.parse(raw);
    return { exists: true, raw, data: data && typeof data === "object" ? data : {}, error: null };
  } catch (err) {
    return { exists: true, raw: "", data: null, error: String(err?.message || err) };
  }
}

export function getCreditsLockStatus(opts = {}) {
  const { configPath, cliSettingsPath } = resolveCreditsFiles(opts);
  const cfg = readJsonSafe(configPath);
  const cli = readJsonSafe(cliSettingsPath);

  const hasConfigKey = Boolean(
    cfg.exists &&
      cfg.data?.userSettings &&
      typeof cfg.data.userSettings === "object" &&
      Object.prototype.hasOwnProperty.call(cfg.data.userSettings, "useAiCredits")
  );
  const useAiCredits = hasConfigKey ? cfg.data.userSettings.useAiCredits : undefined;

  const hasCliKey = Boolean(
    cli.exists &&
      cli.data &&
      typeof cli.data === "object" &&
      Object.prototype.hasOwnProperty.call(cli.data, "useG1Credits")
  );
  const useG1Credits = hasCliKey ? cli.data.useG1Credits : undefined;

  const usePaidCreditsRisk = useAiCredits === true || useG1Credits === true;
  const locked = !usePaidCreditsRisk;

  return {
    ok: true,
    locked,
    usePaidCreditsRisk,
    useAiCredits: typeof useAiCredits === "boolean" ? useAiCredits : null,
    useG1Credits: typeof useG1Credits === "boolean" ? useG1Credits : null,
    files: {
      config: {
        path: configPath,
        exists: cfg.exists,
        hasKey: hasConfigKey,
        value: typeof useAiCredits === "boolean" ? useAiCredits : null,
        error: cfg.error
      },
      cliSettings: {
        path: cliSettingsPath,
        exists: cli.exists,
        hasKey: hasCliKey,
        value: typeof useG1Credits === "boolean" ? useG1Credits : null,
        error: cli.error
      }
    }
  };
}

export function setCreditsLock(arg1, arg2) {
  let lockPaidCredits = true;
  let opts = {};
  if (typeof arg1 === "boolean") {
    lockPaidCredits = arg1;
    opts = arg2 || {};
  } else if (arg1 && typeof arg1 === "object") {
    lockPaidCredits = arg1.lockPaidCredits !== undefined ? Boolean(arg1.lockPaidCredits) : true;
    opts = arg1.opts || arg1;
  }

  const targetValue = lockPaidCredits ? false : true;
  const { configPath, cliSettingsPath } = resolveCreditsFiles(opts);
  const changes = [];

  // 1. ~/.gemini/config/config.json -> userSettings.useAiCredits
  const cfg = readJsonSafe(configPath);
  if (cfg.exists && !cfg.error && cfg.data) {
    const us = cfg.data.userSettings;
    if (us && typeof us === "object" && Object.prototype.hasOwnProperty.call(us, "useAiCredits")) {
      const prev = us.useAiCredits;
      if (prev !== targetValue) {
        const bak = `${configPath}.bak`;
        copyFileSync(configPath, bak);
        us.useAiCredits = targetValue;
        writeFileSync(configPath, JSON.stringify(cfg.data, null, 2) + "\n", "utf8");
        changes.push({
          file: configPath,
          backupPath: bak,
          key: "userSettings.useAiCredits",
          previous: prev,
          current: targetValue
        });
      }
    }
  }

  // 2. ~/.gemini/antigravity-cli/settings.json -> useG1Credits
  const cli = readJsonSafe(cliSettingsPath);
  if (cli.exists && !cli.error && cli.data) {
    if (Object.prototype.hasOwnProperty.call(cli.data, "useG1Credits")) {
      const prev = cli.data.useG1Credits;
      if (prev !== targetValue) {
        const bak = `${cliSettingsPath}.bak`;
        copyFileSync(cliSettingsPath, bak);
        cli.data.useG1Credits = targetValue;
        writeFileSync(cliSettingsPath, JSON.stringify(cli.data, null, 2) + "\n", "utf8");
        changes.push({
          file: cliSettingsPath,
          backupPath: bak,
          key: "useG1Credits",
          previous: prev,
          current: targetValue
        });
      }
    }
  }

  const status = getCreditsLockStatus(opts);
  return {
    ok: true,
    lockPaidCredits,
    changedCount: changes.length,
    changes,
    status
  };
}

const VALID_LONG_CONV_THRESHOLDS = new Set([60000, 100000, 200000]);

const DEFAULT_CONTROL_CENTER_SETTINGS = {
  autoEcoThinking: false,
  longConvThreshold: 100000,
  terminalTruncateEnabled: true,
  headLines: 30,
  tailLines: 50,
  customThresholds: null,
  auditBaselines: {}
};

function normalizeAuditBaselines(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [cid, entry] of Object.entries(raw)) {
    const key = String(cid || "").trim();
    if (!key || !entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const stepRaw = Number(entry.sinceStepIndex);
    const tsRaw = Number(entry.sinceTimestampMs);
    const sinceStepIndex = Number.isFinite(stepRaw) ? Math.max(0, Math.floor(stepRaw)) : 0;
    const sinceTimestampMs = Number.isFinite(tsRaw) && tsRaw > 0 ? Math.floor(tsRaw) : 0;
    const setAt = typeof entry.setAt === "string" && entry.setAt ? entry.setAt : "";
    out[key] = {
      sinceStepIndex,
      sinceTimestampMs,
      setAt
    };
  }
  return out;
}

function normalizeControlCenterSettings(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const thresholdCandidate = Number(src.longConvThreshold);
  const longConvThreshold = VALID_LONG_CONV_THRESHOLDS.has(thresholdCandidate) ? thresholdCandidate : 100000;
  const headLines = Math.max(5, Math.min(200, Math.floor(Number(src.headLines) || 30)));
  const tailLines = Math.max(5, Math.min(200, Math.floor(Number(src.tailLines) || 50)));
  let customThresholds = null;
  if (src.customThresholds && typeof src.customThresholds === "object" && !Array.isArray(src.customThresholds)) {
    customThresholds = {};
    for (const [k, v] of Object.entries(src.customThresholds)) {
      const num = Number(v);
      if (Number.isFinite(num) && num >= 0) {
        customThresholds[String(k)] = num;
      }
    }
    if (Object.keys(customThresholds).length === 0) customThresholds = null;
  }

  return {
    autoEcoThinking: Boolean(src.autoEcoThinking),
    longConvThreshold,
    terminalTruncateEnabled: src.terminalTruncateEnabled !== undefined ? Boolean(src.terminalTruncateEnabled) : true,
    headLines,
    tailLines,
    customThresholds,
    auditBaselines: normalizeAuditBaselines(src.auditBaselines)
  };
}

export function loadControlCenterSettings(dataDir) {
  const settingsPath = join(String(dataDir || "."), "control-center-settings.json");
  let persisted = normalizeControlCenterSettings(DEFAULT_CONTROL_CENTER_SETTINGS);
  try {
    if (existsSync(settingsPath)) {
      const raw = JSON.parse(readFileSync(settingsPath, "utf8"));
      persisted = normalizeControlCenterSettings({ ...DEFAULT_CONTROL_CENTER_SETTINGS, ...raw });
    }
  } catch {}

  const envOverride = String(process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE || "").trim();
  return {
    ...persisted,
    autoCompactOverrideEnv: envOverride || null,
    autoCompactOverrideHint: envOverride
      ? `检测到环境变量 AGY_CLI_AUTO_COMPACT_OVERRIDE=${envOverride}`
      : "未设置环境变量 AGY_CLI_AUTO_COMPACT_OVERRIDE（可在 CLI 启动前设置以覆盖自动压缩阈值）"
  };
}

export function saveControlCenterSettings(dataDir, patch) {
  const dir = String(dataDir || ".");
  const settingsPath = join(dir, "control-center-settings.json");
  const current = loadControlCenterSettings(dir);
  const safePatch = patch && typeof patch === "object" ? { ...patch } : {};
  if (safePatch.auditBaselines === undefined || safePatch.auditBaselines === null) {
    delete safePatch.auditBaselines;
  }
  const merged = normalizeControlCenterSettings({
    ...current,
    ...safePatch
  });
  try {
    mkdirSync(dirname(settingsPath), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify(merged, null, 2) + "\n", "utf8");
  } catch {}
  return loadControlCenterSettings(dir);
}

/**
 * Read the per-conversation audit baseline from control-center-settings.json (never touches conversations/*.db).
 */
export function getAuditBaseline(dataDir, convId) {
  const cid = String(convId || "").trim();
  if (!cid || cid === "auto" || cid === "all") return null;
  const settings = loadControlCenterSettings(dataDir);
  const baselines = settings.auditBaselines && typeof settings.auditBaselines === "object"
    ? settings.auditBaselines
    : {};
  return baselines[cid] || null;
}

/**
 * Persist a per-conversation audit baseline into control-center-settings.json.
 */
export function setAuditBaseline(dataDir, convId, { sinceStepIndex = 0, sinceTimestampMs = Date.now() } = {}) {
  const cid = String(convId || "").trim();
  if (!cid || cid === "auto" || cid === "all") return null;
  const current = loadControlCenterSettings(dataDir);
  const nextBaselines = { ...(current.auditBaselines || {}) };
  const stepNum = Number(sinceStepIndex);
  const tsNum = Number(sinceTimestampMs);
  const entry = {
    sinceStepIndex: Number.isFinite(stepNum) ? Math.max(0, Math.floor(stepNum)) : 0,
    sinceTimestampMs: Number.isFinite(tsNum) && tsNum > 0 ? Math.floor(tsNum) : Date.now(),
    setAt: new Date().toISOString()
  };
  nextBaselines[cid] = entry;
  const saved = saveControlCenterSettings(dataDir, { auditBaselines: nextBaselines });
  return saved.auditBaselines?.[cid] || entry;
}

/**
 * Remove a per-conversation audit baseline from control-center-settings.json.
 */
export function clearAuditBaseline(dataDir, convId) {
  const cid = String(convId || "").trim();
  if (!cid || cid === "auto" || cid === "all") return { ok: true };
  const current = loadControlCenterSettings(dataDir);
  const nextBaselines = { ...(current.auditBaselines || {}) };
  if (Object.prototype.hasOwnProperty.call(nextBaselines, cid)) {
    delete nextBaselines[cid];
    saveControlCenterSettings(dataDir, { auditBaselines: nextBaselines });
  }
  return { ok: true };
}

function localDateKey(nowMs = Date.now()) {
  const dt = new Date(nowMs);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}

function readSavedTokensState(dataDir) {
  const filePath = join(String(dataDir || "."), "saved-tokens.json");
  const today = localDateKey();
  try {
    if (existsSync(filePath)) {
      const raw = JSON.parse(readFileSync(filePath, "utf8"));
      if (raw && raw.date === today) {
        const val = Number(raw.savedTokens || 0);
        const savedTokens = Number.isFinite(val) && val > 0 ? Math.round(val) : 0;
        const convSteps = raw.convSteps && typeof raw.convSteps === "object" && !Array.isArray(raw.convSteps)
          ? { ...raw.convSteps }
          : {};
        return { date: today, savedTokens, convSteps };
      }
    }
  } catch {}
  return { date: today, savedTokens: 0, convSteps: {} };
}

function writeSavedTokensState(dataDir, state) {
  const dir = String(dataDir || ".");
  const filePath = join(dir, "saved-tokens.json");
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      filePath,
      JSON.stringify(
        {
          date: state.date,
          savedTokens: state.savedTokens,
          convSteps: state.convSteps,
          updatedAt: new Date().toISOString()
        },
        null,
        2
      ) + "\n",
      "utf8"
    );
  } catch {}
}

export function getTodaySavedTokens(dataDir) {
  return readSavedTokensState(dataDir).savedTokens;
}

export function recordSavedTokens(dataDir, deltaTokens) {
  const dir = String(dataDir || ".");
  const delta = Number(deltaTokens || 0);
  const state = readSavedTokensState(dir);
  if (!Number.isFinite(delta) || delta <= 0) {
    return state.savedTokens;
  }
  state.savedTokens += Math.round(delta);
  writeSavedTokensState(dir, state);
  return state.savedTokens;
}

/**
 * Honestly accumulate real per-turn savings (from disabled MCP schemas / disabled Rules)
 * only for NEW model steps observed after the conversation's initial baseline today.
 */
export function recordTurnSavings(dataDir, { convId = "", stepCount = 0, perTurnSavedTokens = 0 } = {}) {
  const dir = String(dataDir || ".");
  const cid = String(convId || "").trim();
  const steps = Math.floor(Number(stepCount || 0));
  const perTurn = Math.max(0, Math.round(Number(perTurnSavedTokens || 0)));
  const state = readSavedTokensState(dir);
  if (!cid || cid === "auto" || cid === "all" || !Number.isFinite(steps) || steps <= 0) {
    return state.savedTokens;
  }

  const prevRaw = state.convSteps[cid];
  if (typeof prevRaw !== "number" || !Number.isFinite(prevRaw)) {
    // First observation today: record baseline without retroactively fabricating historical savings.
    state.convSteps[cid] = steps;
    writeSavedTokensState(dir, state);
    return state.savedTokens;
  }

  if (steps > prevRaw) {
    const deltaSteps = Math.min(20, steps - prevRaw);
    state.convSteps[cid] = steps;
    if (perTurn > 0) {
      state.savedTokens += deltaSteps * perTurn;
    }
    writeSavedTokensState(dir, state);
  }
  return state.savedTokens;
}
