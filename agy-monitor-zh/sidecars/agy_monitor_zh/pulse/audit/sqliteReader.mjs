import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

let DatabaseSync = null;
try {
  const sqliteMod = await import("node:sqlite");
  DatabaseSync = sqliteMod.DatabaseSync || null;
} catch {
  DatabaseSync = null;
}

const MAX_DB_CACHE_ENTRIES = 32;
const dbReadCache = new Map();

const STEP_TYPE_USER_INPUT = 14;
const STEP_TYPE_PLANNER_RESPONSE = 15;
const STEP_TYPE_ERROR_MESSAGE = 17;
const STEP_TYPE_CHECKPOINT = 23;
const STEP_TYPE_SYSTEM_MESSAGE = 101;
const STEP_TYPE_GENERIC = 132;

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Safely coerce a protobuf varint (number, bigint, or numeric string) into a JS number.
 */
function toSafeNumber(val, fallback = 0) {
  if (typeof val === "number") return Number.isFinite(val) ? val : fallback;
  if (typeof val === "bigint") {
    if (val < 0n) return fallback;
    return val <= MAX_SAFE_BIGINT ? Number(val) : Number.MAX_SAFE_INTEGER;
  }
  if (typeof val === "string" && /^\d+$/.test(val)) {
    const n = Number(val);
    return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
  }
  return fallback;
}

function readVarint(u8, startPos) {
  let pos = startPos;
  let value = 0n;
  let shift = 0n;
  while (pos < u8.length) {
    const byte = u8[pos++];
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { ok: true, value, nextPos: pos };
    }
    shift += 7n;
    if (shift > 63n) {
      return { ok: false, value: 0n, nextPos: u8.length };
    }
  }
  return { ok: false, value: 0n, nextPos: u8.length };
}

function isLikelyPrintableUtf8(slice) {
  if (!slice || slice.length === 0) return true;
  let hasControlByte = false;
  for (let i = 0; i < slice.length; i++) {
    const b = slice[i];
    if ((b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) || b === 0x7f) {
      hasControlByte = true;
      break;
    }
  }
  if (hasControlByte) return false;
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(slice);
    return !decoded.includes("\ufffd");
  } catch {
    return false;
  }
}

function hasControlBytes(slice) {
  for (let i = 0; i < slice.length; i++) {
    const b = slice[i];
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) return true;
  }
  return false;
}

function decodeProtoInternal(buf, depth = 0, maxDepth = 8) {
  if (!buf || depth > maxDepth) {
    return { fields: {}, consumed: 0, fieldCount: 0, cleanEnd: false };
  }
  const u8 = buf instanceof Uint8Array ? buf : Buffer.from(buf);
  let pos = 0;
  let fieldCount = 0;
  let cleanEnd = true;
  const fields = {};

  while (pos < u8.length) {
    const tagRes = readVarint(u8, pos);
    if (!tagRes.ok || tagRes.value === 0n) {
      cleanEnd = false;
      break;
    }
    pos = tagRes.nextPos;
    const fieldNum = tagRes.value >> 3n;
    const wireType = Number(tagRes.value & 7n);
    if (fieldNum <= 0n || fieldNum > 536870911n) {
      cleanEnd = false;
      break;
    }

    let val;
    if (wireType === 0) {
      const vRes = readVarint(u8, pos);
      if (!vRes.ok) {
        cleanEnd = false;
        break;
      }
      pos = vRes.nextPos;
      val = vRes.value <= MAX_SAFE_BIGINT ? Number(vRes.value) : vRes.value.toString();
    } else if (wireType === 1) {
      if (pos + 8 > u8.length) {
        cleanEnd = false;
        break;
      }
      const dv = new DataView(u8.buffer, u8.byteOffset + pos, 8);
      const v64 = dv.getBigUint64(0, true);
      pos += 8;
      val = v64 <= MAX_SAFE_BIGINT ? Number(v64) : v64.toString();
    } else if (wireType === 2) {
      const lenRes = readVarint(u8, pos);
      if (!lenRes.ok) {
        cleanEnd = false;
        break;
      }
      pos = lenRes.nextPos;
      if (lenRes.value < 0n || lenRes.value > BigInt(u8.length - pos)) {
        cleanEnd = false;
        break;
      }
      const len = Number(lenRes.value);
      const slice = u8.subarray(pos, pos + len);
      pos += len;

      if (len === 0) {
        val = "";
      } else {
        const printable = isLikelyPrintableUtf8(slice);
        let sub = null;
        if (depth < maxDepth && (!printable || hasControlBytes(slice) || len >= 2)) {
          const candidate = decodeProtoInternal(slice, depth + 1, maxDepth);
          if (candidate.cleanEnd && candidate.consumed === len && candidate.fieldCount > 0) {
            sub = candidate.fields;
          }
        }
        if (sub && (!printable || hasControlBytes(slice))) {
          val = sub;
        } else if (printable) {
          val = Buffer.from(slice).toString("utf8");
        } else if (sub) {
          val = sub;
        } else {
          val = Buffer.from(slice);
        }
      }
    } else if (wireType === 5) {
      if (pos + 4 > u8.length) {
        cleanEnd = false;
        break;
      }
      const dv = new DataView(u8.buffer, u8.byteOffset + pos, 4);
      val = dv.getUint32(0, true);
      pos += 4;
    } else {
      // Wire types 3/4 (deprecated groups) or 6/7 (invalid) -> truncate gracefully
      cleanEnd = false;
      break;
    }

    fieldCount += 1;
    const key = `f${fieldNum.toString()}`;
    if (Object.prototype.hasOwnProperty.call(fields, key)) {
      if (!Array.isArray(fields[key])) {
        fields[key] = [fields[key]];
      }
      fields[key].push(val);
    } else {
      fields[key] = val;
    }
  }

  return { fields, consumed: pos, fieldCount, cleanEnd };
}

/**
 * Decode a binary Protobuf payload into a plain object keyed by `f<fieldNumber>`.
 * Handles varint, 64-bit, length-delimited, and 32-bit wire types without throwing on malformed input.
 */
export function decodeProtoMessage(buf) {
  if (!buf) return {};
  if (typeof buf === "string") {
    return decodeProtoInternal(Buffer.from(buf, "utf8"), 0).fields;
  }
  if (!(buf instanceof Uint8Array) && !ArrayBuffer.isView(buf)) {
    return {};
  }
  const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  return decodeProtoInternal(u8, 0).fields;
}

function asProtoObject(val) {
  if (!val) return null;
  if (typeof val === "object" && !Buffer.isBuffer(val) && !(val instanceof Uint8Array) && !Array.isArray(val)) {
    return val;
  }
  if (typeof val === "string" && val.length > 0) {
    const decoded = decodeProtoInternal(Buffer.from(val, "utf8"), 0);
    if (decoded.cleanEnd && decoded.fieldCount > 0) return decoded.fields;
  }
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
    const decoded = decodeProtoInternal(val, 0);
    if (decoded.fieldCount > 0) return decoded.fields;
  }
  return null;
}

function extractTimestampMs(tsObj) {
  const obj = asProtoObject(tsObj);
  if (!obj) return 0;
  const sec = toSafeNumber(obj.f1, 0);
  const nanos = toSafeNumber(obj.f2, 0);
  if (sec <= 0) return 0;
  return sec * 1000 + Math.floor(nanos / 1e6);
}

function extractUsageFromSubmsg(usageVal) {
  const f9 = asProtoObject(usageVal);
  if (!f9) return null;

  const modelId = f9.f1 !== undefined ? toSafeNumber(f9.f1, null) : null;
  const freshInputTokens = toSafeNumber(f9.f2, 0);
  const totalOutputTokens = toSafeNumber(f9.f3, 0);
  const cacheReadTokens = toSafeNumber(f9.f5, 0);
  const thinkingTokens = toSafeNumber(f9.f9, 0);
  const hasF10 = f9.f10 !== undefined;
  const rawCompletion = hasF10 ? toSafeNumber(f9.f10, 0) : 0;

  let outputTokens;
  if (hasF10 && thinkingTokens + rawCompletion === totalOutputTokens) {
    outputTokens = rawCompletion;
  } else {
    outputTokens = Math.max(0, totalOutputTokens - thinkingTokens);
  }

  const totalInputTokens = freshInputTokens + cacheReadTokens;
  const cacheHitPct = totalInputTokens > 0
    ? Number(((cacheReadTokens / totalInputTokens) * 100).toFixed(1))
    : 0;

  return {
    modelId,
    freshInputTokens,
    cacheReadTokens,
    thinkingTokens,
    outputTokens,
    totalOutputTokens,
    totalInputTokens,
    cacheHitPct,
    totalTokens: totalInputTokens + totalOutputTokens
  };
}

/**
 * Build a SQLite immutable read-only URI (`file:...?mode=ro&immutable=1`) for POSIX and Windows paths.
 */
export function buildReadOnlySqliteUri(dbPath) {
  const resolved = resolve(String(dbPath || ""));
  let normalized = resolved.replace(/\\/g, "/");
  if (/^[A-Za-z]:\//.test(normalized)) {
    normalized = `///${normalized}`;
  }
  const encodedPath = encodeURI(normalized)
    .replace(/#/g, "%23")
    .replace(/\?/g, "%3F");
  return `file:${encodedPath}?mode=ro&immutable=1`;
}

function openSqliteReadOnly(dbPath) {
  if (!DatabaseSync) {
    throw new Error("node:sqlite unavailable");
  }
  const resolved = resolve(dbPath);
  const uri = buildReadOnlySqliteUri(resolved);
  let db = null;
  let uriUsed = false;

  try {
    db = new DatabaseSync(uri, { readOnly: true });
    db.exec("PRAGMA query_only = ON;");
    uriUsed = true;
    return { db, uriUsed };
  } catch (uriErr) {
    try { db?.close(); } catch {}
    db = null;
    const msg = String(uriErr?.message || "");
    // Re-throw if file simply doesn't exist or cannot be opened at all, otherwise try fallback
    if (/ENOENT|no such file|unable to open/i.test(msg) && !existsSync(resolved)) {
      throw uriErr;
    }
    db = new DatabaseSync(resolved, { readOnly: true });
    db.exec("PRAGMA query_only = ON;");
    return { db, uriUsed: false };
  }
}

function tableExists(db, tableName) {
  try {
    const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1").get(tableName);
    return Boolean(row && row.ok);
  } catch {
    return false;
  }
}

function setDbCache(key, entry) {
  if (dbReadCache.has(key)) {
    dbReadCache.delete(key);
  } else if (dbReadCache.size >= MAX_DB_CACHE_ENTRIES) {
    const oldestKey = dbReadCache.keys().next().value;
    if (oldestKey !== undefined) dbReadCache.delete(oldestKey);
  }
  dbReadCache.set(key, entry);
}

/**
 * Open a conversation `.db` strictly in read-only immutable mode (`PRAGMA query_only = ON`),
 * decode `steps` and `gen_metadata` protobuf blobs, and return four-color token breakdowns.
 */
export function readConversationDbReadOnly(dbPath) {
  if (!dbPath || !DatabaseSync) return null;
  const resolved = resolve(String(dbPath));
  if (!existsSync(resolved)) return null;

  let st;
  try {
    st = statSync(resolved);
  } catch {
    return null;
  }

  const cached = dbReadCache.get(resolved);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached.data;
  }

  let handle = null;
  try {
    handle = openSqliteReadOnly(resolved);
    const { db, uriUsed } = handle;

    let trajectoryMeta = null;
    if (tableExists(db, "trajectory_meta")) {
      try {
        const tm = db.prepare("SELECT trajectory_id, cascade_id, trajectory_type, source FROM trajectory_meta LIMIT 1").get();
        if (tm) {
          trajectoryMeta = {
            trajectoryId: tm.trajectory_id || "",
            cascadeId: tm.cascade_id || "",
            trajectoryType: tm.trajectory_type ?? null,
            source: tm.source ?? null
          };
        }
      } catch {}
    }

    const genEntries = [];
    if (tableExists(db, "gen_metadata")) {
      try {
        const rows = db.prepare("SELECT idx, data, size FROM gen_metadata ORDER BY idx ASC").all();
        for (const r of rows) {
          const decoded = decodeProtoMessage(r.data);
          const f1 = asProtoObject(decoded.f1);
          const usage = f1 ? extractUsageFromSubmsg(f1.f4) : null;
          const modelFamily = f1 && typeof f1.f19 === "string" ? f1.f19 : "";
          const modelLabel = f1 && typeof f1.f21 === "string" ? f1.f21 : "";
          const f10 = f1 ? asProtoObject(f1.f10) : null;
          const contextLimit = f10 ? toSafeNumber(f10.f4, 0) : 0;

          let lastStepIndex = null;
          if (f1 && f1.f20) {
            const kvList = Array.isArray(f1.f20) ? f1.f20 : [f1.f20];
            for (const kvRaw of kvList) {
              const kv = asProtoObject(kvRaw);
              if (kv && kv.f1 === "last_step_index") {
                const vObj = asProtoObject(kv.f2);
                if (vObj && vObj.f6 !== undefined) lastStepIndex = toSafeNumber(vObj.f6, null);
              }
            }
          }

          genEntries.push({
            genIdx: Number(r.idx),
            usage,
            modelFamily,
            modelLabel,
            contextLimit,
            lastStepIndex
          });
        }
      } catch {}
    }

    const steps = [];
    const compactionEvents = [];
    let plannerSeq = 0;

    if (tableExists(db, "steps")) {
      const rows = db.prepare(
        "SELECT idx, step_type, status, has_subtrajectory, metadata, error_details FROM steps ORDER BY idx ASC"
      ).all();

      for (const r of rows) {
        const idx = Number(r.idx);
        const stepType = Number(r.step_type || 0);
        const status = Number(r.status || 0);
        const hasSubtrajectory = Boolean(r.has_subtrajectory);
        const hasError = Boolean(r.error_details && r.error_details.length > 0) || stepType === STEP_TYPE_ERROR_MESSAGE;
        const isCompaction = stepType === STEP_TYPE_CHECKPOINT;

        const meta = r.metadata ? decodeProtoMessage(r.metadata) : {};
        const startedAtMs = extractTimestampMs(meta.f1);
        const midTsMs = extractTimestampMs(meta.f6);
        const endTsMs = extractTimestampMs(meta.f7) || extractTimestampMs(meta.f32) || extractTimestampMs(meta.f8);
        const timestampMs = endTsMs || midTsMs || startedAtMs || 0;

        let usage = extractUsageFromSubmsg(meta.f9);
        const metaModelId = meta.f11 !== undefined ? toSafeNumber(meta.f11, null) : null;

        let modelFamily = "";
        let modelLabel = "";
        let contextLimit = 0;

        if (stepType === STEP_TYPE_PLANNER_RESPONSE) {
          const gen = genEntries[plannerSeq] || null;
          if (gen) {
            if (!usage && gen.usage) usage = gen.usage;
            modelFamily = gen.modelFamily || "";
            modelLabel = gen.modelLabel || "";
            contextLimit = gen.contextLimit || 0;
          }
          plannerSeq += 1;
        }

        if (isCompaction) {
          compactionEvents.push({ stepIndex: idx, timestampMs });
        }

        const freshInputTokens = usage ? usage.freshInputTokens : 0;
        const cacheReadTokens = usage ? usage.cacheReadTokens : 0;
        const thinkingTokens = usage ? usage.thinkingTokens : 0;
        const outputTokens = usage ? usage.outputTokens : 0;
        const totalOutputTokens = usage ? usage.totalOutputTokens : 0;
        const totalInputTokens = usage ? usage.totalInputTokens : 0;
        const cacheHitPct = usage ? usage.cacheHitPct : 0;
        const totalTokens = usage ? usage.totalTokens : 0;

        steps.push({
          idx,
          stepType,
          status,
          hasSubtrajectory,
          hasError,
          isCompaction,
          startedAtMs,
          timestampMs,
          modelId: (usage && usage.modelId !== null) ? usage.modelId : metaModelId,
          modelFamily,
          modelLabel,
          contextLimit,
          hasUsage: Boolean(usage),
          freshInputTokens,
          cacheReadTokens,
          thinkingTokens,
          outputTokens,
          totalOutputTokens,
          totalInputTokens,
          cacheHitPct,
          totalTokens
        });
      }
    }

    const totals = {
      stepsCount: steps.length,
      plannerStepsCount: 0,
      freshInputTokens: 0,
      cacheReadTokens: 0,
      thinkingTokens: 0,
      outputTokens: 0,
      totalOutputTokens: 0,
      totalInputTokens: 0,
      totalTokens: 0,
      avgCacheHitPct: 0,
      compactionCount: compactionEvents.length,
      errorCount: 0
    };

    for (const s of steps) {
      if (s.hasError) totals.errorCount += 1;
      if (s.stepType === STEP_TYPE_PLANNER_RESPONSE || s.hasUsage) {
        totals.plannerStepsCount += 1;
        totals.freshInputTokens += s.freshInputTokens;
        totals.cacheReadTokens += s.cacheReadTokens;
        totals.thinkingTokens += s.thinkingTokens;
        totals.outputTokens += s.outputTokens;
        totals.totalOutputTokens += s.totalOutputTokens;
        totals.totalInputTokens += s.totalInputTokens;
        totals.totalTokens += s.totalTokens;
      }
    }
    if (totals.totalInputTokens > 0) {
      totals.avgCacheHitPct = Number(((totals.cacheReadTokens / totals.totalInputTokens) * 100).toFixed(1));
    }

    const convIdFromName = basename(resolved, ".db");
    const result = {
      dbPath: resolved,
      conversationId: trajectoryMeta?.cascadeId || convIdFromName,
      dbReadOnlyVerified: true,
      uriUsed,
      mtimeMs: st.mtimeMs,
      size: st.size,
      trajectoryMeta,
      genMetadataCount: genEntries.length,
      compactionEvents,
      steps,
      totals
    };

    setDbCache(resolved, { mtimeMs: st.mtimeMs, size: st.size, data: result });
    return result;
  } catch {
    return null;
  } finally {
    try { handle?.db?.close(); } catch {}
  }
}

// ---------------- Transcript & Local Environment Readers ----------------

function cleanUserInputText(raw) {
  let s = "";
  if (typeof raw === "string") s = raw;
  else if (Array.isArray(raw)) {
    s = raw.map((p) => (typeof p === "string" ? p : (p && typeof p.text === "string" ? p.text : ""))).filter(Boolean).join("\n");
  } else if (raw && typeof raw === "object" && typeof raw.text === "string") {
    s = raw.text;
  }
  if (!s) return "";
  const m = s.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  const body = m ? m[1] : s.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, "");
  return body.replace(/\r\n/g, "\n").trim();
}

function parseIsoMs(iso) {
  if (!iso || typeof iso !== "string") return 0;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
}

function readTranscriptEvents(transcriptPath) {
  if (!transcriptPath || !existsSync(transcriptPath)) return [];
  let raw = "";
  try {
    raw = readFileSync(transcriptPath, "utf8");
  } catch {
    return [];
  }
  const events = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {}
  }
  return events;
}

function unwrapQuotedScalar(val) {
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

function normalizeToolCall(tc) {
  if (!tc || typeof tc !== "object") return null;
  const name = String(tc.name || tc.tool || "").trim();
  const args = tc.args && typeof tc.args === "object" ? tc.args : {};
  const filePath = unwrapQuotedScalar(
    args.Path ?? args.path ?? args.filePath ?? args.file_path ?? args.TargetFile ?? args.AbsolutePath ?? ""
  );
  const command = unwrapQuotedScalar(
    args.CommandLine ?? args.command ?? args.cmd ?? ""
  );
  const serverName = unwrapQuotedScalar(
    args.ServerName ?? args.serverName ?? args.server ?? ""
  );
  return {
    name,
    args,
    filePath,
    command,
    serverName
  };
}

function countLines(str) {
  if (typeof str !== "string" || str.length === 0) return 0;
  return str.split(/\r?\n/).length;
}

function extractErrorString(errVal) {
  if (!errVal) return "";
  if (typeof errVal === "string") return errVal;
  if (typeof errVal === "object") {
    return String(errVal.message || errVal.error || JSON.stringify(errVal));
  }
  return String(errVal);
}

function isScheduledEvent(ev) {
  if (!ev || typeof ev !== "object") return false;
  const src = String(ev.source || "").toUpperCase();
  const type = String(ev.type || "").toUpperCase();
  if (src.includes("SCHEDULE") || src.includes("CRON") || src.includes("AUTOMATION")) return true;
  if (type.includes("SCHEDULE") || type.includes("CRON") || type.includes("AUTOMATION")) return true;
  if (ev.automationId || ev.scheduleId || ev.cronExpression) return true;
  if (Array.isArray(ev.tool_calls)) {
    for (const tc of ev.tool_calls) {
      if (tc?.name === "schedule" && tc?.args?.IsDaemon === true) return true;
    }
  }
  return false;
}

/**
 * Merge SQLite step telemetry and transcript.jsonl events by `step_index` into normalized turns.
 */
function mergeConversationTurns(convId, dbData, transcriptEvents) {
  const stepByIdx = new Map();
  if (dbData && Array.isArray(dbData.steps)) {
    for (const s of dbData.steps) {
      stepByIdx.set(s.idx, s);
    }
  }

  const trByIdx = new Map();
  let transcriptScheduledDetected = false;
  for (const ev of transcriptEvents) {
    if (isScheduledEvent(ev)) transcriptScheduledDetected = true;
    if (typeof ev?.step_index === "number") {
      trByIdx.set(ev.step_index, ev);
    }
  }

  const allIndices = new Set([...stepByIdx.keys(), ...trByIdx.keys()]);
  const sortedIndices = [...allIndices].sort((a, b) => a - b);

  const compactionEvents = [];
  const seenCompactionIdx = new Set();
  if (dbData && Array.isArray(dbData.compactionEvents)) {
    for (const ce of dbData.compactionEvents) {
      if (!seenCompactionIdx.has(ce.stepIndex)) {
        seenCompactionIdx.add(ce.stepIndex);
        compactionEvents.push(ce);
      }
    }
  }
  for (const ev of transcriptEvents) {
    if (ev?.type === "CHECKPOINT" && typeof ev.step_index === "number" && !seenCompactionIdx.has(ev.step_index)) {
      seenCompactionIdx.add(ev.step_index);
      compactionEvents.push({
        stepIndex: ev.step_index,
        timestampMs: parseIsoMs(ev.created_at)
      });
    }
  }
  compactionEvents.sort((a, b) => a.stepIndex - b.stepIndex);

  const turns = [];
  let pendingUserPromptChars = null;
  let pendingErrorTexts = [];
  let pendingCompaction = false;
  let activeTurn = null;
  let turnCounter = 0;

  for (const idx of sortedIndices) {
    const dbStep = stepByIdx.get(idx) || null;
    const trEv = trByIdx.get(idx) || null;

    const evType = trEv?.type || (
      dbStep?.stepType === STEP_TYPE_USER_INPUT ? "USER_INPUT" :
      dbStep?.stepType === STEP_TYPE_PLANNER_RESPONSE ? "PLANNER_RESPONSE" :
      dbStep?.stepType === STEP_TYPE_ERROR_MESSAGE ? "ERROR_MESSAGE" :
      dbStep?.stepType === STEP_TYPE_CHECKPOINT ? "CHECKPOINT" :
      dbStep?.stepType === STEP_TYPE_SYSTEM_MESSAGE ? "SYSTEM_MESSAGE" :
      "GENERIC"
    );

    const tsMs = (dbStep?.timestampMs || 0) || parseIsoMs(trEv?.created_at);

    if (evType === "CHECKPOINT" || dbStep?.isCompaction) {
      pendingCompaction = true;
      continue;
    }

    if (evType === "USER_INPUT" || dbStep?.stepType === STEP_TYPE_USER_INPUT) {
      const cleaned = trEv ? cleanUserInputText(trEv.content) : "";
      if (trEv && (!trEv.source || trEv.source === "USER_EXPLICIT")) {
        pendingUserPromptChars = cleaned.length;
      } else if (trEv && cleaned.length > 0 && pendingUserPromptChars === null) {
        pendingUserPromptChars = cleaned.length;
      }
      continue;
    }

    if (evType === "ERROR_MESSAGE" || dbStep?.stepType === STEP_TYPE_ERROR_MESSAGE) {
      const errTxt = trEv ? extractErrorString(trEv.error) : "step_error";
      if (activeTurn) {
        activeTurn.hasError = true;
        if (errTxt) activeTurn.errorTexts.push(errTxt);
        if (!activeTurn.errorText && errTxt) activeTurn.errorText = errTxt;
      } else if (errTxt) {
        pendingErrorTexts.push(errTxt);
      }
      continue;
    }

    if (evType === "GENERIC" || dbStep?.stepType === STEP_TYPE_GENERIC) {
      if (activeTurn && trEv) {
        const contentStr = typeof trEv.content === "string"
          ? trEv.content
          : (trEv.content != null ? JSON.stringify(trEv.content) : "");
        const lines = countLines(contentStr);
        const charCount = contentStr.length;
        const looksLikeError = /\b(?:error|exception|failed|enoent|eacces|exit code [1-9])\b/i.test(
          contentStr.length > 1400 ? `${contentStr.slice(0, 600)}\n${contentStr.slice(-800)}` : contentStr
        );
        activeTurn.toolOutputs.push({
          stepIndex: idx,
          lineCount: lines,
          charCount,
          text: contentStr.slice(0, 2000),
          hasError: looksLikeError || Boolean(dbStep?.hasError)
        });
        if (lines > activeTurn.maxToolOutputLines) activeTurn.maxToolOutputLines = lines;
        activeTurn.totalToolOutputLines += lines;
        if (looksLikeError && !activeTurn.errorText) {
          activeTurn.errorText = contentStr.slice(0, 1200);
          activeTurn.hasError = true;
        }
      }
      continue;
    }

    if (evType === "PLANNER_RESPONSE" || dbStep?.stepType === STEP_TYPE_PLANNER_RESPONSE) {
      turnCounter += 1;
      const toolCalls = Array.isArray(trEv?.tool_calls)
        ? trEv.tool_calls.map(normalizeToolCall).filter(Boolean)
        : [];

      let freshInputTokens = 0;
      let cacheReadTokens = 0;
      let thinkingTokens = 0;
      let outputTokens = 0;
      let totalOutputTokens = 0;

      if (dbStep && dbStep.hasUsage) {
        freshInputTokens = dbStep.freshInputTokens;
        cacheReadTokens = dbStep.cacheReadTokens;
        thinkingTokens = dbStep.thinkingTokens;
        outputTokens = dbStep.outputTokens;
        totalOutputTokens = dbStep.totalOutputTokens;
      } else if (trEv) {
        freshInputTokens = toSafeNumber(trEv.input_tokens, 0);
        cacheReadTokens = toSafeNumber(trEv.cache_read_tokens, 0);
        totalOutputTokens = toSafeNumber(trEv.output_tokens, 0);
        thinkingTokens = toSafeNumber(trEv.thinking_tokens, 0);
        outputTokens = Math.max(0, totalOutputTokens - thinkingTokens);
      }

      const totalInputTokens = freshInputTokens + cacheReadTokens;
      const cacheHitPct = totalInputTokens > 0
        ? Number(((cacheReadTokens / totalInputTokens) * 100).toFixed(1))
        : 0;
      const totalTokens = totalInputTokens + totalOutputTokens;

      const hasError = Boolean(dbStep?.hasError) || pendingErrorTexts.length > 0;
      const errorText = pendingErrorTexts[0] || "";

      activeTurn = {
        conversationId: convId,
        turnIndex: turnCounter,
        stepIndex: idx,
        timestampMs: tsMs,
        modelId: dbStep?.modelId ?? null,
        model: String(trEv?.model || dbStep?.modelFamily || ""),
        modelLabel: String(dbStep?.modelLabel || trEv?.model || ""),
        freshInputTokens,
        cacheReadTokens,
        thinkingTokens,
        outputTokens,
        totalOutputTokens,
        totalInputTokens,
        cacheHitPct,
        totalTokens,
        contextTokens: totalTokens,
        userPromptChars: pendingUserPromptChars,
        postCompaction: pendingCompaction,
        hasError,
        errorText,
        errorTexts: [...pendingErrorTexts],
        toolCalls,
        toolOutputs: [],
        maxToolOutputLines: 0,
        totalToolOutputLines: 0
      };

      turns.push(activeTurn);
      pendingUserPromptChars = null;
      pendingErrorTexts = [];
      pendingCompaction = false;
    }
  }

  return { turns, compactionEvents, transcriptScheduledDetected };
}

function resolveCandidateAgyDirs(agyDir, homeDir) {
  const dirs = [];
  const seen = new Set();
  const addDir = (d) => {
    if (!d) return;
    const r = resolve(d);
    if (!seen.has(r)) {
      seen.add(r);
      dirs.push(r);
    }
  };

  if (agyDir) {
    addDir(agyDir);
  } else if (process.env.ANTIGRAVITY_APP_DATA_DIR) {
    addDir(process.env.ANTIGRAVITY_APP_DATA_DIR);
  }

  const geminiDir = join(homeDir, ".gemini");
  if (existsSync(geminiDir)) {
    try {
      const entries = readdirSync(geminiDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && e.name.toLowerCase().startsWith("antigravity") && !e.name.toLowerCase().includes("backup"))
        .map((e) => {
          const full = join(geminiDir, e.name);
          const convDir = join(full, "conversations");
          let mtime = 0;
          try { if (existsSync(convDir)) mtime = statSync(convDir).mtimeMs; } catch {}
          return { full, name: e.name, mtime };
        })
        .sort((a, b) => b.mtime - a.mtime);
      for (const item of entries) addDir(item.full);
    } catch {}
  }

  addDir(join(geminiDir, "antigravity"));
  addDir(join(geminiDir, "antigravity-ide"));
  return dirs;
}

function readJsonSafe(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function collectCreditsStatus(homeDir) {
  const configPath = join(homeDir, ".gemini", "config", "config.json");
  const cliSettingsPath = join(homeDir, ".gemini", "antigravity-cli", "settings.json");

  const cfg = readJsonSafe(configPath);
  const cli = readJsonSafe(cliSettingsPath);

  const useAiCredits = cfg?.userSettings && typeof cfg.userSettings.useAiCredits === "boolean"
    ? cfg.userSettings.useAiCredits
    : (typeof cfg?.useAiCredits === "boolean" ? cfg.useAiCredits : null);

  const useG1Credits = cli && typeof cli.useG1Credits === "boolean"
    ? cli.useG1Credits
    : null;

  const statusLine = cli && "statusLine" in cli ? cli.statusLine : null;

  return {
    useAiCredits,
    useG1Credits,
    statusLine,
    anyEnabled: useAiCredits === true || useG1Credits === true,
    configFound: Boolean(cfg),
    cliSettingsFound: Boolean(cli)
  };
}

function normalizeAutomationItems(raw, sourceLabel) {
  const items = [];
  const pushItem = (entry, fallbackId) => {
    if (!entry || typeof entry !== "object") return;
    const enabled = entry.enabled !== false && entry.disabled !== true && entry.paused !== true && entry.status !== "paused";
    items.push({
      id: String(entry.id || entry.name || fallbackId || `auto-${items.length + 1}`),
      name: String(entry.name || entry.title || entry.id || "scheduled-task"),
      schedule: String(entry.cron || entry.cronExpression || entry.schedule || entry.interval || ""),
      enabled,
      source: sourceLabel
    });
  };

  if (Array.isArray(raw)) {
    raw.forEach((it, idx) => pushItem(it, `item-${idx + 1}`));
  } else if (raw && typeof raw === "object") {
    if (Array.isArray(raw.automations)) {
      raw.automations.forEach((it, idx) => pushItem(it, `auto-${idx + 1}`));
    } else if (Array.isArray(raw.schedules)) {
      raw.schedules.forEach((it, idx) => pushItem(it, `sched-${idx + 1}`));
    } else if (Array.isArray(raw.items)) {
      raw.items.forEach((it, idx) => pushItem(it, `item-${idx + 1}`));
    } else if (raw.cron || raw.cronExpression || raw.schedule || raw.enabled !== undefined) {
      pushItem(raw, "default");
    } else {
      for (const [k, v] of Object.entries(raw)) {
        if (v && typeof v === "object") pushItem(v, k);
      }
    }
  }
  return items;
}

function collectAutomations(agyDirs, homeDir, transcriptScheduledDetected) {
  const items = [];
  const scanRoots = [
    ...agyDirs,
    join(homeDir, ".gemini", "config")
  ];
  const seenFiles = new Set();

  for (const root of scanRoots) {
    if (!root || !existsSync(root)) continue;
    try {
      for (const ent of readdirSync(root, { withFileTypes: true })) {
        if (!/^automations/i.test(ent.name)) continue;
        const full = join(root, ent.name);
        if (seenFiles.has(full)) continue;
        seenFiles.add(full);

        if (ent.isFile() && ent.name.endsWith(".json")) {
          const parsed = readJsonSafe(full);
          if (parsed) items.push(...normalizeAutomationItems(parsed, ent.name));
        } else if (ent.isDirectory()) {
          try {
            for (const sub of readdirSync(full, { withFileTypes: true })) {
              if (!sub.isFile() || !sub.name.endsWith(".json")) continue;
              const subFull = join(full, sub.name);
              const parsed = readJsonSafe(subFull);
              if (parsed) items.push(...normalizeAutomationItems(parsed, `${ent.name}/${sub.name}`));
            }
          } catch {}
        }
      }
    } catch {}
  }

  const configPath = join(homeDir, ".gemini", "config", "config.json");
  const cfg = readJsonSafe(configPath);
  if (cfg) {
    if (cfg.automations) items.push(...normalizeAutomationItems(cfg.automations, "config.json:automations"));
    if (cfg.schedules) items.push(...normalizeAutomationItems(cfg.schedules, "config.json:schedules"));
    if (cfg.userSettings?.automations) items.push(...normalizeAutomationItems(cfg.userSettings.automations, "config.json:userSettings.automations"));
    if (cfg.userSettings?.schedules) items.push(...normalizeAutomationItems(cfg.userSettings.schedules, "config.json:userSettings.schedules"));
  }

  const activeCount = items.filter((i) => i.enabled).length;
  return {
    activeCount,
    totalCount: items.length,
    items,
    transcriptScheduledDetected: Boolean(transcriptScheduledDetected)
  };
}

function summarizeTurnsTotals(turns, compactionEvents) {
  let freshInputTokens = 0;
  let cacheReadTokens = 0;
  let thinkingTokens = 0;
  let outputTokens = 0;
  let totalOutputTokens = 0;
  let totalInputTokens = 0;
  let totalTokens = 0;
  let errorCount = 0;

  for (const t of turns) {
    freshInputTokens += t.freshInputTokens || 0;
    cacheReadTokens += t.cacheReadTokens || 0;
    thinkingTokens += t.thinkingTokens || 0;
    outputTokens += t.outputTokens || 0;
    totalOutputTokens += t.totalOutputTokens || 0;
    totalInputTokens += t.totalInputTokens || 0;
    totalTokens += t.totalTokens || 0;
    if (t.hasError) errorCount += 1;
  }

  const avgCacheHitPct = totalInputTokens > 0
    ? Number(((cacheReadTokens / totalInputTokens) * 100).toFixed(1))
    : 0;

  return {
    turnsCount: turns.length,
    freshInputTokens,
    cacheReadTokens,
    thinkingTokens,
    outputTokens,
    totalOutputTokens,
    totalInputTokens,
    totalTokens,
    avgCacheHitPct,
    compactionCount: compactionEvents.length,
    errorCount
  };
}

/**
 * Collect a full read-only audit snapshot by fusing `conversations/*.db` four-color token breakdowns
 * with `brain/<convId>/.system_generated/logs/transcript.jsonl`, credits fallback settings, and automations.
 */
export function collectAuditSnapshot({
  agyDir = "",
  brainDir = "",
  convId = "auto",
  homeDir = homedir(),
  maxConversations = 8
} = {}) {
  const effectiveHome = homeDir || homedir();
  const agyDirs = resolveCandidateAgyDirs(agyDir, effectiveHome);
  const primaryAgyDir = agyDir ? resolve(agyDir) : agyDirs[0];
  const resolvedBrainDir = brainDir ? resolve(brainDir) : join(primaryAgyDir, "brain");

  // Locate all conversations/*.db files across agyDir + fallbacks
  const dbFiles = [];
  const seenDbIds = new Set();

  for (const dir of agyDirs) {
    const convDir = join(dir, "conversations");
    if (!existsSync(convDir)) continue;
    try {
      for (const ent of readdirSync(convDir, { withFileTypes: true })) {
        if (!ent.isFile() || !ent.name.endsWith(".db")) continue;
        const id = ent.name.slice(0, -3);
        const fullPath = join(convDir, ent.name);
        let st;
        try { st = statSync(fullPath); } catch { continue; }
        if (seenDbIds.has(fullPath)) continue;
        seenDbIds.add(fullPath);
        let effectiveMtimeMs = st.mtimeMs;
        try {
          const walPath = `${fullPath}-wal`;
          if (existsSync(walPath)) {
            const wst = statSync(walPath);
            if (wst.mtimeMs > effectiveMtimeMs) effectiveMtimeMs = wst.mtimeMs;
          }
        } catch {}
        try {
          const trPath = join(dir, "brain", id, ".system_generated", "logs", "transcript.jsonl");
          if (existsSync(trPath)) {
            const tst = statSync(trPath);
            if (tst.mtimeMs > effectiveMtimeMs) effectiveMtimeMs = tst.mtimeMs;
          }
        } catch {}
        dbFiles.push({
          id,
          dbPath: fullPath,
          agyDir: dir,
          mtimeMs: effectiveMtimeMs,
          size: st.size
        });
      }
    } catch {}
  }

  dbFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const dbFilesCount = dbFiles.length;

  // Determine target conversation(s): when a specific convId is requested, parse ONLY that target for instant window switching
  const wantSpecific = Boolean(convId && convId !== "auto" && convId !== "all");
  let selectedDbs = dbFiles.slice(0, Math.max(1, maxConversations));
  if (wantSpecific) {
    const match = dbFiles.find((d) => d.id === convId);
    selectedDbs = match ? [match] : [];
  }

  const parsedConversations = [];
  let anyTranscriptScheduled = false;

  for (const item of selectedDbs) {
    const dbData = readConversationDbReadOnly(item.dbPath);
    const candidateBrainDirs = [
      resolvedBrainDir,
      join(item.agyDir, "brain")
    ];
    let transcriptPath = "";
    for (const bd of candidateBrainDirs) {
      const p = join(bd, item.id, ".system_generated", "logs", "transcript.jsonl");
      if (existsSync(p)) {
        transcriptPath = p;
        break;
      }
    }
    const transcriptEvents = transcriptPath ? readTranscriptEvents(transcriptPath) : [];
    const merged = mergeConversationTurns(item.id, dbData, transcriptEvents);
    if (merged.transcriptScheduledDetected) anyTranscriptScheduled = true;

    const source = dbData && transcriptEvents.length > 0
      ? "sqlite+transcript"
      : (dbData ? "sqlite" : (transcriptEvents.length > 0 ? "transcript" : "none"));

    parsedConversations.push({
      id: item.id,
      source,
      mtimeMs: item.mtimeMs,
      dbReadOnlyVerified: Boolean(dbData?.dbReadOnlyVerified),
      turns: merged.turns,
      compactionEvents: merged.compactionEvents,
      totals: summarizeTurnsTotals(merged.turns, merged.compactionEvents)
    });
  }

  // Fallback if no .db existed at all, check transcript-only conversations in brainDir
  if (parsedConversations.length === 0 && existsSync(resolvedBrainDir)) {
    const brainItems = [];
    try {
      for (const ent of readdirSync(resolvedBrainDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        if (wantSpecific && ent.name !== convId) continue;
        const p = join(resolvedBrainDir, ent.name, ".system_generated", "logs", "transcript.jsonl");
        if (!existsSync(p)) continue;
        try {
          const st = statSync(p);
          brainItems.push({ id: ent.name, path: p, mtimeMs: st.mtimeMs });
        } catch {}
      }
    } catch {}
    brainItems.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const bi of brainItems.slice(0, Math.max(1, maxConversations))) {
      const events = readTranscriptEvents(bi.path);
      const merged = mergeConversationTurns(bi.id, null, events);
      if (merged.transcriptScheduledDetected) anyTranscriptScheduled = true;
      parsedConversations.push({
        id: bi.id,
        source: "transcript",
        mtimeMs: bi.mtimeMs,
        dbReadOnlyVerified: true,
        turns: merged.turns,
        compactionEvents: merged.compactionEvents,
        totals: summarizeTurnsTotals(merged.turns, merged.compactionEvents)
      });
    }
  } else if (wantSpecific && !parsedConversations.some((c) => c.id === convId)) {
    const directTr = join(resolvedBrainDir, convId, ".system_generated", "logs", "transcript.jsonl");
    if (existsSync(directTr)) {
      const events = readTranscriptEvents(directTr);
      const merged = mergeConversationTurns(convId, null, events);
      if (merged.transcriptScheduledDetected) anyTranscriptScheduled = true;
      parsedConversations.unshift({
        id: convId,
        source: "transcript",
        mtimeMs: statSync(directTr).mtimeMs,
        dbReadOnlyVerified: true,
        turns: merged.turns,
        compactionEvents: merged.compactionEvents,
        totals: summarizeTurnsTotals(merged.turns, merged.compactionEvents)
      });
    }
  }

  let activeConv = null;
  if (wantSpecific) {
    activeConv = parsedConversations.find((c) => c.id === convId) || parsedConversations[0] || null;
  } else {
    activeConv = parsedConversations.find((c) => c.turns.length > 0) || parsedConversations[0] || null;
  }

  const turns = convId === "all"
    ? parsedConversations.flatMap((c) => c.turns)
    : (activeConv ? activeConv.turns : []);

  const compactionEvents = convId === "all"
    ? parsedConversations.flatMap((c) => c.compactionEvents)
    : (activeConv ? activeConv.compactionEvents : []);

  const totals = summarizeTurnsTotals(turns, compactionEvents);
  const creditsStatus = collectCreditsStatus(effectiveHome);
  const automations = collectAutomations(agyDirs, effectiveHome, anyTranscriptScheduled);

  return {
    activeConversationId: activeConv ? activeConv.id : (wantSpecific ? convId : null),
    source: activeConv ? activeConv.source : "none",
    dbReadOnlyVerified: true,
    dbFilesCount,
    turns,
    compactionEvents,
    totals,
    creditsStatus,
    automations,
    conversations: parsedConversations.map((c) => ({
      id: c.id,
      source: c.source,
      mtimeMs: c.mtimeMs,
      turnsCount: c.turns.length,
      totals: c.totals
    }))
  };
}
