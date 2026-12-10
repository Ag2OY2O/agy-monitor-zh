import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

const SCOPE_LABELS = Object.freeze({
  workspace: "当前项目",
  sandbox: "预览版沙盒",
  "stable-sandbox": "正式版沙盒",
  global: "系统全局",
  plugin: "插件"
});

const GEMINI_SUBDIR_NAMES = Object.freeze([
  "config",
  "antigravity",
  "antigravitycommunitypreview",
  "antigravity-ide"
]);

const HOME_EXTRA_SKILL_PARENTS = Object.freeze([".agents", ".agent", ".claude"]);

function getScopeLabel(scope) {
  return SCOPE_LABELS[scope] || String(scope || "global");
}

function getSafeUserInfoHome() {
  try {
    return String(userInfo()?.homedir || "").trim();
  } catch {
    return "";
  }
}

function isExistingDir(dirPath) {
  if (!dirPath || !existsSync(dirPath)) return false;
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function sanitizePath(targetPath, opts = {}) {
  const raw = String(targetPath || "").trim();
  if (!raw) return "";
  const resolved = resolve(raw);
  const realHome = opts.realHome !== undefined ? opts.realHome : getSafeUserInfoHome();
  const osHome = opts.osHome !== undefined ? opts.osHome : String(homedir() || "").trim();
  const envHome =
    opts.envHome !== undefined
      ? opts.envHome
      : String(process.env.HOME || process.env.USERPROFILE || "").trim();

  if (realHome) {
    const rReal = resolve(realHome);
    if (resolved === rReal) return "~";
    if (resolved.startsWith(rReal + sep)) {
      return `~/${resolved.slice(rReal.length + 1).replace(/\\/g, "/")}`;
    }
  } else {
    for (const h of [osHome, envHome]) {
      if (!h) continue;
      const rH = resolve(h);
      if (resolved === rH) return "~";
      if (resolved.startsWith(rH + sep)) {
        return `~/${resolved.slice(rH.length + 1).replace(/\\/g, "/")}`;
      }
    }
  }
  return resolved.replace(/\\/g, "/");
}

function sanitizeRootHint(dirPath, scope, realHome, envHome) {
  const resolved = dirPath ? resolve(dirPath) : "";
  if (!resolved) return "";
  if (scope === "workspace") {
    return `workspace:${basename(resolved) || "project"}`;
  }
  if (realHome && resolved === resolve(realHome)) {
    return "~";
  }
  if (realHome) {
    const rReal = resolve(realHome);
    if (resolved.startsWith(rReal + sep)) {
      return `~/${resolved.slice(rReal.length + 1).replace(/\\/g, "/")}`;
    }
  }
  if (envHome && resolved === resolve(envHome)) {
    return scope === "sandbox" || scope === "stable-sandbox" ? "<sandbox-home>" : "<env-home>";
  }
  return basename(resolved) || "<root>";
}

function buildGeminiSubDirEntry(subDirPath, tag) {
  return {
    tag,
    dir: subDirPath,
    configJson: join(subDirPath, "config.json"),
    mcpConfig: join(subDirPath, "mcp_config.json"),
    rulesDir: join(subDirPath, "rules"),
    workflowsDir: join(subDirPath, "global_workflows"),
    skillsDir: join(subDirPath, "skills"),
    disabledSkillsDir: join(subDirPath, ".skills-disabled"),
    globalSkillsDir: join(subDirPath, "global_skills"),
    disabledGlobalSkillsDir: join(subDirPath, ".global-skills-disabled"),
    pluginsDir: join(subDirPath, "plugins")
  };
}

function buildHomeConfigRoot(resolvedHome, scope) {
  const geminiDir = join(resolvedHome, ".gemini");
  const configDir = join(geminiDir, "config");
  const geminiSubDirs = GEMINI_SUBDIR_NAMES.map((name) =>
    buildGeminiSubDirEntry(join(geminiDir, name), name)
  );
  const extraSkillBuckets = HOME_EXTRA_SKILL_PARENTS.map((parentName) => ({
    tag: parentName,
    activeDir: join(resolvedHome, parentName, "skills"),
    disabledDir: join(resolvedHome, parentName, ".skills-disabled")
  }));
  return {
    kind: "home",
    scope,
    scopeLabel: getScopeLabel(scope),
    rootDir: resolvedHome,
    homeDir: resolvedHome,
    geminiDir,
    configDir,
    configJson: join(configDir, "config.json"),
    mcpConfig: join(configDir, "mcp_config.json"),
    rulesDir: join(configDir, "rules"),
    workflowsDir: join(configDir, "global_workflows"),
    skillsDir: join(configDir, "skills"),
    disabledSkillsDir: join(configDir, ".skills-disabled"),
    globalSkillsDir: join(configDir, "global_skills"),
    pluginsDir: join(configDir, "plugins"),
    geminiSubDirs,
    extraSkillBuckets,
    agentsMd: join(geminiDir, "AGENTS.md"),
    geminiMd: join(geminiDir, "GEMINI.md"),
    exists:
      existsSync(geminiDir) ||
      HOME_EXTRA_SKILL_PARENTS.some((parentName) => existsSync(join(resolvedHome, parentName, "skills")))
  };
}

function buildWorkspaceConfigRoot(resolvedWs) {
  const agentsDir = join(resolvedWs, ".agents");
  return {
    kind: "workspace",
    scope: "workspace",
    scopeLabel: getScopeLabel("workspace"),
    rootDir: resolvedWs,
    workspaceDir: resolvedWs,
    configDir: agentsDir,
    configJson: null,
    mcpConfig: join(agentsDir, "mcp_config.json"),
    rulesDir: join(agentsDir, "rules"),
    rulesJson: join(agentsDir, "rules.json"),
    skillsDir: join(agentsDir, "skills"),
    disabledSkillsDir: join(agentsDir, ".skills-disabled"),
    pluginsDir: join(agentsDir, "plugins"),
    agentsMd: join(resolvedWs, "AGENTS.md"),
    geminiMd: join(resolvedWs, "GEMINI.md"),
    exists: existsSync(resolvedWs)
  };
}

/**
 * Resolve all Antigravity / Gemini config roots (Community Preview sandbox Home,
 * Stable sandbox Home, real system user Home via `os.userInfo().homedir`,
 * `os.homedir()`, and workspace).
 *
 * Isolation guard: when `opts.isolatedHome === true`, `AGY_TEST_ISOLATED_HOME=1`,
 * `ANTIGRAVITY_TEST_ISOLATED=1`, or `opts.homeDir` is explicitly passed and differs
 * from `process.env.HOME`, only the single isolated home is scanned so sandboxed
 * unit/E2E tests never leak host `~/.gemini` entries.
 *
 * @param {string} [workspaceDir=""]
 * @param {{ homeDir?: string, isolatedHome?: boolean }} [opts={}]
 */
export function resolveGeminiConfigRoots(workspaceDir = "", opts = {}) {
  const envHomeRaw = String(process.env.HOME || process.env.USERPROFILE || "").trim();
  const envHomeResolved = envHomeRaw ? resolve(envHomeRaw) : "";
  const explicitHomeRaw = typeof opts.homeDir === "string" ? opts.homeDir.trim() : "";
  const explicitHomeResolved = explicitHomeRaw ? resolve(explicitHomeRaw) : "";
  const realHomeRaw = getSafeUserInfoHome();
  const realHomeResolved = realHomeRaw ? resolve(realHomeRaw) : "";
  const osHomeRaw = String(homedir() || "").trim();
  const osHomeResolved = osHomeRaw ? resolve(osHomeRaw) : "";

  const isIsolated =
    Boolean(opts.isolatedHome) ||
    process.env.AGY_TEST_ISOLATED_HOME === "1" ||
    process.env.ANTIGRAVITY_TEST_ISOLATED === "1" ||
    (Boolean(explicitHomeResolved) && explicitHomeResolved !== envHomeResolved);

  const roots = [];
  const seenHomes = new Set();

  const addHome = (resolvedPath, scope) => {
    if (!resolvedPath || seenHomes.has(resolvedPath)) return;
    seenHomes.add(resolvedPath);
    roots.push(buildHomeConfigRoot(resolvedPath, scope));
  };

  if (isIsolated) {
    const singleHome = explicitHomeResolved || envHomeResolved || osHomeResolved || realHomeResolved;
    addHome(singleHome, "global");
  } else {
    const macPreviewSandbox =
      process.platform === "darwin" && realHomeResolved
        ? resolve(join(realHomeResolved, "Library", "Application Support", "Antigravity Community Preview", "Home"))
        : "";
    const macStableSandbox =
      process.platform === "darwin" && realHomeResolved
        ? resolve(join(realHomeResolved, "Library", "Application Support", "Antigravity", "Home"))
        : "";

    const isSplitSandbox = Boolean(
      envHomeResolved && realHomeResolved && envHomeResolved !== realHomeResolved
    );

    const inferEnvScope = (p) => {
      if (macStableSandbox && p === macStableSandbox) return "stable-sandbox";
      if (macPreviewSandbox && p === macPreviewSandbox) return "sandbox";
      return isSplitSandbox ? "sandbox" : "global";
    };

    if (envHomeResolved) {
      addHome(envHomeResolved, inferEnvScope(envHomeResolved));
    }
    if (realHomeResolved) {
      addHome(realHomeResolved, "global");
    }
    if (osHomeResolved) {
      addHome(osHomeResolved, inferEnvScope(osHomeResolved));
    }
    if (explicitHomeResolved) {
      addHome(explicitHomeResolved, inferEnvScope(explicitHomeResolved));
    }
    if (process.platform === "darwin" && realHomeResolved) {
      if (macPreviewSandbox && isExistingDir(macPreviewSandbox)) {
        addHome(macPreviewSandbox, "sandbox");
      }
      if (macStableSandbox && isExistingDir(macStableSandbox)) {
        addHome(macStableSandbox, "stable-sandbox");
      }
    }
  }

  const wsRaw = String(workspaceDir || "").trim();
  if (wsRaw) {
    const wsResolved = resolve(wsRaw);
    if (!seenHomes.has(wsResolved)) {
      roots.push(buildWorkspaceConfigRoot(wsResolved));
    }
  }

  return roots;
}

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g;
const INLINE_BOMB_RE = /@\[([^\]]+)\]\(([^)]+)\)/g;
const INLINE_BOMB_TOKEN_THRESHOLD = 1500;
const DEFAULT_ESTIMATED_TOKENS_PER_TOOL = 650;
const HOOK_EVENT_NAMES = [
  "SessionStart",
  "PreToolUse",
  "PostToolUse",
  "PreInvocation",
  "PostInvocation",
  "Stop"
];

/**
 * Estimate token count for mixed Chinese/English text.
 * CJK characters are estimated at ~1.5 chars/token, all other chars at ~4 chars/token.
 *
 * @param {string} text
 * @returns {number}
 */
export function estimateMixedTokens(text) {
  if (typeof text !== "string" || text.length === 0) return 0;
  const cjkMatches = text.match(CJK_CHAR_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = text.length - cjkCount;
  return Math.max(0, Math.ceil(cjkCount / 1.5 + otherCount / 4));
}

function isSafeSegment(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  if (value === "." || value === "..") return false;
  return !/[\\/]/.test(value);
}

function isDirectoryEntry(parentDir, dirent) {
  if (dirent.isDirectory()) return true;
  if (dirent.isSymbolicLink()) {
    try {
      return statSync(join(parentDir, dirent.name)).isDirectory();
    } catch {
      return false;
    }
  }
  return false;
}

function expandHomePath(rawPath, homeDir = homedir()) {
  if (typeof rawPath !== "string") return "";
  const trimmed = rawPath.trim();
  if (trimmed === "~") return homeDir;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(homeDir, trimmed.slice(2));
  }
  return trimmed;
}

function stripJsonCommentsAndTrailingCommas(raw) {
  let text = String(raw ?? "");
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }

  let out = "";
  let i = 0;
  const len = text.length;
  let inString = false;
  while (i < len) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        if (i + 1 < len) {
          out += text[i + 1];
          i += 2;
          continue;
        }
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      i += 2;
      while (i < len && text[i] !== "\n" && text[i] !== "\r") {
        i += 1;
      }
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < len && !(text[i] === "*" && text[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }

  let cleaned = "";
  inString = false;
  for (let j = 0; j < out.length; j++) {
    const ch = out[j];
    if (inString) {
      cleaned += ch;
      if (ch === "\\") {
        if (j + 1 < out.length) {
          cleaned += out[j + 1];
          j += 1;
        }
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let k = j + 1;
      while (k < out.length && /\s/.test(out[k])) k += 1;
      if (k < out.length && (out[k] === "}" || out[k] === "]")) {
        continue;
      }
    }
    cleaned += ch;
  }
  return cleaned;
}

/**
 * Parse a JSON / JSONC file loosely: strips UTF-8 BOM, block comments (`/* ... *\/`),
 * line comments (`// ...`), and trailing commas (`, }` / `, ]`) before `JSON.parse`.
 *
 * @param {string} filePath
 */
export function readJsonLoose(filePath) {
  const raw = readFileSync(filePath, "utf8");
  return JSON.parse(stripJsonCommentsAndTrailingCommas(raw));
}

function readJsonStrict(filePath) {
  return readJsonLoose(filePath);
}

function readJsonSafe(filePath, fallback = null, parseErrors = null) {
  try {
    if (!filePath || !existsSync(filePath)) return fallback;
    return readJsonLoose(filePath);
  } catch (err) {
    if (Array.isArray(parseErrors)) {
      parseErrors.push({
        file: sanitizePath(filePath),
        error: String(err?.message || err)
      });
    }
    return fallback;
  }
}

function getMcpServersMap(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
  const primary =
    doc.mcpServers && typeof doc.mcpServers === "object" && !Array.isArray(doc.mcpServers)
      ? doc.mcpServers
      : null;
  const secondary =
    doc.servers && typeof doc.servers === "object" && !Array.isArray(doc.servers)
      ? doc.servers
      : null;
  if (primary && Object.keys(primary).length > 0) return primary;
  if (secondary) return secondary;
  return primary;
}

/**
 * Losslessly write a JSON object with sibling `.bak` backup and atomic rename
 * (with Windows file-lock fallback to direct `writeFileSync`).
 */
function writeJsonAtomicWithBackup(filePath, dataObj) {
  const parent = dirname(filePath);
  mkdirSync(parent, { recursive: true });

  let backupPath = null;
  if (existsSync(filePath)) {
    backupPath = `${filePath}.bak`;
    copyFileSync(filePath, backupPath);
  }

  const serialized = JSON.stringify(dataObj, null, 2) + "\n";
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmpPath, serialized, "utf8");
  try {
    renameSync(tmpPath, filePath);
  } catch {
    writeFileSync(filePath, serialized, "utf8");
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors on locked temp files.
    }
  }
  return backupPath;
}

/**
 * Losslessly write a UTF-8 text/Markdown file with sibling `.bak` backup and atomic rename.
 */
function writeTextAtomicWithBackup(filePath, text) {
  const parent = dirname(filePath);
  mkdirSync(parent, { recursive: true });

  let backupPath = null;
  if (existsSync(filePath)) {
    backupPath = `${filePath}.bak`;
    copyFileSync(filePath, backupPath);
  }

  const content = String(text ?? "");
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmpPath, content, "utf8");
  try {
    renameSync(tmpPath, filePath);
  } catch {
    writeFileSync(filePath, content, "utf8");
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors on locked temp files.
    }
  }
  return backupPath;
}

const PROTECTED_PLUGIN_IDS = Object.freeze(["gemini-pulse", "theme-canvas"]);

function isPathWithinDir(targetPath, parentDir) {
  if (!targetPath || !parentDir) return false;
  const resolvedTarget = resolve(String(targetPath));
  const resolvedParent = resolve(String(parentDir));
  return resolvedTarget === resolvedParent || resolvedTarget.startsWith(resolvedParent + sep);
}

function normalizeRuleFilename(rawName) {
  const trimmed = String(rawName || "").trim();
  if (!trimmed) throw new Error("规则文件名不能为空");
  const withExt = trimmed.toLowerCase().endsWith(".md") ? trimmed : `${trimmed}.md`;
  if (!isSafeSegment(withExt) || withExt.startsWith(".")) {
    throw new Error(`非法规则文件名: ${rawName}`);
  }
  return withExt;
}

function normalizeFolderSlug(rawName, label = "名称") {
  const trimmed = String(rawName || "").trim();
  if (!trimmed) throw new Error(`${label}不能为空`);
  if (!isSafeSegment(trimmed) || trimmed.startsWith(".") || /\s/.test(trimmed)) {
    throw new Error(`${label}仅支持字母、数字、连字符或下划线，且不能包含路径分隔符或空格: ${rawName}`);
  }
  return trimmed;
}

function moveDirToTrash(targetDir, trashFolderName) {
  const resolved = resolve(targetDir);
  const parentDir = dirname(resolved);
  const base = basename(resolved);
  const trashParent = join(parentDir, trashFolderName);
  mkdirSync(trashParent, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const trashPath = join(trashParent, `${base}.${stamp}`);
  renameSync(resolved, trashPath);
  return trashPath;
}

function parseMarkdownFrontmatter(content) {
  if (typeof content !== "string") return { meta: {}, body: "" };
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: content };
  const rawYaml = match[1];
  const body = match[2];
  const meta = {};
  let currentKey = null;
  for (const line of rawYaml.split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (kv) {
      currentKey = kv[1];
      const val = kv[2].trim();
      if (val && val !== ">-" && val !== "|") {
        meta[currentKey] = val.replace(/^["']|["']$/g, "");
      } else {
        meta[currentKey] = "";
      }
    } else if (currentKey && /^\s+/.test(line)) {
      const cont = line.trim();
      if (cont) {
        meta[currentKey] = meta[currentKey] ? `${meta[currentKey]} ${cont}` : cont;
      }
    }
  }
  return { meta, body };
}

function resolveDefaultAgyDir(homeDir, explicitHomeOverride) {
  if (!explicitHomeOverride) {
    const explicit = String(process.env.ANTIGRAVITY_APP_DATA_DIR || "").trim();
    if (explicit && existsSync(explicit)) return explicit;

    const sidecarData = String(process.env.ANTIGRAVITY_SIDECAR_DATA_DIR || "").trim();
    if (sidecarData) {
      let cur = resolve(sidecarData);
      for (let i = 0; i < 4; i++) {
        if (existsSync(join(cur, "brain")) || existsSync(join(cur, "conversation_summaries.db"))) {
          return cur;
        }
        const parent = dirname(cur);
        if (parent === cur) break;
        cur = parent;
      }
    }
  }

  const geminiDir = join(homeDir, ".gemini");
  const candidates = [];
  if (existsSync(geminiDir)) {
    try {
      for (const ent of readdirSync(geminiDir, { withFileTypes: true })) {
        const lower = ent.name.toLowerCase();
        if (!ent.isDirectory() || !lower.startsWith("antigravity")) continue;
        if (lower.includes("backup") || lower.endsWith("-ide")) continue;
        const full = join(geminiDir, ent.name);
        const db = join(full, "conversation_summaries.db");
        const brain = join(full, "brain");
        const mcp = join(full, "mcp");
        if (!existsSync(db) && !existsSync(brain) && !existsSync(mcp)) continue;
        let mtime = 0;
        try { if (existsSync(db)) mtime = Math.max(mtime, statSync(db).mtimeMs); } catch {}
        try { if (existsSync(brain)) mtime = Math.max(mtime, statSync(brain).mtimeMs); } catch {}
        try { if (existsSync(mcp)) mtime = Math.max(mtime, statSync(mcp).mtimeMs); } catch {}
        candidates.push({ full, mtime });
      }
    } catch {}
  }
  if (candidates.length > 0) {
    candidates.sort((a, b) => b.mtime - a.mtime);
    return candidates[0].full;
  }
  return join(geminiDir, "antigravity");
}

function extractHookEventNames(hooksJson) {
  if (!hooksJson || typeof hooksJson !== "object" || Array.isArray(hooksJson)) return [];
  const found = new Set();

  for (const [key, val] of Object.entries(hooksJson)) {
    if (HOOK_EVENT_NAMES.includes(key) && Array.isArray(val)) {
      found.add(key);
      continue;
    }
    if (val && typeof val === "object" && !Array.isArray(val)) {
      if (val.enabled === false) continue;
      for (const ev of HOOK_EVENT_NAMES) {
        if (Array.isArray(val[ev]) && val[ev].length > 0) {
          found.add(ev);
        }
      }
    }
  }
  return Array.from(found);
}

function matchesRuleExclude(filename, excludeList) {
  if (!Array.isArray(excludeList) || excludeList.length === 0) return false;
  const relPath = `.agents/rules/${filename}`;
  const stem = filename.replace(/\.md$/i, "");
  for (const rawPattern of excludeList) {
    if (typeof rawPattern !== "string" || !rawPattern.trim()) continue;
    const pat = rawPattern.trim();
    if (pat === filename || pat === relPath || pat === stem) return true;
    try {
      const re = new RegExp(`^(?:${pat})$`);
      if (re.test(filename) || re.test(relPath) || re.test(stem)) return true;
    } catch {
      // Ignore malformed regex entries in exclude list.
    }
  }
  return false;
}

/**
 * Scan a Markdown rule file line-by-line for `@[label](path)` inline file embeds
 * that silently expand large payloads into every rule budget.
 *
 * @param {string} filePath
 * @param {string} [baseDir]
 * @param {{ homeDir?: string }} [opts]
 * @returns {Array<{
 *   line: number,
 *   label: string,
 *   targetPath: string,
 *   resolvedPath: string | null,
 *   exists: boolean,
 *   tokens: number,
 *   isBomb: boolean,
 *   suggestion: string
 * }>}
 */
export function scanRuleInlineBombs(filePath, baseDir = "", opts = {}) {
  if (!filePath || !existsSync(filePath)) return [];
  let content = "";
  try {
    if (!statSync(filePath).isFile()) return [];
    content = readFileSync(filePath, "utf8");
  } catch {
    return [];
  }

  const homeDir = opts.homeDir || homedir();
  const fileDir = dirname(filePath);
  const results = [];
  const lines = content.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx++) {
    const lineText = lines[idx];
    INLINE_BOMB_RE.lastIndex = 0;
    let match;
    while ((match = INLINE_BOMB_RE.exec(lineText)) !== null) {
      const label = match[1];
      const rawTarget = (match[2] || "").trim();
      let resolvedPath = null;
      let exists = false;
      let tokens = 0;

      const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawTarget);
      if (rawTarget && !isUrl) {
        try {
          const expanded = expandHomePath(rawTarget, homeDir);
          if (isAbsolute(expanded)) {
            resolvedPath = resolve(expanded);
          } else {
            const fromFile = resolve(fileDir, expanded);
            if (existsSync(fromFile)) {
              resolvedPath = fromFile;
            } else if (baseDir) {
              const fromBase = resolve(baseDir, expanded);
              resolvedPath = existsSync(fromBase) ? fromBase : fromFile;
            } else {
              resolvedPath = fromFile;
            }
          }

          if (resolvedPath && existsSync(resolvedPath)) {
            const st = statSync(resolvedPath);
            if (st.isFile()) {
              exists = true;
              const targetContent = readFileSync(resolvedPath, "utf8");
              tokens = estimateMixedTokens(targetContent);
            }
          }
        } catch {
          exists = false;
          tokens = 0;
        }
      }

      const cleanTarget = rawTarget.split(/[?#]/)[0];
      const baseName = basename(cleanTarget || resolvedPath || label || "file");
      results.push({
        line: idx + 1,
        label,
        targetPath: rawTarget,
        resolvedPath,
        exists,
        tokens,
        isBomb: tokens >= INLINE_BOMB_TOKEN_THRESHOLD,
        suggestion: `@${baseName}`
      });
    }
  }

  return results;
}

const BUILTIN_PRESETS = Object.freeze([
  {
    id: "ultra_eco",
    name: "极致省流",
    description: "关闭非必要 MCP、全部 eager 切 lazy、仅保留基础问答",
    builtIn: true
  },
  {
    id: "code_focus",
    name: "专注写码",
    description: "保留代码/Git/终端/搜索类工具，关闭重型/非代码 MCP 与 eager",
    builtIn: true
  },
  {
    id: "full_power",
    name: "全量火力",
    description: "恢复全部已配置 MCP/Skills/Rules（仍保留高危内联规则安全提示）",
    builtIn: true
  }
]);

const CODE_FOCUS_KEYWORD_RE =
  /(?:git|github|gitlab|code|repo|fs|filesystem|file|term|shell|bash|exec|search|ripgrep|grep|lsp|lint|test|ide|dev|context7|docs)/i;

function getPresetsFilePath(dataDir) {
  if (!dataDir) {
    throw new Error("dataDir is required for presets storage");
  }
  return join(dataDir, "presets.json");
}

function readCustomPresetsFile(dataDir, parseErrors = null) {
  const filePath = getPresetsFilePath(dataDir);
  const parsed = readJsonSafe(filePath, { presets: [] }, parseErrors);
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.presets)) return parsed.presets;
  return [];
}

/**
 * List built-in and custom presets.
 *
 * @param {string} [dataDir]
 * @param {{ parseErrors?: Array<{ file: string, error: string }> }} [opts]
 */
export function listPresets(dataDir, opts = {}) {
  const custom = dataDir
    ? readCustomPresetsFile(dataDir, opts.parseErrors || null).map((p) => ({ ...p, builtIn: false }))
    : [];
  return [...BUILTIN_PRESETS.map((p) => ({ ...p })), ...custom];
}

/**
 * Save a custom preset snapshot to `<dataDir>/presets.json`.
 */
export function saveCustomPreset({ name, description = "", snapshot, dataDir }) {
  if (!name || typeof name !== "string" || !name.trim()) {
    throw new Error("Preset name is required");
  }
  if (!dataDir) {
    throw new Error("dataDir is required to save custom preset");
  }
  const filePath = getPresetsFilePath(dataDir);
  const existing = readCustomPresetsFile(dataDir);
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "preset";
  const id = `custom_${slug}_${Date.now().toString(36)}`;
  const entry = {
    id,
    name: name.trim(),
    description: String(description || "").trim(),
    builtIn: false,
    createdAt: new Date().toISOString(),
    snapshot: snapshot && typeof snapshot === "object" ? snapshot : {}
  };
  const nextList = [...existing, entry];
  const backupPath = writeJsonAtomicWithBackup(filePath, { version: 1, presets: nextList });
  return { ok: true, preset: entry, backupPath, configPath: filePath };
}

/**
 * Delete a custom preset by ID from `<dataDir>/presets.json`.
 */
export function deleteCustomPreset({ presetId, dataDir }) {
  if (!presetId) throw new Error("presetId is required");
  if (BUILTIN_PRESETS.some((p) => p.id === presetId)) {
    throw new Error(`Cannot delete built-in preset: ${presetId}`);
  }
  if (!dataDir) {
    throw new Error("dataDir is required to delete custom preset");
  }
  const filePath = getPresetsFilePath(dataDir);
  const existing = readCustomPresetsFile(dataDir);
  const nextList = existing.filter((p) => p.id !== presetId);
  const removed = nextList.length !== existing.length;
  const backupPath = removed
    ? writeJsonAtomicWithBackup(filePath, { version: 1, presets: nextList })
    : null;
  return { ok: removed, presetId, removed, backupPath, configPath: filePath };
}

/**
 * Abstract base class for cross-platform AI harness configuration adapters.
 */
export class IPlatformConfigAdapter {
  constructor(opts = {}) {
    this.id = "base";
    this.name = "Base Platform";
    this.nativeDisabled = false;
    this.homeDir = opts.homeDir || homedir();
    this.workspaceDir = opts.workspaceDir || "";
  }

  // eslint-disable-next-line no-unused-vars
  getConfigPaths(workspaceDir = this.workspaceDir) {
    throw new Error(`${this.constructor.name}.getConfigPaths() not implemented`);
  }

  detect() {
    throw new Error(`${this.constructor.name}.detect() not implemented`);
  }

  // eslint-disable-next-line no-unused-vars
  scanMcpServers(workspaceDir = this.workspaceDir) {
    throw new Error(`${this.constructor.name}.scanMcpServers() not implemented`);
  }

  // eslint-disable-next-line no-unused-vars
  setMcpServerDisabled(params) {
    return {
      ok: false,
      supported: false,
      platform: this.id,
      reason: `setMcpServerDisabled is not supported on ${this.name}`
    };
  }

  // eslint-disable-next-line no-unused-vars
  setMcpEnabledTools(params) {
    return {
      ok: false,
      supported: false,
      platform: this.id,
      reason: `setMcpEnabledTools is not supported on ${this.name}`
    };
  }

  // eslint-disable-next-line no-unused-vars
  setMcpEager(params) {
    return {
      ok: false,
      supported: false,
      platform: this.id,
      reason: `setMcpEager is not supported on ${this.name}`
    };
  }
}

function scanJsonMcpServersFromFile(filePath, scope, extra = {}) {
  const doc = readJsonSafe(filePath, null, extra.parseErrors || null);
  const serversMap = getMcpServersMap(doc);
  if (!serversMap) {
    return [];
  }
  const servers = [];
  for (const [serverName, cfg] of Object.entries(serversMap)) {
    if (!cfg || typeof cfg !== "object") continue;
    const isShadow = Boolean(extra.shadowDisabled);
    const disabled = isShadow ? true : Boolean(cfg.disabled);
    const eager = Boolean(cfg.eager);
    const enabledTools = Array.isArray(cfg.enabledTools) ? [...cfg.enabledTools] : null;
    const toolCount = enabledTools ? enabledTools.length : 1;
    const estTokens = toolCount * DEFAULT_ESTIMATED_TOKENS_PER_TOOL;
    servers.push({
      name: serverName,
      scope,
      pluginName: extra.pluginName || null,
      configPath: filePath,
      disabled,
      shadowDisabled: isShadow,
      eager,
      enabledTools,
      transport: cfg.url || cfg.serverUrl ? "http" : "stdio",
      command: cfg.command || null,
      url: cfg.url || cfg.serverUrl || null,
      tools: [],
      toolCount,
      activeToolCount: disabled ? 0 : toolCount,
      estimated: true,
      totalSchemaTokens: estTokens,
      activeSchemaTokens: disabled ? 0 : estTokens,
      eagerContextTokens: !disabled && eager ? estTokens : 0
    });
  }
  return servers;
}

function toggleShadowMcpServer({ activePath, shadowPath, serverName, disabled }) {
  if (!activePath || !shadowPath) {
    return { ok: false, supported: false, reason: "Missing active or shadow config path" };
  }
  const activeDoc = existsSync(activePath) ? readJsonStrict(activePath) : { mcpServers: {} };
  const shadowDoc = existsSync(shadowPath) ? readJsonStrict(shadowPath) : { mcpServers: {} };

  if (!activeDoc.mcpServers || typeof activeDoc.mcpServers !== "object") activeDoc.mcpServers = {};
  if (!shadowDoc.mcpServers || typeof shadowDoc.mcpServers !== "object") shadowDoc.mcpServers = {};

  if (disabled) {
    const entry = activeDoc.mcpServers[serverName];
    if (!entry) {
      if (shadowDoc.mcpServers[serverName]) {
        return { ok: true, serverName, disabled: true, changed: false, savedTokensDelta: 0 };
      }
      throw new Error(`MCP server "${serverName}" not found in ${activePath}`);
    }
    shadowDoc.mcpServers[serverName] = entry;
    delete activeDoc.mcpServers[serverName];
    const shadowBackup = writeJsonAtomicWithBackup(shadowPath, shadowDoc);
    const activeBackup = writeJsonAtomicWithBackup(activePath, activeDoc);
    return {
      ok: true,
      serverName,
      disabled: true,
      changed: true,
      savedTokensDelta: DEFAULT_ESTIMATED_TOKENS_PER_TOOL,
      backupPath: activeBackup || shadowBackup,
      configPath: activePath,
      shadowPath
    };
  }

  const entry = shadowDoc.mcpServers[serverName];
  if (!entry) {
    if (activeDoc.mcpServers[serverName]) {
      return { ok: true, serverName, disabled: false, changed: false, savedTokensDelta: 0 };
    }
    throw new Error(`MCP server "${serverName}" not found in shadow config ${shadowPath}`);
  }
  activeDoc.mcpServers[serverName] = entry;
  delete shadowDoc.mcpServers[serverName];
  const activeBackup = writeJsonAtomicWithBackup(activePath, activeDoc);
  const shadowBackup = writeJsonAtomicWithBackup(shadowPath, shadowDoc);
  return {
    ok: true,
    serverName,
    disabled: false,
    changed: true,
    savedTokensDelta: -DEFAULT_ESTIMATED_TOKENS_PER_TOOL,
    backupPath: activeBackup || shadowBackup,
    configPath: activePath,
    shadowPath
  };
}

/**
 * Full lossless configuration adapter for Antigravity (`~/.gemini/config` & `.agents/`).
 */
export class AntigravityAdapter extends IPlatformConfigAdapter {
  constructor(opts = {}) {
    super(opts);
    this.id = "antigravity";
    this.name = "Antigravity";
    this.nativeDisabled = true;

    const explicitHome = typeof opts.homeDir === "string" && opts.homeDir.length > 0;
    const envHome = String(process.env.HOME || process.env.USERPROFILE || "").trim();
    this.isolatedHome =
      Boolean(opts.isolatedHome) ||
      process.env.AGY_TEST_ISOLATED_HOME === "1" ||
      process.env.ANTIGRAVITY_TEST_ISOLATED === "1" ||
      (explicitHome && envHome !== "" && resolve(opts.homeDir) !== resolve(envHome)) ||
      (explicitHome && envHome === "");
    this.homeDir = opts.homeDir || homedir();
    this.explicitConfigDir = typeof opts.configDir === "string" && opts.configDir.length > 0 ? opts.configDir : "";
    this.configDir = this.explicitConfigDir || join(this.homeDir, ".gemini", "config");
    this.agyDir = opts.agyDir || resolveDefaultAgyDir(this.homeDir, explicitHome);
    this.workspaceDir = opts.workspaceDir || "";
    this.dataDir =
      opts.dataDir ||
      (!explicitHome && !opts.agyDir && process.env.ANTIGRAVITY_SIDECAR_DATA_DIR
        ? process.env.ANTIGRAVITY_SIDECAR_DATA_DIR
        : join(this.agyDir, "sidecar_data", "gemini-pulse"));
  }

  _getConfigRoots(workspaceDir = this.workspaceDir) {
    const roots = resolveGeminiConfigRoots(workspaceDir, {
      homeDir: this.isolatedHome ? this.homeDir : undefined,
      isolatedHome: this.isolatedHome
    });
    if (this.explicitConfigDir) {
      const primaryHomeResolved = resolve(this.homeDir);
      const customCfg = resolve(this.explicitConfigDir);
      for (const r of roots) {
        if (r.kind === "home" && resolve(r.homeDir) === primaryHomeResolved) {
          r.configDir = customCfg;
          r.configJson = join(customCfg, "config.json");
          r.mcpConfig = join(customCfg, "mcp_config.json");
          r.rulesDir = join(customCfg, "rules");
          r.workflowsDir = join(customCfg, "global_workflows");
          r.skillsDir = join(customCfg, "skills");
          r.disabledSkillsDir = join(customCfg, ".skills-disabled");
          r.globalSkillsDir = join(customCfg, "global_skills");
          r.pluginsDir = join(customCfg, "plugins");
          if (Array.isArray(r.geminiSubDirs) && r.geminiSubDirs.length > 0) {
            r.geminiSubDirs[0] = buildGeminiSubDirEntry(customCfg, "config");
          }
        }
      }
    }
    return roots;
  }

  getConfigPaths(workspaceDir = this.workspaceDir) {
    const ws = workspaceDir || "";
    return {
      homeDir: this.homeDir,
      agyDir: this.agyDir,
      configDir: this.configDir,
      dataDir: this.dataDir,
      globalConfig: join(this.configDir, "config.json"),
      globalMcpConfig: join(this.configDir, "mcp_config.json"),
      globalRulesDir: join(this.configDir, "rules"),
      globalSkillsDir: join(this.configDir, "skills"),
      globalDisabledSkillsDir: join(this.configDir, ".skills-disabled"),
      globalPluginsDir: join(this.configDir, "plugins"),
      globalAgentsMd: join(this.homeDir, ".gemini", "AGENTS.md"),
      globalGeminiMd: join(this.homeDir, ".gemini", "GEMINI.md"),
      mcpSchemaCacheDir: join(this.agyDir, "mcp"),
      workspaceDir: ws || null,
      workspaceMcpConfig: ws ? join(ws, ".agents", "mcp_config.json") : null,
      workspaceRulesDir: ws ? join(ws, ".agents", "rules") : null,
      workspaceRulesJson: ws ? join(ws, ".agents", "rules.json") : null,
      workspaceSkillsDir: ws ? join(ws, ".agents", "skills") : null,
      workspaceDisabledSkillsDir: ws ? join(ws, ".agents", ".skills-disabled") : null,
      workspacePluginsDir: ws ? join(ws, ".agents", "plugins") : null,
      workspaceAgentsMd: ws ? join(ws, "AGENTS.md") : null,
      workspaceGeminiMd: ws ? join(ws, "GEMINI.md") : null
    };
  }

  detect() {
    const paths = this.getConfigPaths();
    const detected =
      existsSync(paths.globalConfig) ||
      existsSync(paths.globalMcpConfig) ||
      existsSync(this.configDir) ||
      existsSync(this.agyDir);
    return {
      id: this.id,
      name: this.name,
      detected,
      configPath: existsSync(paths.globalMcpConfig) ? paths.globalMcpConfig : this.configDir,
      nativeDisabled: this.nativeDisabled
    };
  }

  _readGlobalConfig(configJsonPath = null, parseErrors = null) {
    const targetPath = configJsonPath || this.getConfigPaths().globalConfig;
    return readJsonSafe(targetPath, {}, parseErrors);
  }

  _isPluginEnabled(pluginDirName, configJsonPaths = null, parseErrors = null) {
    const paths = Array.isArray(configJsonPaths)
      ? configJsonPaths
      : [configJsonPaths || this.getConfigPaths().globalConfig];
    for (const p of paths) {
      if (!p || !existsSync(p)) continue;
      const cfg = this._readGlobalConfig(p, parseErrors);
      const entry = cfg?.plugins?.[pluginDirName];
      if (entry && typeof entry === "object") {
        return entry.enabled !== false;
      }
    }
    return true;
  }

  _findServerSchemaCacheDir(serverName) {
    const primary = join(this.agyDir, "mcp", serverName);
    if (existsSync(primary)) return primary;
    const roots = this._getConfigRoots(this.workspaceDir);
    for (const root of roots) {
      if (root.kind !== "home" || !root.geminiDir || !existsSync(root.geminiDir)) continue;
      try {
        for (const ent of readdirSync(root.geminiDir, { withFileTypes: true })) {
          const lower = ent.name.toLowerCase();
          if (!ent.isDirectory() || !lower.startsWith("antigravity")) continue;
          if (lower.includes("backup") || lower.endsWith("-ide")) continue;
          const candidate = join(root.geminiDir, ent.name, "mcp", serverName);
          if (existsSync(candidate)) return candidate;
        }
      } catch {}
    }
    return primary;
  }

  _readCachedToolSchemas(serverName) {
    if (!isSafeSegment(serverName)) return [];
    const serverCacheDir = this._findServerSchemaCacheDir(serverName);
    if (!existsSync(serverCacheDir)) return [];
    let entries = [];
    try {
      entries = readdirSync(serverCacheDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const tools = [];
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith(".json")) continue;
      const full = join(serverCacheDir, ent.name);
      try {
        const raw = readFileSync(full, "utf8");
        const bytes = Buffer.byteLength(raw, "utf8");
        const parsed = JSON.parse(raw);
        const toolName = parsed?.name || basename(ent.name, ".json");
        tools.push({
          name: toolName,
          file: ent.name,
          bytes,
          tokens: Math.max(1, Math.ceil(bytes / 3.8)),
          description: typeof parsed?.description === "string" ? parsed.description.slice(0, 160) : "",
          estimated: false
        });
      } catch {
        try {
          const st = statSync(full);
          tools.push({
            name: basename(ent.name, ".json"),
            file: ent.name,
            bytes: st.size,
            tokens: Math.max(1, Math.ceil(st.size / 3.8)),
            description: "",
            estimated: false
          });
        } catch {}
      }
    }
    tools.sort((a, b) => a.name.localeCompare(b.name));
    return tools;
  }

  _computeServerTokenProfile(serverName, cfg) {
    const cachedTools = this._readCachedToolSchemas(serverName);
    const hasCache = cachedTools.length > 0;
    const isDisabled = Boolean(cfg?.disabled);
    const isEager = Boolean(cfg?.eager);
    const hasEnabledToolsFilter = Array.isArray(cfg?.enabledTools);
    const enabledSet = hasEnabledToolsFilter ? new Set(cfg.enabledTools) : null;

    let tools;
    if (hasCache) {
      tools = cachedTools.map((t) => ({
        ...t,
        enabled: !isDisabled && (!enabledSet || enabledSet.has(t.name))
      }));
    } else if (hasEnabledToolsFilter && cfg.enabledTools.length > 0) {
      tools = cfg.enabledTools.map((name) => ({
        name: String(name),
        file: null,
        bytes: 0,
        tokens: DEFAULT_ESTIMATED_TOKENS_PER_TOOL,
        description: "",
        estimated: true,
        enabled: !isDisabled
      }));
    } else {
      tools = [
        {
          name: "(estimated-default)",
          file: null,
          bytes: 0,
          tokens: DEFAULT_ESTIMATED_TOKENS_PER_TOOL,
          description: "",
          estimated: true,
          enabled: !isDisabled
        }
      ];
    }

    const totalSchemaTokens = tools.reduce((acc, t) => acc + t.tokens, 0);
    const selectedTools = enabledSet
      ? tools.filter((t) => enabledSet.has(t.name))
      : tools;
    const selectedSchemaTokens = selectedTools.reduce((acc, t) => acc + t.tokens, 0);
    const activeSchemaTokens = isDisabled ? 0 : selectedSchemaTokens;
    const eagerContextTokens = !isDisabled && isEager ? selectedSchemaTokens : 0;

    return {
      tools,
      allTools: tools,
      estimated: !hasCache,
      toolCount: tools.length,
      activeToolCount: isDisabled ? 0 : selectedTools.length,
      totalSchemaTokens,
      selectedSchemaTokens,
      activeSchemaTokens,
      totalTokens: totalSchemaTokens,
      activeTokens: activeSchemaTokens,
      schemaTokens: isDisabled ? totalSchemaTokens : activeSchemaTokens,
      eagerContextTokens
    };
  }

  _getMcpConfigSources(workspaceDir = this.workspaceDir, opts = {}) {
    const parseErrors = opts.parseErrors || null;
    const roots = this._getConfigRoots(workspaceDir);
    const sources = [];
    const seenPaths = new Set();

    const pushSource = (src) => {
      const resolvedPath = resolve(src.configPath);
      if (seenPaths.has(resolvedPath)) return;
      seenPaths.add(resolvedPath);
      sources.push({ ...src, configPath: resolvedPath });
    };

    for (const root of roots) {
      const subDirs =
        root.kind === "home" && Array.isArray(root.geminiSubDirs) ? root.geminiSubDirs : [root];

      for (const sub of subDirs) {
        if (sub.mcpConfig && existsSync(sub.mcpConfig)) {
          pushSource({
            scope: root.scope,
            scopeLabel: root.scopeLabel,
            pluginName: null,
            configPath: sub.mcpConfig
          });
        }

        if (sub.pluginsDir && existsSync(sub.pluginsDir)) {
          try {
            for (const ent of readdirSync(sub.pluginsDir, { withFileTypes: true })) {
              if (!isDirectoryEntry(sub.pluginsDir, ent) || ent.name.startsWith(".")) continue;
              if (!this._isPluginEnabled(ent.name, [sub.configJson, root.configJson], parseErrors)) {
                continue;
              }
              const pMcp = join(sub.pluginsDir, ent.name, "mcp_config.json");
              if (existsSync(pMcp)) {
                pushSource({
                  scope: "plugin",
                  scopeLabel: getScopeLabel("plugin"),
                  parentScope: root.scope,
                  parentScopeLabel: root.scopeLabel,
                  pluginName: ent.name,
                  configPath: pMcp
                });
              }
            }
          } catch {}
        }
      }
    }

    return sources;
  }

  scanMcpServers(workspaceDir = this.workspaceDir, opts = {}) {
    const parseErrors = opts.parseErrors || null;
    const sources = this._getMcpConfigSources(workspaceDir, { parseErrors });
    const servers = [];

    for (const src of sources) {
      const doc = readJsonSafe(src.configPath, null, parseErrors);
      const serversMap = getMcpServersMap(doc);
      if (!serversMap) {
        continue;
      }
      for (const [serverName, cfg] of Object.entries(serversMap)) {
        if (!cfg || typeof cfg !== "object") continue;
        const profile = this._computeServerTokenProfile(serverName, cfg);
        servers.push({
          name: serverName,
          scope: src.scope,
          scopeLabel: src.scopeLabel || getScopeLabel(src.scope),
          pluginName: src.pluginName,
          configPath: src.configPath,
          disabled: Boolean(cfg.disabled),
          eager: Boolean(cfg.eager),
          enabledTools: Array.isArray(cfg.enabledTools) ? [...cfg.enabledTools] : null,
          transport: cfg.url || cfg.serverUrl ? "http" : "stdio",
          command: cfg.command || null,
          args: Array.isArray(cfg.args) ? [...cfg.args] : null,
          url: cfg.url || cfg.serverUrl || null,
          ...profile
        });
      }
    }

    return servers;
  }

  _resolveMcpTarget({
    scope,
    serverName,
    workspaceDir = this.workspaceDir,
    pluginName = null,
    configPath = null
  }) {
    if (!serverName || typeof serverName !== "string") {
      throw new Error("serverName is required");
    }
    const sources = this._getMcpConfigSources(workspaceDir);
    const hasServer = (cfgPath) => Boolean(getMcpServersMap(readJsonSafe(cfgPath, {}))?.[serverName]);
    let candidate = null;
    if (configPath) {
      const targetResolved = resolve(String(configPath));
      candidate = sources.find(
        (s) => resolve(s.configPath) === targetResolved && hasServer(s.configPath)
      );
    }
    if (!candidate && scope) {
      candidate = sources.find(
        (s) =>
          s.scope === scope &&
          (!pluginName || s.pluginName === pluginName) &&
          hasServer(s.configPath)
      );
    }
    if (!candidate && !configPath && !scope) {
      candidate = sources.find((s) => hasServer(s.configPath));
    } else if (!candidate && configPath && !scope) {
      candidate = sources.find((s) => hasServer(s.configPath));
    }
    if (!candidate) {
      throw new Error(
        `MCP server "${serverName}" not found${scope ? ` in scope "${scope}"` : ""}`
      );
    }
    const doc = readJsonLoose(candidate.configPath);
    const serversMap = getMcpServersMap(doc);
    if (!serversMap || !serversMap[serverName]) {
      throw new Error(`MCP server "${serverName}" missing from ${candidate.configPath}`);
    }
    return { ...candidate, doc, serversMap };
  }

  setMcpServerDisabled({
    scope,
    serverName,
    disabled,
    workspaceDir = this.workspaceDir,
    pluginName = null,
    configPath = null
  }) {
    const target = this._resolveMcpTarget({ scope, serverName, workspaceDir, pluginName, configPath });
    const serverCfg = target.serversMap[serverName];
    const beforeProfile = this._computeServerTokenProfile(serverName, serverCfg);

    const nextDisabled = Boolean(disabled);
    serverCfg.disabled = nextDisabled;

    const afterProfile = this._computeServerTokenProfile(serverName, serverCfg);
    const backupPath = writeJsonAtomicWithBackup(target.configPath, target.doc);
    const savedTokensDelta = beforeProfile.activeSchemaTokens - afterProfile.activeSchemaTokens;

    return {
      ok: true,
      scope: target.scope,
      scopeLabel: target.scopeLabel || getScopeLabel(target.scope),
      pluginName: target.pluginName,
      serverName,
      disabled: nextDisabled,
      savedTokensDelta,
      backupPath,
      configPath: target.configPath
    };
  }

  setMcpEnabledTools({
    scope,
    serverName,
    enabledTools,
    workspaceDir = this.workspaceDir,
    pluginName = null,
    configPath = null
  }) {
    const target = this._resolveMcpTarget({ scope, serverName, workspaceDir, pluginName, configPath });
    const serverCfg = target.serversMap[serverName];
    const beforeProfile = this._computeServerTokenProfile(serverName, serverCfg);
    const cachedTools = this._readCachedToolSchemas(serverName);

    if (enabledTools === null || enabledTools === undefined) {
      delete serverCfg.enabledTools;
    } else {
      if (!Array.isArray(enabledTools)) {
        throw new Error("enabledTools must be an array of tool names or null");
      }
      const uniqueTools = Array.from(new Set(enabledTools.map(String).filter(Boolean)));
      const selectedAllCached =
        cachedTools.length > 0 && cachedTools.every((t) => uniqueTools.includes(t.name));
      if (selectedAllCached) {
        delete serverCfg.enabledTools;
      } else {
        serverCfg.enabledTools = uniqueTools;
      }
    }

    const afterProfile = this._computeServerTokenProfile(serverName, serverCfg);
    const backupPath = writeJsonAtomicWithBackup(target.configPath, target.doc);
    const savedTokensDelta = beforeProfile.activeSchemaTokens - afterProfile.activeSchemaTokens;

    return {
      ok: true,
      scope: target.scope,
      scopeLabel: target.scopeLabel || getScopeLabel(target.scope),
      pluginName: target.pluginName,
      serverName,
      enabledTools: Array.isArray(serverCfg.enabledTools) ? [...serverCfg.enabledTools] : null,
      savedTokensDelta,
      backupPath,
      configPath: target.configPath
    };
  }

  setMcpEager({
    scope,
    serverName,
    eager,
    workspaceDir = this.workspaceDir,
    pluginName = null,
    configPath = null
  }) {
    const target = this._resolveMcpTarget({ scope, serverName, workspaceDir, pluginName, configPath });
    const serverCfg = target.serversMap[serverName];
    const beforeProfile = this._computeServerTokenProfile(serverName, serverCfg);

    const nextEager = Boolean(eager);
    serverCfg.eager = nextEager;

    const afterProfile = this._computeServerTokenProfile(serverName, serverCfg);
    const backupPath = writeJsonAtomicWithBackup(target.configPath, target.doc);
    const savedTokensDelta = beforeProfile.eagerContextTokens - afterProfile.eagerContextTokens;

    return {
      ok: true,
      scope: target.scope,
      scopeLabel: target.scopeLabel || getScopeLabel(target.scope),
      pluginName: target.pluginName,
      serverName,
      eager: nextEager,
      estimatedPerTurnSchemaTokens: afterProfile.selectedSchemaTokens,
      savedTokensDelta,
      backupPath,
      configPath: target.configPath
    };
  }

  scanRuleInlineBombs(filePath, baseDir = this.workspaceDir) {
    return scanRuleInlineBombs(filePath, baseDir, { homeDir: this.homeDir });
  }

  _inspectRuleFile({
    ruleId,
    filePath,
    configPath = null,
    scope,
    scopeLabel = null,
    filename,
    enabled,
    canToggle,
    toggleMethod,
    pluginName = null,
    baseDir,
    homeDir = this.homeDir,
    defaultTrigger = "always_on"
  }) {
    let raw = "";
    let bytes = 0;
    try {
      raw = readFileSync(filePath, "utf8");
      bytes = Buffer.byteLength(raw, "utf8");
    } catch {
      return null;
    }
    const { meta } = parseMarkdownFrontmatter(raw);
    const tokens = estimateMixedTokens(raw);
    const inlineBombs = scanRuleInlineBombs(filePath, baseDir, { homeDir });
    const bombItems = inlineBombs.filter((b) => b.isBomb);
    const inlineBombTokens = bombItems.reduce((acc, b) => acc + b.tokens, 0);
    const resolvedFilePath = resolve(filePath);

    return {
      ruleId,
      name: filename,
      scope,
      scopeLabel: scopeLabel || getScopeLabel(scope),
      pluginName,
      path: resolvedFilePath,
      configPath: configPath ? resolve(configPath) : resolvedFilePath,
      trigger: meta.trigger || defaultTrigger || "always_on",
      description: meta.description || "",
      enabled,
      canToggle,
      toggleMethod,
      bytes,
      tokens,
      inlineRefs: inlineBombs,
      inlineBombs: bombItems,
      hasInlineBomb: bombItems.length > 0,
      inlineBombTokens
    };
  }

  scanRules(workspaceDir = this.workspaceDir, opts = {}) {
    const parseErrors = opts.parseErrors || null;
    const roots = this._getConfigRoots(workspaceDir);
    const rules = [];
    const seenPaths = new Set();

    const pushRule = (item) => {
      if (!item) return;
      const key = resolve(item.path);
      if (seenPaths.has(key)) return;
      seenPaths.add(key);
      rules.push(item);
    };

    for (const root of roots) {
      if (root.kind === "home") {
        for (const [docName, docPath] of [
          ["AGENTS.md", root.agentsMd],
          ["GEMINI.md", root.geminiMd]
        ]) {
          if (docPath && existsSync(docPath)) {
            pushRule(
              this._inspectRuleFile({
                ruleId: `${root.scope}-doc:${docName}`,
                filePath: docPath,
                configPath: docPath,
                scope: root.scope,
                scopeLabel: root.scopeLabel,
                filename: docName,
                enabled: true,
                canToggle: false,
                toggleMethod: "readonly",
                baseDir: dirname(docPath),
                homeDir: root.homeDir
              })
            );
          }
        }

        const subDirs = Array.isArray(root.geminiSubDirs) ? root.geminiSubDirs : [root];
        for (const sub of subDirs) {
          for (const [dirPath, kindPrefix, defaultTrigger] of [
            [sub.rulesDir, "rule", "always_on"],
            [sub.workflowsDir, "workflow", "workflow"]
          ]) {
            if (!dirPath || !existsSync(dirPath)) continue;
            try {
              for (const ent of readdirSync(dirPath, { withFileTypes: true })) {
                if (!ent.isFile()) continue;
                const isMd = ent.name.endsWith(".md");
                const isDisabledMd = ent.name.endsWith(".md.disabled");
                if (!isMd && !isDisabledMd) continue;
                const baseName = isDisabledMd ? ent.name.slice(0, -".disabled".length) : ent.name;
                const fullPath = join(dirPath, ent.name);
                pushRule(
                  this._inspectRuleFile({
                    ruleId: `${root.scope}-${kindPrefix}:${baseName}`,
                    filePath: fullPath,
                    configPath: fullPath,
                    scope: root.scope,
                    scopeLabel: root.scopeLabel,
                    filename: baseName,
                    enabled: isMd,
                    canToggle: true,
                    toggleMethod: "suffix",
                    baseDir: sub.dir || root.configDir,
                    homeDir: root.homeDir,
                    defaultTrigger
                  })
                );
              }
            } catch {}
          }
        }
      } else if (root.kind === "workspace") {
        for (const [docName, docPath] of [
          ["AGENTS.md", root.agentsMd],
          ["GEMINI.md", root.geminiMd]
        ]) {
          if (docPath && existsSync(docPath)) {
            pushRule(
              this._inspectRuleFile({
                ruleId: `workspace-doc:${docName}`,
                filePath: docPath,
                configPath: docPath,
                scope: "workspace",
                scopeLabel: root.scopeLabel,
                filename: docName,
                enabled: true,
                canToggle: false,
                toggleMethod: "readonly",
                baseDir: root.workspaceDir
              })
            );
          }
        }

        if (root.rulesDir && existsSync(root.rulesDir)) {
          const rulesJson = root.rulesJson ? readJsonSafe(root.rulesJson, {}, parseErrors) : {};
          const excludeList = Array.isArray(rulesJson?.exclude) ? rulesJson.exclude : [];
          try {
            for (const ent of readdirSync(root.rulesDir, { withFileTypes: true })) {
              if (!ent.isFile() || !ent.name.endsWith(".md")) continue;
              const excluded = matchesRuleExclude(ent.name, excludeList);
              pushRule(
                this._inspectRuleFile({
                  ruleId: `workspace-rule:${ent.name}`,
                  filePath: join(root.rulesDir, ent.name),
                  configPath: root.rulesJson,
                  scope: "workspace",
                  scopeLabel: root.scopeLabel,
                  filename: ent.name,
                  enabled: !excluded,
                  canToggle: true,
                  toggleMethod: "rules.json",
                  baseDir: root.workspaceDir
                })
              );
            }
          } catch {}
        }
      }

      const pluginDirs =
        root.kind === "home" && Array.isArray(root.geminiSubDirs)
          ? root.geminiSubDirs.map((s) => ({ pluginsDir: s.pluginsDir, configJsons: [s.configJson, root.configJson] }))
          : [{ pluginsDir: root.pluginsDir, configJsons: [root.configJson] }];

      for (const pBucket of pluginDirs) {
        if (!pBucket.pluginsDir || !existsSync(pBucket.pluginsDir)) continue;
        try {
          for (const pEnt of readdirSync(pBucket.pluginsDir, { withFileTypes: true })) {
            if (!isDirectoryEntry(pBucket.pluginsDir, pEnt) || pEnt.name.startsWith(".")) continue;
            const pEnabled = this._isPluginEnabled(pEnt.name, pBucket.configJsons, parseErrors);
            const pRulesDir = join(pBucket.pluginsDir, pEnt.name, "rules");
            if (!existsSync(pRulesDir)) continue;
            for (const rEnt of readdirSync(pRulesDir, { withFileTypes: true })) {
              if (!rEnt.isFile() || !rEnt.name.endsWith(".md")) continue;
              const fullPath = join(pRulesDir, rEnt.name);
              pushRule(
                this._inspectRuleFile({
                  ruleId: `plugin-rule:${pEnt.name}:${rEnt.name}`,
                  filePath: fullPath,
                  configPath: fullPath,
                  scope: "plugin",
                  scopeLabel: getScopeLabel("plugin"),
                  filename: rEnt.name,
                  enabled: pEnabled,
                  canToggle: false,
                  toggleMethod: "plugin",
                  pluginName: pEnt.name,
                  baseDir: join(pBucket.pluginsDir, pEnt.name),
                  homeDir: root.homeDir || this.homeDir
                })
              );
            }
          }
        } catch {}
      }
    }

    return rules;
  }

  setRuleEnabled({
    ruleId,
    enabled,
    workspaceDir = this.workspaceDir,
    scope = null,
    configPath = null,
    path = null
  }) {
    if (!ruleId || typeof ruleId !== "string") {
      throw new Error("ruleId is required");
    }
    const nextEnabled = Boolean(enabled);
    const roots = this._getConfigRoots(workspaceDir);

    let prefixScope = null;
    let entryKind = "rule";
    let filename = ruleId;
    const prefixMatch = ruleId.match(/^(workspace|sandbox|stable-sandbox|global)-(rule|workflow):(.+)$/);
    if (prefixMatch) {
      prefixScope = prefixMatch[1];
      entryKind = prefixMatch[2];
      filename = prefixMatch[3];
    }

    if (!isSafeSegment(filename)) {
      throw new Error(`Invalid rule filename: ${filename}`);
    }

    const effectiveScope = scope || prefixScope;
    const hintPath = path || configPath ? resolve(String(path || configPath)) : "";

    // 1. Workspace .agents/rules/*.md via .agents/rules.json exclude[]
    if (effectiveScope === "workspace" || !effectiveScope) {
      const wsRoots = roots.filter((r) => r.kind === "workspace");
      const targetWs = hintPath
        ? wsRoots.find(
            (r) =>
              (r.rulesJson && resolve(r.rulesJson) === hintPath) ||
              (r.rulesDir && resolve(join(r.rulesDir, filename)) === hintPath)
          ) || wsRoots[0]
        : wsRoots[0];

      const rulePath = targetWs?.rulesDir ? join(targetWs.rulesDir, filename) : "";
      if (rulePath && existsSync(rulePath)) {
        const rulesJsonPath = targetWs.rulesJson;
        const doc = existsSync(rulesJsonPath) ? readJsonStrict(rulesJsonPath) : {};
        if (!Array.isArray(doc.exclude)) doc.exclude = [];

        const wasExcluded = matchesRuleExclude(filename, doc.exclude);
        const ruleTokens = estimateMixedTokens(readFileSync(rulePath, "utf8"));

        if (nextEnabled) {
          const rel = `.agents/rules/${filename}`;
          doc.exclude = doc.exclude.filter((item) => item !== filename && item !== rel);
        } else if (!doc.exclude.includes(filename)) {
          doc.exclude.push(filename);
        }

        const backupPath = writeJsonAtomicWithBackup(rulesJsonPath, doc);
        const changed = wasExcluded === nextEnabled;
        const savedTokensDelta = !changed ? 0 : nextEnabled ? -ruleTokens : ruleTokens;

        return {
          ok: true,
          ruleId: `workspace-rule:${filename}`,
          scope: "workspace",
          scopeLabel: targetWs.scopeLabel,
          enabled: nextEnabled,
          method: "rules.json",
          changed,
          savedTokensDelta,
          backupPath,
          configPath: rulesJsonPath
        };
      }
    }

    // 2. Home ~/.gemini/*/rules/*.md & global_workflows/*.md (sandbox / stable-sandbox / global) via .disabled suffix
    if (effectiveScope !== "workspace") {
      const homeRoots = roots.filter((r) => r.kind === "home" && (!effectiveScope || r.scope === effectiveScope));
      const candidates = [];
      for (const r of homeRoots) {
        const subDirs = Array.isArray(r.geminiSubDirs) ? r.geminiSubDirs : [r];
        for (const sub of subDirs) {
          if (entryKind === "workflow" && sub.workflowsDir) {
            candidates.push({ root: r, dir: sub.workflowsDir, kind: "workflow" });
          } else {
            if (sub.rulesDir) candidates.push({ root: r, dir: sub.rulesDir, kind: "rule" });
            if (sub.workflowsDir) candidates.push({ root: r, dir: sub.workflowsDir, kind: "workflow" });
          }
        }
      }

      if (hintPath) {
        candidates.sort((a, b) => {
          const aAct = resolve(join(a.dir, filename));
          const bAct = resolve(join(b.dir, filename));
          const aMatch = hintPath === aAct || hintPath === `${aAct}.disabled`;
          const bMatch = hintPath === bAct || hintPath === `${bAct}.disabled`;
          return Number(bMatch) - Number(aMatch);
        });
      }

      for (const cand of candidates) {
        const activePath = join(cand.dir, filename);
        const disabledPath = `${activePath}.disabled`;
        if (!existsSync(activePath) && !existsSync(disabledPath)) continue;

        const r = cand.root;
        const resolvedRuleId = `${r.scope}-${cand.kind}:${filename}`;
        if (nextEnabled) {
          if (existsSync(activePath)) {
            return {
              ok: true,
              ruleId: resolvedRuleId,
              scope: r.scope,
              scopeLabel: r.scopeLabel,
              enabled: true,
              method: "suffix",
              changed: false,
              savedTokensDelta: 0,
              backupPath: null,
              configPath: activePath
            };
          }
          const tokens = estimateMixedTokens(readFileSync(disabledPath, "utf8"));
          const backupPath = `${disabledPath}.bak`;
          copyFileSync(disabledPath, backupPath);
          renameSync(disabledPath, activePath);
          return {
            ok: true,
            ruleId: resolvedRuleId,
            scope: r.scope,
            scopeLabel: r.scopeLabel,
            enabled: true,
            method: "suffix",
            changed: true,
            savedTokensDelta: -tokens,
            backupPath,
            configPath: activePath
          };
        }

        if (existsSync(disabledPath)) {
          return {
            ok: true,
            ruleId: resolvedRuleId,
            scope: r.scope,
            scopeLabel: r.scopeLabel,
            enabled: false,
            method: "suffix",
            changed: false,
            savedTokensDelta: 0,
            backupPath: null,
            configPath: disabledPath
          };
        }
        const tokens = estimateMixedTokens(readFileSync(activePath, "utf8"));
        const backupPath = `${activePath}.bak`;
        copyFileSync(activePath, backupPath);
        renameSync(activePath, disabledPath);
        return {
          ok: true,
          ruleId: resolvedRuleId,
          scope: r.scope,
          scopeLabel: r.scopeLabel,
          enabled: false,
          method: "suffix",
          changed: true,
          savedTokensDelta: tokens,
          backupPath,
          configPath: disabledPath
        };
      }
    }

    throw new Error(`Toggleable rule "${ruleId}" not found`);
  }

  scanPlugins(workspaceDir = this.workspaceDir, opts = {}) {
    const parseErrors = opts.parseErrors || null;
    const roots = this._getConfigRoots(workspaceDir);
    const plugins = [];
    const seenDirs = new Set();

    for (const root of roots) {
      const subDirs =
        root.kind === "home" && Array.isArray(root.geminiSubDirs) ? root.geminiSubDirs : [root];
      for (const sub of subDirs) {
        if (!sub.pluginsDir || !existsSync(sub.pluginsDir)) continue;
        let entries = [];
        try {
          entries = readdirSync(sub.pluginsDir, { withFileTypes: true });
        } catch {
          continue;
        }

        for (const ent of entries) {
          if (!isDirectoryEntry(sub.pluginsDir, ent) || ent.name.startsWith(".")) continue;
          const dirName = ent.name;
          const pluginDir = resolve(join(sub.pluginsDir, dirName));
          if (seenDirs.has(pluginDir)) continue;
          seenDirs.add(pluginDir);

          const manifest = readJsonSafe(join(pluginDir, "plugin.json"), {}, parseErrors);
          const enabled = this._isPluginEnabled(dirName, [sub.configJson, root.configJson], parseErrors);
          const effectiveCfgJson =
            sub.configJson && existsSync(sub.configJson)
              ? resolve(sub.configJson)
              : root.configJson
                ? resolve(root.configJson)
                : pluginDir;

          // Hooks
          let hooks = [];
          for (const hp of [join(pluginDir, "hooks.json"), join(pluginDir, "hooks", "hooks.json")]) {
            if (existsSync(hp)) {
              const hJson = readJsonSafe(hp, null, parseErrors);
              hooks = Array.from(new Set([...hooks, ...extractHookEventNames(hJson)]));
            }
          }

          // Rules
          let ruleCount = 0;
          let ruleTokens = 0;
          const pRulesDir = join(pluginDir, "rules");
          if (existsSync(pRulesDir)) {
            try {
              for (const rEnt of readdirSync(pRulesDir, { withFileTypes: true })) {
                if (!rEnt.isFile() || !rEnt.name.endsWith(".md")) continue;
                ruleCount += 1;
                ruleTokens += estimateMixedTokens(readFileSync(join(pRulesDir, rEnt.name), "utf8"));
              }
            } catch {}
          }

          // Skills
          let skillCount = 0;
          let skillTokens = 0;
          const pSkillsDir = join(pluginDir, "skills");
          if (existsSync(pSkillsDir)) {
            try {
              for (const sEnt of readdirSync(pSkillsDir, { withFileTypes: true })) {
                if (!isDirectoryEntry(pSkillsDir, sEnt) || sEnt.name.startsWith(".")) continue;
                const skillMd = join(pSkillsDir, sEnt.name, "SKILL.md");
                if (existsSync(skillMd)) {
                  skillCount += 1;
                  skillTokens += estimateMixedTokens(readFileSync(skillMd, "utf8"));
                }
              }
            } catch {}
          }

          // MCP servers
          let mcpServerCount = 0;
          let mcpServerNames = [];
          const pMcp = readJsonSafe(join(pluginDir, "mcp_config.json"), null, parseErrors);
          const pServersMap = getMcpServersMap(pMcp);
          if (pServersMap) {
            mcpServerNames = Object.keys(pServersMap);
            mcpServerCount = mcpServerNames.length;
          }

          plugins.push({
            id: dirName,
            dirName,
            name: manifest?.name || dirName,
            displayName: manifest?.displayName || manifest?.name || dirName,
            version: manifest?.version || null,
            description: manifest?.description || "",
            scope: root.scope,
            scopeLabel: root.scopeLabel,
            path: pluginDir,
            configPath: effectiveCfgJson,
            enabled,
            canToggle:
              root.scope === "global" ||
              root.scope === "sandbox" ||
              root.scope === "stable-sandbox",
            hooks,
            ruleCount,
            ruleTokens,
            skillCount,
            skillTokens,
            mcpServerCount,
            mcpServerNames
          });
        }
      }
    }

    return plugins;
  }

  scanStandaloneSkills(workspaceDir = this.workspaceDir) {
    const roots = this._getConfigRoots(workspaceDir);
    const skills = [];
    const seenDirs = new Set();

    const scanBucket = (dir, scope, scopeLabel, enabled) => {
      if (!dir || !existsSync(dir)) return;
      let entries = [];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (!isDirectoryEntry(dir, ent) || ent.name.startsWith(".")) continue;
        const skillDir = resolve(join(dir, ent.name));
        if (seenDirs.has(skillDir)) continue;
        seenDirs.add(skillDir);

        const skillMdPath = join(skillDir, "SKILL.md");
        let name = ent.name;
        let description = "";
        let tokens = 0;
        let hasSkillMd = false;
        if (existsSync(skillMdPath)) {
          try {
            const raw = readFileSync(skillMdPath, "utf8");
            hasSkillMd = true;
            tokens = estimateMixedTokens(raw);
            const { meta } = parseMarkdownFrontmatter(raw);
            if (meta.name) name = meta.name;
            if (meta.description) description = meta.description;
          } catch {}
        }
        skills.push({
          id: `${scope}:${ent.name}`,
          dirName: ent.name,
          name,
          description,
          scope,
          scopeLabel: scopeLabel || getScopeLabel(scope),
          enabled,
          hasSkillMd,
          path: skillDir,
          configPath: skillDir,
          tokens
        });
      }
    };

    for (const root of roots) {
      if (root.kind === "home") {
        const subDirs = Array.isArray(root.geminiSubDirs) ? root.geminiSubDirs : [root];
        for (const sub of subDirs) {
          scanBucket(sub.skillsDir, root.scope, root.scopeLabel, true);
          scanBucket(sub.disabledSkillsDir, root.scope, root.scopeLabel, false);
          scanBucket(sub.globalSkillsDir, root.scope, root.scopeLabel, true);
          scanBucket(sub.disabledGlobalSkillsDir, root.scope, root.scopeLabel, false);
        }
        if (Array.isArray(root.extraSkillBuckets)) {
          for (const bucket of root.extraSkillBuckets) {
            scanBucket(bucket.activeDir, root.scope, root.scopeLabel, true);
            scanBucket(bucket.disabledDir, root.scope, root.scopeLabel, false);
          }
        }
      } else {
        scanBucket(root.skillsDir, root.scope, root.scopeLabel, true);
        scanBucket(root.disabledSkillsDir, root.scope, root.scopeLabel, false);
      }
    }

    return skills;
  }

  setPluginOrSkillEnabled({
    kind,
    id,
    enabled,
    workspaceDir = this.workspaceDir,
    scope = null,
    configPath = null,
    path = null
  }) {
    if (!id || typeof id !== "string") {
      throw new Error("id is required");
    }
    const nextEnabled = Boolean(enabled);
    const roots = this._getConfigRoots(workspaceDir);

    if (kind === "plugin") {
      let prefixScope = null;
      let dirName = id;
      if (id.includes(":")) {
        const colonIdx = id.indexOf(":");
        const maybeScope = id.slice(0, colonIdx);
        if (
          maybeScope === "sandbox" ||
          maybeScope === "stable-sandbox" ||
          maybeScope === "global" ||
          maybeScope === "workspace"
        ) {
          prefixScope = maybeScope;
          dirName = id.slice(colonIdx + 1);
        } else {
          dirName = id.split(":").pop();
        }
      }
      if (!isSafeSegment(dirName)) {
        throw new Error(`Invalid plugin id: ${id}`);
      }

      const effectiveScope = scope || prefixScope;
      const homeRoots = roots.filter((r) => r.kind === "home");
      const hintCfg = configPath ? resolve(String(configPath)) : "";
      const hintDir = path ? resolve(String(path)) : "";

      const rootHasPluginDir = (r) => {
        const subDirs = Array.isArray(r.geminiSubDirs) ? r.geminiSubDirs : [r];
        return subDirs.some((sub) => sub.pluginsDir && existsSync(join(sub.pluginsDir, dirName)));
      };

      const rootMatchesHintDir = (r) => {
        const subDirs = Array.isArray(r.geminiSubDirs) ? r.geminiSubDirs : [r];
        return subDirs.some((sub) => sub.pluginsDir && resolve(join(sub.pluginsDir, dirName)) === hintDir);
      };

      const rootMatchesHintCfg = (r) => {
        const subDirs = Array.isArray(r.geminiSubDirs) ? r.geminiSubDirs : [r];
        return (
          (r.configJson && resolve(r.configJson) === hintCfg) ||
          subDirs.some((sub) => sub.configJson && resolve(sub.configJson) === hintCfg)
        );
      };

      let targetRoot = null;
      if (hintCfg) {
        targetRoot = homeRoots.find(rootMatchesHintCfg) || null;
      }
      if (!targetRoot && hintDir) {
        targetRoot = homeRoots.find(rootMatchesHintDir) || null;
      }
      if (!targetRoot && effectiveScope) {
        targetRoot =
          homeRoots.find((r) => r.scope === effectiveScope && rootHasPluginDir(r)) ||
          homeRoots.find((r) => r.scope === effectiveScope) ||
          null;
      }
      if (!targetRoot) {
        targetRoot = homeRoots.find(rootHasPluginDir) || homeRoots[0] || null;
      }

      const targetConfigPath =
        (hintCfg && targetRoot && rootMatchesHintCfg(targetRoot) ? hintCfg : null) ||
        targetRoot?.configJson ||
        this.getConfigPaths(workspaceDir).globalConfig;
      const cfg = existsSync(targetConfigPath) ? readJsonStrict(targetConfigPath) : {};
      if (!cfg.plugins || typeof cfg.plugins !== "object" || Array.isArray(cfg.plugins)) {
        cfg.plugins = {};
      }
      const prevEntry =
        cfg.plugins[dirName] && typeof cfg.plugins[dirName] === "object"
          ? cfg.plugins[dirName]
          : {};
      const wasEnabled = prevEntry.enabled !== false;

      // Losslessly preserve existing fields like installedFrom; never touch userSettings or sidecars.
      cfg.plugins[dirName] = {
        ...prevEntry,
        enabled: nextEnabled
      };

      const backupPath = writeJsonAtomicWithBackup(targetConfigPath, cfg);
      return {
        ok: true,
        kind: "plugin",
        id: dirName,
        scope: targetRoot?.scope || "global",
        scopeLabel: targetRoot?.scopeLabel || getScopeLabel("global"),
        enabled: nextEnabled,
        changed: wasEnabled !== nextEnabled,
        backupPath,
        configPath: targetConfigPath
      };
    }

    if (kind === "skill") {
      let prefixScope = null;
      let dirName = id;
      if (
        id.startsWith("sandbox:") ||
        id.startsWith("stable-sandbox:") ||
        id.startsWith("global:") ||
        id.startsWith("workspace:")
      ) {
        const colonIdx = id.indexOf(":");
        prefixScope = id.slice(0, colonIdx);
        dirName = id.slice(colonIdx + 1);
      }
      if (!isSafeSegment(dirName)) {
        throw new Error(`Invalid skill id: ${id}`);
      }

      const effectiveScope = scope || prefixScope;
      const hintPath = path || configPath ? resolve(String(path || configPath)) : "";
      const candidates = [];
      for (const root of roots) {
        if (effectiveScope && root.scope !== effectiveScope) continue;
        if (root.kind === "home") {
          const subDirs = Array.isArray(root.geminiSubDirs) ? root.geminiSubDirs : [root];
          for (const sub of subDirs) {
            if (sub.skillsDir && sub.disabledSkillsDir) {
              candidates.push({
                scope: root.scope,
                scopeLabel: root.scopeLabel,
                activeDir: sub.skillsDir,
                disabledDir: sub.disabledSkillsDir
              });
            }
            if (sub.globalSkillsDir && sub.disabledGlobalSkillsDir) {
              candidates.push({
                scope: root.scope,
                scopeLabel: root.scopeLabel,
                activeDir: sub.globalSkillsDir,
                disabledDir: sub.disabledGlobalSkillsDir
              });
            }
          }
          if (Array.isArray(root.extraSkillBuckets)) {
            for (const bucket of root.extraSkillBuckets) {
              candidates.push({
                scope: root.scope,
                scopeLabel: root.scopeLabel,
                activeDir: bucket.activeDir,
                disabledDir: bucket.disabledDir
              });
            }
          }
        } else if (root.skillsDir && root.disabledSkillsDir) {
          candidates.push({
            scope: root.scope,
            scopeLabel: root.scopeLabel,
            activeDir: root.skillsDir,
            disabledDir: root.disabledSkillsDir
          });
        }
      }

      // If hintPath matches a specific root's skill dir, prioritize it
      if (hintPath) {
        candidates.sort((a, b) => {
          const aMatch = resolve(join(a.activeDir, dirName)) === hintPath || resolve(join(a.disabledDir, dirName)) === hintPath;
          const bMatch = resolve(join(b.activeDir, dirName)) === hintPath || resolve(join(b.disabledDir, dirName)) === hintPath;
          return Number(bMatch) - Number(aMatch);
        });
      }

      let target = null;
      for (const c of candidates) {
        const aPath = join(c.activeDir, dirName);
        const dPath = join(c.disabledDir, dirName);
        if (existsSync(aPath) || existsSync(dPath)) {
          target = { ...c, activePath: aPath, disabledPath: dPath };
          break;
        }
      }
      if (!target) {
        throw new Error(`Skill "${id}" not found`);
      }

      if (nextEnabled) {
        if (existsSync(target.activePath)) {
          return {
            ok: true,
            kind: "skill",
            id: `${target.scope}:${dirName}`,
            scope: target.scope,
            scopeLabel: target.scopeLabel,
            dirName,
            enabled: true,
            changed: false,
            path: target.activePath,
            configPath: target.activePath
          };
        }
        mkdirSync(target.activeDir, { recursive: true });
        renameSync(target.disabledPath, target.activePath);
        return {
          ok: true,
          kind: "skill",
          id: `${target.scope}:${dirName}`,
          scope: target.scope,
          scopeLabel: target.scopeLabel,
          dirName,
          enabled: true,
          changed: true,
          path: target.activePath,
          configPath: target.activePath
        };
      }

      if (existsSync(target.disabledPath)) {
        return {
          ok: true,
          kind: "skill",
          id: `${target.scope}:${dirName}`,
          scope: target.scope,
          scopeLabel: target.scopeLabel,
          dirName,
          enabled: false,
          changed: false,
          path: target.disabledPath,
          configPath: target.disabledPath
        };
      }
      mkdirSync(target.disabledDir, { recursive: true });
      renameSync(target.activePath, target.disabledPath);
      return {
        ok: true,
        kind: "skill",
        id: `${target.scope}:${dirName}`,
        scope: target.scope,
        scopeLabel: target.scopeLabel,
        dirName,
        enabled: false,
        changed: true,
        path: target.disabledPath,
        configPath: target.disabledPath
      };
    }

    throw new Error(`Unsupported kind "${kind}"; expected "plugin" or "skill"`);
  }

  // ---------------- CRUD Helpers & Operations (MCP / Rules / Skills / Plugins) ----------------

  _resolveWritableRoot(scope = null, workspaceDir = this.workspaceDir) {
    const roots = this._getConfigRoots(workspaceDir);
    if (scope === "workspace") {
      const ws = roots.find((r) => r.kind === "workspace");
      if (!ws) throw new Error("当前未检测到有效项目工作区路径，无法写入项目级配置");
      return ws;
    }
    const homeRoots = roots.filter((r) => r.kind === "home");
    if (scope) {
      const exact = homeRoots.find((r) => r.scope === scope);
      if (exact) return exact;
    }
    return (
      homeRoots.find((r) => r.scope === "sandbox") ||
      homeRoots.find((r) => r.scope === "global") ||
      homeRoots[0] ||
      roots[0] ||
      null
    );
  }

  _getManagedRootDirs(workspaceDir = this.workspaceDir) {
    const roots = this._getConfigRoots(workspaceDir);
    const dirs = [];
    for (const r of roots) {
      if (r.kind === "home") {
        if (r.geminiDir) dirs.push(resolve(r.geminiDir));
        if (r.configDir) dirs.push(resolve(r.configDir));
        if (Array.isArray(r.extraSkillBuckets)) {
          for (const b of r.extraSkillBuckets) {
            if (b.activeDir) dirs.push(resolve(dirname(b.activeDir)));
          }
        }
      } else {
        if (r.configDir) dirs.push(resolve(r.configDir));
        if (r.workspaceDir) dirs.push(resolve(r.workspaceDir));
      }
    }
    return Array.from(new Set(dirs));
  }

  _assertManagedPath(targetPath, workspaceDir = this.workspaceDir) {
    const resolved = resolve(String(targetPath || ""));
    const allowed = this._getManagedRootDirs(workspaceDir);
    if (!allowed.some((d) => isPathWithinDir(resolved, d))) {
      throw new Error("目标路径超出受管配置目录，已拦截操作");
    }
    return resolved;
  }

  // --- MCP CRUD ---

  getMcpServerDetail({
    scope = null,
    serverName,
    pluginName = null,
    configPath = null,
    workspaceDir = this.workspaceDir
  }) {
    const target = this._resolveMcpTarget({ scope, serverName, workspaceDir, pluginName, configPath });
    const cfg = target.serversMap[serverName];
    const profile = this._computeServerTokenProfile(serverName, cfg);
    const isPlugin = target.scope === "plugin";
    return {
      ok: true,
      name: serverName,
      scope: target.scope,
      scopeLabel: target.scopeLabel || getScopeLabel(target.scope),
      pluginName: target.pluginName || null,
      configPath: target.configPath,
      displayPath: sanitizePath(target.configPath),
      canEdit: !isPlugin,
      canDelete: !isPlugin,
      transport: cfg.url || cfg.serverUrl ? "http" : "stdio",
      command: cfg.command || "",
      args: Array.isArray(cfg.args) ? [...cfg.args] : [],
      env: cfg.env && typeof cfg.env === "object" && !Array.isArray(cfg.env) ? { ...cfg.env } : {},
      url: cfg.url || cfg.serverUrl || "",
      headers: cfg.headers && typeof cfg.headers === "object" && !Array.isArray(cfg.headers) ? { ...cfg.headers } : {},
      disabled: Boolean(cfg.disabled),
      eager: Boolean(cfg.eager),
      enabledTools: Array.isArray(cfg.enabledTools) ? [...cfg.enabledTools] : null,
      rawConfig: { ...cfg },
      ...profile
    };
  }

  upsertMcpServer({
    mode = "upsert",
    scope = null,
    serverName,
    originalServerName = null,
    configPath = null,
    config = {},
    replaceRaw = false,
    workspaceDir = this.workspaceDir
  }) {
    const cleanName = String(serverName || "").trim();
    if (!cleanName || !isSafeSegment(cleanName)) {
      throw new Error("MCP 服务名无效（不能包含路径分隔符或为空）");
    }
    if (scope === "plugin") {
      throw new Error("插件内置 MCP 仅支持开关与工具白名单控制，不可在此修改源码");
    }

    let targetPath = "";
    let targetScope = scope || "sandbox";
    let targetScopeLabel = getScopeLabel(targetScope);

    if (mode === "update" && configPath) {
      targetPath = this._assertManagedPath(configPath, workspaceDir);
      const sources = this._getMcpConfigSources(workspaceDir);
      const matchedSrc = sources.find((s) => resolve(s.configPath) === targetPath);
      if (matchedSrc) {
        if (matchedSrc.scope === "plugin") {
          throw new Error("插件内置 MCP 不支持直接修改");
        }
        targetScope = matchedSrc.scope;
        targetScopeLabel = matchedSrc.scopeLabel || getScopeLabel(matchedSrc.scope);
      }
    } else {
      const root = this._resolveWritableRoot(scope, workspaceDir);
      if (!root || !root.mcpConfig) {
        throw new Error("未找到可写入的 mcp_config.json 目标作用域");
      }
      targetPath = resolve(root.mcpConfig);
      targetScope = root.scope;
      targetScopeLabel = root.scopeLabel || getScopeLabel(root.scope);
    }

    const doc = existsSync(targetPath) ? readJsonLoose(targetPath) : { mcpServers: {} };
    let mapKey = "mcpServers";
    if (!doc.mcpServers && doc.servers && typeof doc.servers === "object" && !Array.isArray(doc.servers)) {
      mapKey = "servers";
    }
    if (!doc[mapKey] || typeof doc[mapKey] !== "object" || Array.isArray(doc[mapKey])) {
      doc[mapKey] = {};
    }
    const serversMap = doc[mapKey];

    const origName = originalServerName ? String(originalServerName).trim() : "";
    const isRename = Boolean(origName && origName !== cleanName);

    if (mode === "create" && serversMap[cleanName]) {
      throw new Error(`该作用域已存在同名 MCP 服务 "${cleanName}"`);
    }
    if (isRename && serversMap[cleanName]) {
      throw new Error(`目标名称 "${cleanName}" 已存在，请换一个名称`);
    }

    const prevEntry =
      (origName && serversMap[origName] && typeof serversMap[origName] === "object"
        ? serversMap[origName]
        : serversMap[cleanName] && typeof serversMap[cleanName] === "object"
          ? serversMap[cleanName]
          : {}) || {};

    let nextEntry;
    if (replaceRaw && config && typeof config === "object" && !Array.isArray(config)) {
      nextEntry = { ...config };
    } else {
      const patch = config && typeof config === "object" && !Array.isArray(config) ? config : {};
      nextEntry = { ...prevEntry };
      const transport = patch.transport === "http" ? "http" : patch.transport === "stdio" ? "stdio" : (patch.url ? "http" : "stdio");
      if (transport === "http") {
        const urlVal = String(patch.url || "").trim();
        if (!urlVal) throw new Error("HTTP 模式必须填写远程服务 URL");
        delete nextEntry.command;
        delete nextEntry.args;
        if ("serverUrl" in nextEntry && !("url" in nextEntry)) {
          nextEntry.serverUrl = urlVal;
        } else {
          nextEntry.url = urlVal;
          delete nextEntry.serverUrl;
        }
        if (patch.headers && typeof patch.headers === "object" && !Array.isArray(patch.headers)) {
          if (Object.keys(patch.headers).length > 0) nextEntry.headers = patch.headers;
          else delete nextEntry.headers;
        }
      } else {
        const cmdVal = String(patch.command || "").trim();
        if (!cmdVal) throw new Error("Stdio 模式必须填写启动命令 (command)");
        delete nextEntry.url;
        delete nextEntry.serverUrl;
        delete nextEntry.headers;
        nextEntry.command = cmdVal;
        if (Array.isArray(patch.args)) {
          nextEntry.args = patch.args.map(String).filter((x) => x.length > 0);
        } else if (!Array.isArray(nextEntry.args)) {
          nextEntry.args = [];
        }
        if (patch.env && typeof patch.env === "object" && !Array.isArray(patch.env)) {
          if (Object.keys(patch.env).length > 0) nextEntry.env = patch.env;
          else delete nextEntry.env;
        }
      }
      if (typeof patch.eager === "boolean") nextEntry.eager = patch.eager;
      if (typeof patch.disabled === "boolean") nextEntry.disabled = patch.disabled;
    }

    if (isRename && serversMap[origName]) {
      delete serversMap[origName];
    }
    serversMap[cleanName] = nextEntry;

    const backupPath = writeJsonAtomicWithBackup(targetPath, doc);
    return {
      ok: true,
      mode: mode === "create" ? "create" : "update",
      serverName: cleanName,
      originalServerName: origName || cleanName,
      scope: targetScope,
      scopeLabel: targetScopeLabel,
      configPath: targetPath,
      backupPath
    };
  }

  deleteMcpServer({
    scope = null,
    serverName,
    pluginName = null,
    configPath = null,
    workspaceDir = this.workspaceDir
  }) {
    const target = this._resolveMcpTarget({ scope, serverName, workspaceDir, pluginName, configPath });
    if (target.scope === "plugin") {
      throw new Error("插件内置 MCP 不可单独删除，请改用开关或管理对应插件");
    }
    this._assertManagedPath(target.configPath, workspaceDir);
    delete target.serversMap[serverName];
    const backupPath = writeJsonAtomicWithBackup(target.configPath, target.doc);
    return {
      ok: true,
      deleted: true,
      serverName,
      scope: target.scope,
      scopeLabel: target.scopeLabel || getScopeLabel(target.scope),
      configPath: target.configPath,
      backupPath
    };
  }

  // --- Rules CRUD ---

  _findScannedRule({ ruleId = "", scope = null, configPath = null, path = null, workspaceDir = this.workspaceDir }) {
    const rules = this.scanRules(workspaceDir);
    const hintPath = path || configPath ? resolve(String(path || configPath)) : "";
    if (hintPath) {
      const byPath = rules.find((r) => resolve(r.path) === hintPath);
      if (byPath) return byPath;
    }
    if (ruleId && scope) {
      const byBoth = rules.find((r) => r.ruleId === ruleId && r.scope === scope);
      if (byBoth) return byBoth;
    }
    if (ruleId) {
      const byId = rules.find((r) => r.ruleId === ruleId);
      if (byId) return byId;
    }
    return null;
  }

  getRuleDetail({ ruleId = "", scope = null, configPath = null, path = null, workspaceDir = this.workspaceDir }) {
    const rule = this._findScannedRule({ ruleId, scope, configPath, path, workspaceDir });
    if (!rule) throw new Error(`未找到目标规则 "${ruleId || path || ""}"`);
    this._assertManagedPath(rule.path, workspaceDir);
    const content = readFileSync(rule.path, "utf8");
    const isPlugin = rule.scope === "plugin";
    const isDeletable = !isPlugin && (rule.toggleMethod === "suffix" || rule.toggleMethod === "rules.json");
    return {
      ok: true,
      ...rule,
      displayPath: sanitizePath(rule.path),
      content,
      canEdit: !isPlugin,
      canDelete: isDeletable
    };
  }

  upsertRule({
    mode = "upsert",
    scope = null,
    filename,
    originalPath = null,
    content = "",
    workspaceDir = this.workspaceDir
  }) {
    const cleanName = normalizeRuleFilename(filename);
    const bodyText = String(content ?? "");

    if (mode === "update" && originalPath) {
      const resolvedOrig = this._assertManagedPath(originalPath, workspaceDir);
      if (!existsSync(resolvedOrig)) {
        throw new Error("原规则文件不存在，可能已被移动或删除");
      }
      const isDisabledSuffix = resolvedOrig.endsWith(".md.disabled");
      const origBase = isDisabledSuffix
        ? basename(resolvedOrig).slice(0, -".disabled".length)
        : basename(resolvedOrig);
      const parentDir = dirname(resolvedOrig);
      const isRootDoc =
        (origBase === "AGENTS.md" || origBase === "GEMINI.md") &&
        basename(parentDir) !== "rules" &&
        basename(parentDir) !== "global_workflows";

      if (origBase !== cleanName && !isRootDoc) {
        const nextFilePath = join(parentDir, isDisabledSuffix ? `${cleanName}.disabled` : cleanName);
        const altFilePath = join(parentDir, isDisabledSuffix ? cleanName : `${cleanName}.disabled`);
        if (existsSync(nextFilePath) || existsSync(altFilePath)) {
          throw new Error(`同目录下已存在同名规则 "${cleanName}"`);
        }
        const backupPath = `${resolvedOrig}.bak`;
        copyFileSync(resolvedOrig, backupPath);
        writeTextAtomicWithBackup(nextFilePath, bodyText);
        unlinkSync(resolvedOrig);
        return {
          ok: true,
          mode: "update",
          filename: cleanName,
          path: resolve(nextFilePath),
          displayPath: sanitizePath(nextFilePath),
          tokens: estimateMixedTokens(bodyText),
          backupPath
        };
      }

      const backupPath = writeTextAtomicWithBackup(resolvedOrig, bodyText);
      return {
        ok: true,
        mode: "update",
        filename: origBase,
        path: resolvedOrig,
        displayPath: sanitizePath(resolvedOrig),
        tokens: estimateMixedTokens(bodyText),
        backupPath
      };
    }

    // Create new rule in target scope's rulesDir
    const root = this._resolveWritableRoot(scope, workspaceDir);
    if (!root || !root.rulesDir) {
      throw new Error("未找到可写入的 Rules 目录");
    }
    const targetPath = resolve(join(root.rulesDir, cleanName));
    if (existsSync(targetPath) || existsSync(`${targetPath}.disabled`)) {
      throw new Error(`该作用域已存在同名规则 "${cleanName}"`);
    }
    mkdirSync(root.rulesDir, { recursive: true });
    writeTextAtomicWithBackup(targetPath, bodyText);
    return {
      ok: true,
      mode: "create",
      filename: cleanName,
      scope: root.scope,
      scopeLabel: root.scopeLabel || getScopeLabel(root.scope),
      path: targetPath,
      displayPath: sanitizePath(targetPath),
      tokens: estimateMixedTokens(bodyText)
    };
  }

  deleteRule({ ruleId = "", scope = null, configPath = null, path = null, workspaceDir = this.workspaceDir }) {
    const rule = this._findScannedRule({ ruleId, scope, configPath, path, workspaceDir });
    if (!rule) throw new Error(`未找到目标规则 "${ruleId || path || ""}"`);
    if (rule.scope === "plugin" || (rule.toggleMethod !== "suffix" && rule.toggleMethod !== "rules.json")) {
      throw new Error("项目根文档或插件内建规则受保护，不可在此删除");
    }
    const targetPath = this._assertManagedPath(rule.path, workspaceDir);
    const backupPath = `${targetPath}.bak`;
    if (existsSync(targetPath)) {
      copyFileSync(targetPath, backupPath);
      unlinkSync(targetPath);
    }

    // Clean workspace .agents/rules.json exclude entry if present
    if (rule.scope === "workspace" && rule.configPath && existsSync(rule.configPath)) {
      try {
        const doc = readJsonLoose(rule.configPath);
        if (Array.isArray(doc?.exclude)) {
          const rel = `.agents/rules/${rule.name}`;
          const nextEx = doc.exclude.filter((item) => item !== rule.name && item !== rel);
          if (nextEx.length !== doc.exclude.length) {
            doc.exclude = nextEx;
            writeJsonAtomicWithBackup(rule.configPath, doc);
          }
        }
      } catch {}
    }

    return {
      ok: true,
      deleted: true,
      ruleId: rule.ruleId,
      name: rule.name,
      scope: rule.scope,
      backupPath
    };
  }

  // --- Standalone Skills CRUD ---

  _findScannedSkill({ id = "", scope = null, configPath = null, path = null, workspaceDir = this.workspaceDir }) {
    const skills = this.scanStandaloneSkills(workspaceDir);
    const hintPath = path || configPath ? resolve(String(path || configPath)) : "";
    if (hintPath) {
      const byPath = skills.find((sk) => resolve(sk.path) === hintPath);
      if (byPath) return byPath;
    }
    if (id && scope) {
      const byBoth = skills.find((sk) => (sk.id === id || sk.dirName === id) && sk.scope === scope);
      if (byBoth) return byBoth;
    }
    if (id) {
      const byId = skills.find((sk) => sk.id === id || sk.dirName === id);
      if (byId) return byId;
    }
    return null;
  }

  getSkillDetail({ id = "", scope = null, configPath = null, path = null, workspaceDir = this.workspaceDir }) {
    const sk = this._findScannedSkill({ id, scope, configPath, path, workspaceDir });
    if (!sk) throw new Error(`未找到目标 Skill "${id || path || ""}"`);
    this._assertManagedPath(sk.path, workspaceDir);
    const skillMdPath = join(sk.path, "SKILL.md");
    const content = existsSync(skillMdPath) ? readFileSync(skillMdPath, "utf8") : "";
    return {
      ok: true,
      ...sk,
      displayPath: sanitizePath(sk.path),
      skillMdPath,
      content,
      canEdit: true,
      canDelete: true
    };
  }

  upsertSkill({
    mode = "upsert",
    scope = null,
    dirName,
    originalPath = null,
    name = "",
    description = "",
    content = "",
    workspaceDir = this.workspaceDir
  }) {
    const cleanDir = normalizeFolderSlug(dirName, "Skill 目录标识");
    const rawContent = String(content ?? "");
    const hasFm = /^---\r?\n[\s\S]*?\r?\n---/.test(rawContent);
    const displayTitle = String(name || cleanDir).trim() || cleanDir;
    const descText = String(description || "").trim();
    const finalContent = hasFm
      ? rawContent
      : `---\nname: ${displayTitle}\ndescription: ${descText || "自定义 Antigravity Skill"}\n---\n\n${rawContent || "# " + displayTitle + "\n\n在此编写该技能的使用时机与步骤说明。\n"}`;

    if (mode === "update" && originalPath) {
      const resolvedDir = this._assertManagedPath(originalPath, workspaceDir);
      if (!existsSync(resolvedDir)) {
        throw new Error("原 Skill 目录不存在");
      }
      const skillMdPath = join(resolvedDir, "SKILL.md");
      const backupPath = writeTextAtomicWithBackup(skillMdPath, finalContent);
      return {
        ok: true,
        mode: "update",
        dirName: basename(resolvedDir),
        path: resolvedDir,
        displayPath: sanitizePath(resolvedDir),
        tokens: estimateMixedTokens(finalContent),
        backupPath
      };
    }

    const root = this._resolveWritableRoot(scope, workspaceDir);
    if (!root || !root.skillsDir) {
      throw new Error("未找到可写入的 Skills 目录");
    }
    const targetDir = resolve(join(root.skillsDir, cleanDir));
    const disabledDup = root.disabledSkillsDir ? resolve(join(root.disabledSkillsDir, cleanDir)) : "";
    if (existsSync(targetDir) || (disabledDup && existsSync(disabledDup))) {
      throw new Error(`该作用域已存在同名 Skill "${cleanDir}"`);
    }
    mkdirSync(targetDir, { recursive: true });
    writeTextAtomicWithBackup(join(targetDir, "SKILL.md"), finalContent);
    return {
      ok: true,
      mode: "create",
      id: `${root.scope}:${cleanDir}`,
      dirName: cleanDir,
      scope: root.scope,
      scopeLabel: root.scopeLabel || getScopeLabel(root.scope),
      path: targetDir,
      displayPath: sanitizePath(targetDir),
      tokens: estimateMixedTokens(finalContent)
    };
  }

  deleteSkill({ id = "", scope = null, configPath = null, path = null, workspaceDir = this.workspaceDir }) {
    const sk = this._findScannedSkill({ id, scope, configPath, path, workspaceDir });
    if (!sk) throw new Error(`未找到目标 Skill "${id || path || ""}"`);
    const resolvedDir = this._assertManagedPath(sk.path, workspaceDir);
    const trashPath = moveDirToTrash(resolvedDir, ".skills-trash");
    return {
      ok: true,
      deleted: true,
      id: sk.id,
      dirName: sk.dirName,
      scope: sk.scope,
      trashPath: sanitizePath(trashPath)
    };
  }

  // --- Plugins CRUD ---

  _findScannedPlugin({ id = "", scope = null, configPath = null, path = null, workspaceDir = this.workspaceDir }) {
    const plugins = this.scanPlugins(workspaceDir);
    const hintPath = path ? resolve(String(path)) : "";
    if (hintPath) {
      const byPath = plugins.find((p) => resolve(p.path) === hintPath);
      if (byPath) return byPath;
    }
    if (id && scope) {
      const byBoth = plugins.find((p) => (p.id === id || p.dirName === id) && p.scope === scope);
      if (byBoth) return byBoth;
    }
    if (id) {
      const byId = plugins.find((p) => p.id === id || p.dirName === id);
      if (byId) return byId;
    }
    return null;
  }

  getPluginDetail({ id = "", scope = null, configPath = null, path = null, workspaceDir = this.workspaceDir }) {
    const p = this._findScannedPlugin({ id, scope, configPath, path, workspaceDir });
    if (!p) throw new Error(`未找到目标插件 "${id || path || ""}"`);
    this._assertManagedPath(p.path, workspaceDir);
    const manifestPath = join(p.path, "plugin.json");
    const manifest = existsSync(manifestPath) ? readJsonSafe(manifestPath, {}) : {};
    const isProtected = PROTECTED_PLUGIN_IDS.includes(p.dirName);

    const rulesList = [];
    const pRulesDir = join(p.path, "rules");
    if (existsSync(pRulesDir)) {
      try {
        for (const ent of readdirSync(pRulesDir, { withFileTypes: true })) {
          if (ent.isFile() && ent.name.endsWith(".md")) rulesList.push(ent.name);
        }
      } catch {}
    }

    const skillsList = [];
    const pSkillsDir = join(p.path, "skills");
    if (existsSync(pSkillsDir)) {
      try {
        for (const ent of readdirSync(pSkillsDir, { withFileTypes: true })) {
          if (isDirectoryEntry(pSkillsDir, ent) && !ent.name.startsWith(".")) skillsList.push(ent.name);
        }
      } catch {}
    }

    return {
      ok: true,
      ...p,
      displayPath: sanitizePath(p.path),
      manifestPath,
      manifest: manifest || {},
      rulesList,
      skillsList,
      protected: isProtected,
      canEdit: true,
      canDelete: !isProtected
    };
  }

  upsertPlugin({
    mode = "upsert",
    scope = null,
    dirName,
    originalPath = null,
    name = "",
    displayName = "",
    version = "1.0.0",
    description = "",
    workspaceDir = this.workspaceDir
  }) {
    const cleanDir = normalizeFolderSlug(dirName, "插件目录 ID");
    const cleanName = String(name || cleanDir).trim() || cleanDir;
    const cleanDisplay = String(displayName || cleanName).trim() || cleanName;
    const cleanVer = String(version || "1.0.0").trim() || "1.0.0";
    const cleanDesc = String(description || "").trim();

    if (mode === "update" && originalPath) {
      const resolvedDir = this._assertManagedPath(originalPath, workspaceDir);
      if (!existsSync(resolvedDir)) {
        throw new Error("原插件目录不存在");
      }
      const manifestPath = join(resolvedDir, "plugin.json");
      const prev = existsSync(manifestPath) ? readJsonSafe(manifestPath, {}) : {};
      const nextManifest = {
        ...(prev && typeof prev === "object" && !Array.isArray(prev) ? prev : {}),
        name: cleanName,
        displayName: cleanDisplay,
        version: cleanVer,
        description: cleanDesc
      };
      const backupPath = writeJsonAtomicWithBackup(manifestPath, nextManifest);
      return {
        ok: true,
        mode: "update",
        id: basename(resolvedDir),
        dirName: basename(resolvedDir),
        path: resolvedDir,
        displayPath: sanitizePath(resolvedDir),
        manifest: nextManifest,
        backupPath
      };
    }

    const root = this._resolveWritableRoot(scope, workspaceDir);
    if (!root || !root.pluginsDir) {
      throw new Error("未找到可写入的 Plugins 目录");
    }
    const targetDir = resolve(join(root.pluginsDir, cleanDir));
    if (existsSync(targetDir)) {
      throw new Error(`该作用域已存在同名插件 "${cleanDir}"`);
    }
    mkdirSync(targetDir, { recursive: true });
    const manifest = {
      name: cleanName,
      displayName: cleanDisplay,
      version: cleanVer,
      description: cleanDesc
    };
    writeJsonAtomicWithBackup(join(targetDir, "plugin.json"), manifest);

    // Enable in corresponding config.json if home scope
    if (root.kind === "home" && root.configJson) {
      const cfg = existsSync(root.configJson) ? readJsonSafe(root.configJson, {}) : {};
      if (!cfg.plugins || typeof cfg.plugins !== "object" || Array.isArray(cfg.plugins)) {
        cfg.plugins = {};
      }
      cfg.plugins[cleanDir] = { enabled: true };
      writeJsonAtomicWithBackup(root.configJson, cfg);
    }

    return {
      ok: true,
      mode: "create",
      id: cleanDir,
      dirName: cleanDir,
      scope: root.scope,
      scopeLabel: root.scopeLabel || getScopeLabel(root.scope),
      path: targetDir,
      displayPath: sanitizePath(targetDir),
      manifest
    };
  }

  deletePlugin({ id = "", scope = null, configPath = null, path = null, workspaceDir = this.workspaceDir }) {
    const p = this._findScannedPlugin({ id, scope, configPath, path, workspaceDir });
    if (!p) throw new Error(`未找到目标插件 "${id || path || ""}"`);
    if (PROTECTED_PLUGIN_IDS.includes(p.dirName)) {
      throw new Error(`核心插件 "${p.dirName}" 受保护，不可删除`);
    }
    const resolvedDir = this._assertManagedPath(p.path, workspaceDir);
    const trashPath = moveDirToTrash(resolvedDir, ".plugins-trash");

    // Clean plugins[dirName] entry from config.json if present
    if (p.configPath && p.configPath.endsWith(".json") && existsSync(p.configPath)) {
      try {
        const cfg = readJsonLoose(p.configPath);
        if (cfg?.plugins && typeof cfg.plugins === "object" && p.dirName in cfg.plugins) {
          delete cfg.plugins[p.dirName];
          writeJsonAtomicWithBackup(p.configPath, cfg);
        }
      } catch {}
    }

    return {
      ok: true,
      deleted: true,
      id: p.id,
      dirName: p.dirName,
      scope: p.scope,
      trashPath: sanitizePath(trashPath)
    };
  }

  listPresets(dataDir = this.dataDir, opts = {}) {
    return listPresets(dataDir, opts);
  }

  saveCustomPreset({ name, description = "", snapshot, dataDir = this.dataDir }) {
    const autoSnapshot = snapshot || this._capturePresetSnapshot(this.workspaceDir);
    return saveCustomPreset({ name, description, snapshot: autoSnapshot, dataDir });
  }

  deleteCustomPreset({ presetId, dataDir = this.dataDir }) {
    return deleteCustomPreset({ presetId, dataDir });
  }

  _capturePresetSnapshot(workspaceDir = this.workspaceDir) {
    const mcpServers = {};
    for (const s of this.scanMcpServers(workspaceDir)) {
      const key = `${s.scope}:${s.pluginName || ""}:${s.name}:${s.configPath || ""}`;
      mcpServers[key] = {
        scope: s.scope,
        pluginName: s.pluginName,
        serverName: s.name,
        configPath: s.configPath || null,
        disabled: s.disabled,
        eager: s.eager,
        enabledTools: s.enabledTools
      };
    }
    const skills = {};
    for (const sk of this.scanStandaloneSkills(workspaceDir)) {
      skills[sk.id] = sk.enabled;
    }
    const rules = {};
    for (const r of this.scanRules(workspaceDir)) {
      if (r.canToggle) rules[r.ruleId] = r.enabled;
    }
    const plugins = {};
    for (const p of this.scanPlugins(workspaceDir)) {
      if (p.canToggle) plugins[`${p.scope}:${p.id}`] = p.enabled;
    }
    return { mcpServers, skills, rules, plugins };
  }

  applyPreset({ presetId, workspaceDir = this.workspaceDir, dataDir = this.dataDir }) {
    if (!presetId) throw new Error("presetId is required");
    const allPresets = listPresets(dataDir);
    const preset = allPresets.find((p) => p.id === presetId);
    if (!preset) {
      throw new Error(`Preset "${presetId}" not found`);
    }

    const appliedActions = [];
    const warnings = [];
    const beforeServers = this.scanMcpServers(workspaceDir);
    const beforeRules = this.scanRules(workspaceDir);
    const beforeMcpActive = beforeServers.reduce((acc, s) => acc + s.activeSchemaTokens, 0);
    const beforeMcpEager = beforeServers.reduce((acc, s) => acc + s.eagerContextTokens, 0);
    const beforeRuleActive = beforeRules.filter((r) => r.enabled).reduce((acc, r) => acc + r.tokens, 0);

    const servers = beforeServers;

    if (preset.id === "ultra_eco") {
      for (const s of servers) {
        if (s.eager) {
          this.setMcpEager({
            scope: s.scope,
            pluginName: s.pluginName,
            serverName: s.name,
            configPath: s.configPath,
            eager: false,
            workspaceDir
          });
          appliedActions.push({ type: "mcp_eager", serverName: s.name, eager: false });
        }
        if (!s.disabled) {
          this.setMcpServerDisabled({
            scope: s.scope,
            pluginName: s.pluginName,
            serverName: s.name,
            configPath: s.configPath,
            disabled: true,
            workspaceDir
          });
          appliedActions.push({ type: "mcp_disabled", serverName: s.name, disabled: true });
        }
      }
    } else if (preset.id === "code_focus") {
      for (const s of servers) {
        if (s.eager) {
          this.setMcpEager({
            scope: s.scope,
            pluginName: s.pluginName,
            serverName: s.name,
            configPath: s.configPath,
            eager: false,
            workspaceDir
          });
          appliedActions.push({ type: "mcp_eager", serverName: s.name, eager: false });
        }
        const haystack = [
          s.name,
          s.command || "",
          ...(s.args || []),
          ...s.tools.map((t) => t.name)
        ].join(" ");
        const keepForCoding = CODE_FOCUS_KEYWORD_RE.test(haystack);
        if (s.disabled !== !keepForCoding) {
          this.setMcpServerDisabled({
            scope: s.scope,
            pluginName: s.pluginName,
            serverName: s.name,
            configPath: s.configPath,
            disabled: !keepForCoding,
            workspaceDir
          });
          appliedActions.push({
            type: "mcp_disabled",
            serverName: s.name,
            disabled: !keepForCoding
          });
        }
      }
    } else if (preset.id === "full_power") {
      for (const s of servers) {
        if (s.disabled) {
          this.setMcpServerDisabled({
            scope: s.scope,
            pluginName: s.pluginName,
            serverName: s.name,
            configPath: s.configPath,
            disabled: false,
            workspaceDir
          });
          appliedActions.push({ type: "mcp_disabled", serverName: s.name, disabled: false });
        }
      }
      for (const sk of this.scanStandaloneSkills(workspaceDir)) {
        if (!sk.enabled) {
          this.setPluginOrSkillEnabled({
            kind: "skill",
            id: sk.id,
            scope: sk.scope,
            configPath: sk.configPath,
            enabled: true,
            workspaceDir
          });
          appliedActions.push({ type: "skill_enabled", id: sk.id, enabled: true });
        }
      }
      for (const r of beforeRules) {
        if (r.canToggle && !r.enabled) {
          this.setRuleEnabled({
            ruleId: r.ruleId,
            scope: r.scope,
            configPath: r.configPath,
            path: r.path,
            enabled: true,
            workspaceDir
          });
          appliedActions.push({ type: "rule_enabled", ruleId: r.ruleId, enabled: true });
        }
        if (r.hasInlineBomb) {
          warnings.push(
            `Rule "${r.name}" contains ${r.inlineBombs.length} inline file bomb(s) totaling ~${r.inlineBombTokens} tokens.`
          );
        }
      }
      const postServers = this.scanMcpServers(workspaceDir);
      const totalActiveSchema = postServers.reduce((acc, s) => acc + s.activeSchemaTokens, 0);
      if (totalActiveSchema > 15000) {
        warnings.push(
          `Active MCP schemas total ~${totalActiveSchema} tokens; consider setting heavy servers to lazy (eager: false).`
        );
      }
    } else if (preset.snapshot && typeof preset.snapshot === "object") {
      const snap = preset.snapshot;
      if (snap.mcpServers && typeof snap.mcpServers === "object") {
        for (const entry of Object.values(snap.mcpServers)) {
          if (!entry || !entry.serverName) continue;
          try {
            if (typeof entry.disabled === "boolean") {
              this.setMcpServerDisabled({
                scope: entry.scope,
                pluginName: entry.pluginName || null,
                serverName: entry.serverName,
                configPath: entry.configPath || null,
                disabled: entry.disabled,
                workspaceDir
              });
              appliedActions.push({ type: "mcp_disabled", serverName: entry.serverName, disabled: entry.disabled });
            }
            if (typeof entry.eager === "boolean") {
              this.setMcpEager({
                scope: entry.scope,
                pluginName: entry.pluginName || null,
                serverName: entry.serverName,
                configPath: entry.configPath || null,
                eager: entry.eager,
                workspaceDir
              });
              appliedActions.push({ type: "mcp_eager", serverName: entry.serverName, eager: entry.eager });
            }
            if (Array.isArray(entry.enabledTools) || entry.enabledTools === null) {
              this.setMcpEnabledTools({
                scope: entry.scope,
                pluginName: entry.pluginName || null,
                serverName: entry.serverName,
                configPath: entry.configPath || null,
                enabledTools: entry.enabledTools,
                workspaceDir
              });
              appliedActions.push({ type: "mcp_enabled_tools", serverName: entry.serverName });
            }
          } catch (err) {
            warnings.push(err.message);
          }
        }
      }
      if (snap.skills && typeof snap.skills === "object") {
        for (const [skillId, en] of Object.entries(snap.skills)) {
          try {
            this.setPluginOrSkillEnabled({ kind: "skill", id: skillId, enabled: Boolean(en), workspaceDir });
            appliedActions.push({ type: "skill_enabled", id: skillId, enabled: Boolean(en) });
          } catch (err) {
            warnings.push(err.message);
          }
        }
      }
      if (snap.rules && typeof snap.rules === "object") {
        for (const [ruleId, en] of Object.entries(snap.rules)) {
          try {
            this.setRuleEnabled({ ruleId, enabled: Boolean(en), workspaceDir });
            appliedActions.push({ type: "rule_enabled", ruleId, enabled: Boolean(en) });
          } catch (err) {
            warnings.push(err.message);
          }
        }
      }
      if (snap.plugins && typeof snap.plugins === "object") {
        for (const [pluginId, en] of Object.entries(snap.plugins)) {
          try {
            this.setPluginOrSkillEnabled({ kind: "plugin", id: pluginId, enabled: Boolean(en), workspaceDir });
            appliedActions.push({ type: "plugin_enabled", id: pluginId, enabled: Boolean(en) });
          } catch (err) {
            warnings.push(err.message);
          }
        }
      }
    }

    const afterServers = this.scanMcpServers(workspaceDir);
    const afterRules = this.scanRules(workspaceDir);
    const afterMcpActive = afterServers.reduce((acc, s) => acc + s.activeSchemaTokens, 0);
    const afterMcpEager = afterServers.reduce((acc, s) => acc + s.eagerContextTokens, 0);
    const afterRuleActive = afterRules.filter((r) => r.enabled).reduce((acc, r) => acc + r.tokens, 0);

    const savedTokensDelta = (beforeMcpActive - afterMcpActive) + (beforeRuleActive - afterRuleActive);
    const savedResidentTokensDelta = (beforeMcpEager - afterMcpEager) + (beforeRuleActive - afterRuleActive);

    return {
      ok: true,
      presetId: preset.id,
      presetName: preset.name,
      appliedActions,
      savedTokensDelta,
      savedResidentTokensDelta,
      warnings
    };
  }

  _collectScannedPaths(roots) {
    const seen = new Set();
    const out = [];
    const addIfExists = (targetPath, dirOnly = false) => {
      if (!targetPath) return;
      const resolved = resolve(targetPath);
      if (seen.has(resolved)) return;
      if (dirOnly ? !isExistingDir(resolved) : !existsSync(resolved)) return;
      seen.add(resolved);
      out.push(resolved);
    };

    for (const r of roots) {
      if (r.kind === "home") {
        addIfExists(r.rootDir, true);
        addIfExists(r.geminiDir, true);
        const subDirs = Array.isArray(r.geminiSubDirs) ? r.geminiSubDirs : [r];
        for (const sub of subDirs) {
          addIfExists(sub.dir, true);
          addIfExists(sub.mcpConfig, false);
          addIfExists(sub.rulesDir, true);
          addIfExists(sub.workflowsDir, true);
          addIfExists(sub.skillsDir, true);
          addIfExists(sub.disabledSkillsDir, true);
          addIfExists(sub.globalSkillsDir, true);
          addIfExists(sub.disabledGlobalSkillsDir, true);
          addIfExists(sub.pluginsDir, true);
        }
        if (Array.isArray(r.extraSkillBuckets)) {
          for (const bucket of r.extraSkillBuckets) {
            addIfExists(bucket.activeDir, true);
            addIfExists(bucket.disabledDir, true);
          }
        }
      } else {
        addIfExists(r.workspaceDir || r.rootDir, true);
        addIfExists(r.configDir, true);
        addIfExists(r.mcpConfig, false);
        addIfExists(r.rulesDir, true);
        addIfExists(r.skillsDir, true);
        addIfExists(r.disabledSkillsDir, true);
        addIfExists(r.pluginsDir, true);
      }
    }
    return out;
  }

  scanAllControls(workspaceDir = this.workspaceDir, dataDir = this.dataDir) {
    const rawParseErrors = [];
    const mcpServers = this.scanMcpServers(workspaceDir, { parseErrors: rawParseErrors });
    const rules = this.scanRules(workspaceDir, { parseErrors: rawParseErrors });
    const plugins = this.scanPlugins(workspaceDir, { parseErrors: rawParseErrors });
    const standaloneSkills = this.scanStandaloneSkills(workspaceDir);
    const presets = this.listPresets(dataDir, { parseErrors: rawParseErrors });

    const seenErrFiles = new Set();
    const parseErrors = [];
    for (const errEntry of rawParseErrors) {
      if (!errEntry || !errEntry.file || seenErrFiles.has(errEntry.file)) continue;
      seenErrFiles.add(errEntry.file);
      parseErrors.push(errEntry);
    }

    const mcpEnabledServers = mcpServers.filter((s) => !s.disabled);
    const mcpEagerServers = mcpEnabledServers.filter((s) => s.eager);
    const mcpTotalTools = mcpServers.reduce((acc, s) => acc + s.toolCount, 0);
    const mcpActiveTools = mcpServers.reduce((acc, s) => acc + s.activeToolCount, 0);
    const mcpTotalSchemaTokens = mcpServers.reduce((acc, s) => acc + s.totalSchemaTokens, 0);
    const mcpActiveSchemaTokens = mcpServers.reduce((acc, s) => acc + s.activeSchemaTokens, 0);
    const mcpEagerResidentTokens = mcpServers.reduce((acc, s) => acc + s.eagerContextTokens, 0);

    const activeRules = rules.filter((r) => r.enabled);
    const activeAlwaysOnRules = activeRules.filter((r) => r.trigger === "always_on");
    const ruleTotalTokens = rules.reduce((acc, r) => acc + r.tokens, 0);
    const ruleActiveTokens = activeRules.reduce((acc, r) => acc + r.tokens, 0);
    const inlineBombCount = rules.reduce((acc, r) => acc + r.inlineBombs.length, 0);
    const inlineBombTokens = rules.reduce((acc, r) => acc + r.inlineBombTokens, 0);

    const enabledPlugins = plugins.filter((p) => p.enabled);
    const pluginRuleTokens = enabledPlugins.reduce((acc, p) => acc + p.ruleTokens, 0);
    const pluginSkillTokens = enabledPlugins.reduce((acc, p) => acc + p.skillTokens, 0);

    const enabledStandaloneSkills = standaloneSkills.filter((s) => s.enabled);
    const standaloneSkillTokens = standaloneSkills.reduce((acc, s) => acc + s.tokens, 0);

    const activeAlwaysOnNonPluginRuleTokens = activeAlwaysOnRules
      .filter((r) => r.scope !== "plugin")
      .reduce((acc, r) => acc + r.tokens, 0);

    const estimatedResidentContextTokens =
      mcpEagerResidentTokens + activeAlwaysOnNonPluginRuleTokens + pluginRuleTokens;

    const realHome = getSafeUserInfoHome();
    const envHome = String(process.env.HOME || process.env.USERPROFILE || "").trim();
    const roots = this._getConfigRoots(workspaceDir);
    const scannedRoots = roots.map((r) => {
      const subDirs = r.kind === "home" && Array.isArray(r.geminiSubDirs) ? r.geminiSubDirs : [r];
      const extraSkills =
        r.kind === "home" && Array.isArray(r.extraSkillBuckets) ? r.extraSkillBuckets : [];
      return {
        scope: r.scope,
        scopeLabel: r.scopeLabel,
        kind: r.kind,
        exists: r.exists,
        hasMcpConfig: subDirs.some((s) => Boolean(s.mcpConfig && existsSync(s.mcpConfig))),
        hasConfigJson: subDirs.some((s) => Boolean(s.configJson && existsSync(s.configJson))),
        hasRulesDir: subDirs.some((s) =>
          Boolean(
            (s.rulesDir && existsSync(s.rulesDir)) ||
              (s.workflowsDir && existsSync(s.workflowsDir))
          )
        ),
        hasPluginsDir: subDirs.some((s) => Boolean(s.pluginsDir && existsSync(s.pluginsDir))),
        hasSkillsDir:
          subDirs.some((s) =>
            Boolean(
              (s.skillsDir && existsSync(s.skillsDir)) ||
                (s.globalSkillsDir && existsSync(s.globalSkillsDir))
            )
          ) || extraSkills.some((b) => Boolean(b.activeDir && existsSync(b.activeDir))),
        rootHint: sanitizeRootHint(r.rootDir, r.scope, realHome, envHome)
      };
    });

    const scannedPaths = this._collectScannedPaths(roots);
    const sanitizedScannedPaths = scannedPaths.map((p) => sanitizePath(p, { realHome }));

    return {
      platform: this.detect(),
      platforms: detectInstalledPlatforms({
        homeDir: this.homeDir,
        workspaceDir,
        isolatedHome: this.isolatedHome
      }),
      scannedRoots,
      diagnostics: {
        scannedDirCount: scannedPaths.length,
        scannedPaths: sanitizedScannedPaths,
        parseErrors,
        homes: scannedRoots
      },
      mcpServers,
      rules,
      plugins,
      standaloneSkills,
      presets,
      totals: {
        mcpServerCount: mcpServers.length,
        mcpEnabledCount: mcpEnabledServers.length,
        mcpEagerCount: mcpEagerServers.length,
        mcpTotalTools,
        mcpActiveTools,
        mcpTotalSchemaTokens,
        mcpActiveSchemaTokens,
        mcpEagerResidentTokens,
        ruleCount: rules.length,
        ruleEnabledCount: activeRules.length,
        ruleTotalTokens,
        ruleActiveTokens,
        inlineBombCount,
        inlineBombTokens,
        pluginCount: plugins.length,
        pluginEnabledCount: enabledPlugins.length,
        pluginRuleTokens,
        pluginSkillTokens,
        standaloneSkillCount: standaloneSkills.length,
        standaloneSkillEnabledCount: enabledStandaloneSkills.length,
        standaloneSkillTokens,
        estimatedResidentContextTokens
      }
    };
  }
}

/**
 * Claude Code adapter (`~/.claude/`, `~/.claude.json`, workspace `.mcp.json`)
 * with shadow config `mcp_config.studio-disabled.json` fallback toggle.
 */
export class ClaudeCodeAdapter extends IPlatformConfigAdapter {
  constructor(opts = {}) {
    super(opts);
    this.id = "claude-code";
    this.name = "Claude Code";
    this.nativeDisabled = false;
  }

  getConfigPaths(workspaceDir = this.workspaceDir) {
    const ws = workspaceDir || "";
    const globalDir = join(this.homeDir, ".claude");
    const globalLegacyJson = join(this.homeDir, ".claude.json");
    const globalMcpJson = join(globalDir, "mcp.json");
    return {
      globalDir,
      globalConfig: existsSync(globalMcpJson) ? globalMcpJson : globalLegacyJson,
      globalShadowConfig: join(globalDir, "mcp_config.studio-disabled.json"),
      workspaceConfig: ws ? join(ws, ".mcp.json") : null,
      workspaceShadowConfig: ws ? join(ws, ".claude", "mcp_config.studio-disabled.json") : null
    };
  }

  detect() {
    const paths = this.getConfigPaths();
    const detected = existsSync(paths.globalDir) || existsSync(paths.globalConfig);
    return {
      id: this.id,
      name: this.name,
      detected,
      configPath: existsSync(paths.globalConfig) ? paths.globalConfig : paths.globalDir,
      nativeDisabled: this.nativeDisabled
    };
  }

  scanMcpServers(workspaceDir = this.workspaceDir) {
    const paths = this.getConfigPaths(workspaceDir);
    const out = [
      ...scanJsonMcpServersFromFile(paths.globalConfig, "global"),
      ...scanJsonMcpServersFromFile(paths.globalShadowConfig, "global", { shadowDisabled: true })
    ];
    if (paths.workspaceConfig) {
      out.push(...scanJsonMcpServersFromFile(paths.workspaceConfig, "workspace"));
    }
    if (paths.workspaceShadowConfig) {
      out.push(
        ...scanJsonMcpServersFromFile(paths.workspaceShadowConfig, "workspace", {
          shadowDisabled: true
        })
      );
    }
    return out;
  }

  setMcpServerDisabled({ scope = "global", serverName, disabled, workspaceDir = this.workspaceDir }) {
    const paths = this.getConfigPaths(workspaceDir);
    const isWorkspace = scope === "workspace";
    const activePath = isWorkspace ? paths.workspaceConfig : paths.globalConfig;
    const shadowPath = isWorkspace ? paths.workspaceShadowConfig : paths.globalShadowConfig;
    return toggleShadowMcpServer({ activePath, shadowPath, serverName, disabled: Boolean(disabled) });
  }
}

/**
 * Codex CLI adapter (`~/.codex/config.toml` and `<workspaceDir>/.codex/config.toml`).
 */
export class CodexAdapter extends IPlatformConfigAdapter {
  constructor(opts = {}) {
    super(opts);
    this.id = "codex";
    this.name = "Codex CLI";
    this.nativeDisabled = false;
  }

  getConfigPaths(workspaceDir = this.workspaceDir) {
    const ws = workspaceDir || "";
    const globalDir = join(this.homeDir, ".codex");
    return {
      globalDir,
      globalConfig: join(globalDir, "config.toml"),
      workspaceConfig: ws ? join(ws, ".codex", "config.toml") : null
    };
  }

  detect() {
    const paths = this.getConfigPaths();
    const detected = existsSync(paths.globalConfig) || existsSync(paths.globalDir);
    return {
      id: this.id,
      name: this.name,
      detected,
      configPath: existsSync(paths.globalConfig) ? paths.globalConfig : paths.globalDir,
      nativeDisabled: this.nativeDisabled
    };
  }

  _scanTomlMcp(filePath, scope) {
    if (!filePath || !existsSync(filePath)) return [];
    let raw = "";
    try {
      raw = readFileSync(filePath, "utf8");
    } catch {
      return [];
    }
    const servers = [];
    const sectionRe = /^\[mcp_servers\.([A-Za-z0-9_.-]+)\]\s*$/gm;
    const matches = Array.from(raw.matchAll(sectionRe));
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      const serverName = m[1];
      const start = m.index + m[0].length;
      const end = i + 1 < matches.length ? matches[i + 1].index : raw.length;
      const block = raw.slice(start, end);
      const cmdMatch = block.match(/^\s*command\s*=\s*["']([^"']+)["']/m);
      const urlMatch = block.match(/^\s*url\s*=\s*["']([^"']+)["']/m);
      const enabledMatch = block.match(/^\s*enabled\s*=\s*(true|false)/m);
      const disabled = enabledMatch ? enabledMatch[1] === "false" : false;
      servers.push({
        name: serverName,
        scope,
        pluginName: null,
        configPath: filePath,
        disabled,
        eager: false,
        enabledTools: null,
        transport: urlMatch ? "http" : "stdio",
        command: cmdMatch ? cmdMatch[1] : null,
        url: urlMatch ? urlMatch[1] : null,
        tools: [],
        toolCount: 1,
        activeToolCount: disabled ? 0 : 1,
        estimated: true,
        totalSchemaTokens: DEFAULT_ESTIMATED_TOKENS_PER_TOOL,
        activeSchemaTokens: disabled ? 0 : DEFAULT_ESTIMATED_TOKENS_PER_TOOL,
        eagerContextTokens: 0
      });
    }
    return servers;
  }

  scanMcpServers(workspaceDir = this.workspaceDir) {
    const paths = this.getConfigPaths(workspaceDir);
    return [
      ...this._scanTomlMcp(paths.globalConfig, "global"),
      ...this._scanTomlMcp(paths.workspaceConfig, "workspace")
    ];
  }
}

/**
 * Cursor adapter (`~/.cursor/mcp.json` and workspace `.cursor/mcp.json`)
 * with shadow config `mcp_config.studio-disabled.json` fallback toggle.
 */
export class CursorAdapter extends IPlatformConfigAdapter {
  constructor(opts = {}) {
    super(opts);
    this.id = "cursor";
    this.name = "Cursor";
    this.nativeDisabled = false;
  }

  getConfigPaths(workspaceDir = this.workspaceDir) {
    const ws = workspaceDir || "";
    const globalDir = join(this.homeDir, ".cursor");
    return {
      globalDir,
      globalConfig: join(globalDir, "mcp.json"),
      globalShadowConfig: join(globalDir, "mcp_config.studio-disabled.json"),
      workspaceConfig: ws ? join(ws, ".cursor", "mcp.json") : null,
      workspaceShadowConfig: ws ? join(ws, ".cursor", "mcp_config.studio-disabled.json") : null
    };
  }

  detect() {
    const paths = this.getConfigPaths();
    const detected = existsSync(paths.globalConfig) || existsSync(paths.globalDir);
    return {
      id: this.id,
      name: this.name,
      detected,
      configPath: existsSync(paths.globalConfig) ? paths.globalConfig : paths.globalDir,
      nativeDisabled: this.nativeDisabled
    };
  }

  scanMcpServers(workspaceDir = this.workspaceDir) {
    const paths = this.getConfigPaths(workspaceDir);
    const out = [
      ...scanJsonMcpServersFromFile(paths.globalConfig, "global"),
      ...scanJsonMcpServersFromFile(paths.globalShadowConfig, "global", { shadowDisabled: true })
    ];
    if (paths.workspaceConfig) {
      out.push(...scanJsonMcpServersFromFile(paths.workspaceConfig, "workspace"));
    }
    if (paths.workspaceShadowConfig) {
      out.push(
        ...scanJsonMcpServersFromFile(paths.workspaceShadowConfig, "workspace", {
          shadowDisabled: true
        })
      );
    }
    return out;
  }

  setMcpServerDisabled({ scope = "global", serverName, disabled, workspaceDir = this.workspaceDir }) {
    const paths = this.getConfigPaths(workspaceDir);
    const isWorkspace = scope === "workspace";
    const activePath = isWorkspace ? paths.workspaceConfig : paths.globalConfig;
    const shadowPath = isWorkspace ? paths.workspaceShadowConfig : paths.globalShadowConfig;
    return toggleShadowMcpServer({ activePath, shadowPath, serverName, disabled: Boolean(disabled) });
  }
}

/**
 * DeepSeek Harness adapter configurable via `DEEPSEEK_HARNESS_CONFIG` env var.
 */
export class DeepSeekHarnessAdapter extends IPlatformConfigAdapter {
  constructor(opts = {}) {
    super(opts);
    this.id = "deepseek-harness";
    this.name = "DeepSeek Harness";
    this.nativeDisabled = false;
    this.explicitConfigPath = opts.configPath || "";
  }

  getConfigPaths(workspaceDir = this.workspaceDir) {
    const ws = workspaceDir || "";
    const envRaw = this.explicitConfigPath || process.env.DEEPSEEK_HARNESS_CONFIG || "";
    const envResolved = envRaw ? resolve(expandHomePath(envRaw, this.homeDir)) : null;
    const globalDir = envResolved ? dirname(envResolved) : join(this.homeDir, ".deepseek");
    const globalConfig = envResolved || join(globalDir, "mcp_config.json");
    return {
      globalDir,
      globalConfig,
      globalShadowConfig: join(globalDir, "mcp_config.studio-disabled.json"),
      envConfigured: Boolean(envResolved),
      workspaceConfig: ws ? join(ws, ".deepseek", "mcp_config.json") : null,
      workspaceShadowConfig: ws ? join(ws, ".deepseek", "mcp_config.studio-disabled.json") : null
    };
  }

  detect() {
    const paths = this.getConfigPaths();
    const detected = existsSync(paths.globalConfig) || (paths.envConfigured && existsSync(paths.globalDir));
    return {
      id: this.id,
      name: this.name,
      detected,
      configPath: paths.globalConfig,
      nativeDisabled: this.nativeDisabled
    };
  }

  scanMcpServers(workspaceDir = this.workspaceDir) {
    const paths = this.getConfigPaths(workspaceDir);
    const out = [
      ...scanJsonMcpServersFromFile(paths.globalConfig, "global"),
      ...scanJsonMcpServersFromFile(paths.globalShadowConfig, "global", { shadowDisabled: true })
    ];
    if (paths.workspaceConfig) {
      out.push(...scanJsonMcpServersFromFile(paths.workspaceConfig, "workspace"));
    }
    if (paths.workspaceShadowConfig) {
      out.push(
        ...scanJsonMcpServersFromFile(paths.workspaceShadowConfig, "workspace", {
          shadowDisabled: true
        })
      );
    }
    return out;
  }

  setMcpServerDisabled({ scope = "global", serverName, disabled, workspaceDir = this.workspaceDir }) {
    const paths = this.getConfigPaths(workspaceDir);
    const isWorkspace = scope === "workspace";
    const activePath = isWorkspace ? paths.workspaceConfig : paths.globalConfig;
    const shadowPath = isWorkspace ? paths.workspaceShadowConfig : paths.globalShadowConfig;
    return toggleShadowMcpServer({ activePath, shadowPath, serverName, disabled: Boolean(disabled) });
  }
}

/**
 * Factory to instantiate a platform configuration adapter by platform ID.
 *
 * @param {string} [platform="antigravity"]
 * @param {object} [opts={}]
 * @returns {IPlatformConfigAdapter}
 */
export function createPlatformAdapter(platform = "antigravity", opts = {}) {
  const key = String(platform || "antigravity").trim().toLowerCase();
  switch (key) {
    case "antigravity":
    case "agy":
      return new AntigravityAdapter(opts);
    case "claude-code":
    case "claude":
      return new ClaudeCodeAdapter(opts);
    case "codex":
      return new CodexAdapter(opts);
    case "cursor":
      return new CursorAdapter(opts);
    case "deepseek-harness":
    case "deepseek":
      return new DeepSeekHarnessAdapter(opts);
    default:
      throw new Error(`Unknown platform adapter: "${platform}"`);
  }
}

/**
 * Detect installed AI CLI / IDE platforms on the current machine.
 *
 * @param {object} [opts={}]
 * @returns {Array<{ id: string, name: string, detected: boolean, configPath: string, nativeDisabled: boolean }>}
 */
export function detectInstalledPlatforms(opts = {}) {
  const adapters = [
    new AntigravityAdapter(opts),
    new ClaudeCodeAdapter(opts),
    new CodexAdapter(opts),
    new CursorAdapter(opts),
    new DeepSeekHarnessAdapter(opts)
  ];
  return adapters.map((adapter) => adapter.detect());
}
