function toNonNegInt(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

function normalizeHitRatio(rawRatio) {
  if (rawRatio === null || rawRatio === undefined || rawRatio === "") return null;
  const n = Number(rawRatio);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n > 1) return Math.min(1, n / 100);
  return n;
}

/**
 * Normalize raw token telemetry from SQLite snapshots or transcript metrics into
 * a unified four-color breakdown where `fresh + cached === totalInput` and
 * `cacheHitRate = totalInput > 0 ? Math.round((cached / totalInput) * 100) : 0`.
 *
 * @param {object} [raw={}]
 * @returns {{
 *   fresh: number,
 *   cached: number,
 *   thinking: number,
 *   output: number,
 *   totalInput: number,
 *   totalContext: number,
 *   cacheHitRate: number,
 *   isEstimated: boolean
 * }}
 */
export function normalizeTokenBreakdown(raw = {}) {
  const src = raw && typeof raw === "object" ? raw : {};

  const explicitFreshRaw =
    src.explicitFresh ??
    src.fresh ??
    src.freshInput ??
    src.freshInputTokens ??
    src.inputTokens ??
    src.latestInputTokens;
  const hasExplicitFresh = explicitFreshRaw !== undefined && explicitFreshRaw !== null;
  const explicitFresh = toNonNegInt(explicitFreshRaw);

  const cachedRaw =
    src.cached ??
    src.cache ??
    src.cacheHit ??
    src.cacheRead ??
    src.cacheReadTokens ??
    src.totalCacheRead ??
    src.latestCacheTokens;
  const hasExplicitCached = cachedRaw !== undefined && cachedRaw !== null;
  let cached = toNonNegInt(cachedRaw);

  const totalInputRaw =
    src.totalInput ??
    src.totalInputTokens ??
    src.totalPromptTokens ??
    src.promptTokens;
  const hasExplicitTotalInput = totalInputRaw !== undefined && totalInputRaw !== null;
  let totalInput = toNonNegInt(totalInputRaw);

  const thinking = toNonNegInt(
    src.thinking ?? src.thinkingTokens ?? src.reasoning ?? src.reasoningTokens
  );

  const rawOutput =
    src.output ??
    src.outputTokens ??
    src.completion ??
    src.completionTokens ??
    src.latestOutputTokens;
  const rawTotalOutput = src.totalOutput ?? src.totalOutputTokens;
  let output = toNonNegInt(rawOutput);
  if (output === 0 && rawTotalOutput !== undefined && rawTotalOutput !== null) {
    output = Math.max(0, toNonNegInt(rawTotalOutput) - thinking);
  }

  const ratio = normalizeHitRatio(
    src.reportedCacheHitRatio ??
      src.cacheHitRatio ??
      src.cacheHitPct ??
      src.avgCacheHitPct ??
      src.latestCacheHitPct ??
      src.cacheHitRate
  );

  let isEstimated = Boolean(src.isEstimated);
  let fresh = 0;

  if (hasExplicitTotalInput && totalInput > 0) {
    if (hasExplicitFresh && hasExplicitCached && explicitFresh + cached === totalInput) {
      fresh = explicitFresh;
    } else if (cached > totalInput) {
      if (hasExplicitFresh && explicitFresh > 0) {
        totalInput = explicitFresh + cached;
        fresh = explicitFresh;
      } else {
        cached = totalInput;
        fresh = 0;
      }
    } else if (cached > 0) {
      fresh = Math.max(0, totalInput - cached);
    } else if (
      hasExplicitFresh &&
      explicitFresh > 0 &&
      explicitFresh < totalInput &&
      !hasExplicitCached
    ) {
      fresh = explicitFresh;
      cached = Math.max(0, totalInput - fresh);
    } else if (ratio !== null && ratio > 0) {
      cached = Math.min(totalInput, Math.round(totalInput * ratio));
      fresh = Math.max(0, totalInput - cached);
      isEstimated = true;
    } else {
      fresh = totalInput;
      cached = 0;
    }
  } else if (
    hasExplicitFresh &&
    explicitFresh > 0 &&
    !hasExplicitCached &&
    ratio !== null &&
    ratio > 0 &&
    ratio < 1
  ) {
    totalInput = explicitFresh;
    cached = Math.min(totalInput, Math.round(totalInput * ratio));
    fresh = Math.max(0, totalInput - cached);
    isEstimated = true;
  } else {
    fresh = explicitFresh;
    totalInput = fresh + cached;
  }

  const totalContext = totalInput + thinking + output;
  const cacheHitRate = totalInput > 0 ? Math.round((cached / totalInput) * 100) : 0;

  return {
    fresh,
    cached,
    thinking,
    output,
    totalInput,
    totalContext,
    cacheHitRate,
    isEstimated
  };
}
