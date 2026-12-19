// Slider UI and motion engine adapted from LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider.
// Copyright (c) 2026 月上寒. MIT; see ../../THIRD-PARTY-NOTICES.md.
// Upstream c45c3fccaba43d238bce22d5023d7233e4be5ec1, lib/client.js (UI only).
// Animation replay optimizations adapted from upstream 70ebd41.

export function createUpstreamEffort() {
  var globalRoot = globalThis;
  var TRACK_HEIGHT = 28;
  var KNOB_SIZE = 28;
  var KNOB_RADIUS = KNOB_SIZE / 2;

  // Antigravity 默认三档模型 (Low / Medium / High) 无 Off 档，因此能量起点为 0、中点为 0.5；
  // 若遇到首档为 Off 的四档模型 (Off / Low / High / Max)，energyStopsFor 会自动返回 { start: 1/3, end: 2/3 }。
  var ENERGY_START = 0;
  var ENERGY_END = 0.5;

  var AG_EFFORT_LABELS = {
    off: "Off",
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "Extra",
    max: "Max"
  };

  var MOTION_REDUCED = Object.freeze({
    maxSpeed: 1e6,
    accel: 1e9,
    decel: 1e9,
    snapEps: 1e-4,
    velEps: 1e6
  });

  var MOTION_FAST = Object.freeze({
    maxSpeed: 8.5,
    accel: 95,
    decel: 75,
    snapEps: 0.002,
    velEps: 0.04
  });

  function prefersReducedMotion(win) {
    var w = win || (typeof window !== "undefined" ? window : globalRoot);
    try {
      if (w && typeof w.matchMedia === "function") {
        var mq = w.matchMedia("(prefers-reduced-motion: reduce)");
        if (mq && mq.matches) return true;
      }
    } catch (err) {
      // 忽略不支持 matchMedia 的环境
    }
    return false;
  }

  function motionMode(win) {
    return prefersReducedMotion(win) ? "quick" : "fast";
  }

  function motionParamsForMode(mode) {
    return mode === "quick" ? MOTION_REDUCED : MOTION_FAST;
  }

  function clamp01(value) {
    var num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return 0;
    if (num >= 1) return 1;
    return num;
  }

  function clampAbs(value, limit) {
    var lim = Math.max(0, Number(limit) || 0);
    var num = Number(value) || 0;
    if (num > lim) return lim;
    if (num < -lim) return -lim;
    return num;
  }

  function pctFromIndex(index, count) {
    var n = Number(count) || 0;
    if (n <= 1) return 0;
    var idx = Math.max(0, Math.min(n - 1, Math.round(Number(index) || 0)));
    return idx / (n - 1);
  }

  function indexFromPct(pct, count) {
    var n = Number(count) || 0;
    if (n <= 1) return 0;
    var p = clamp01(pct);
    return Math.max(0, Math.min(n - 1, Math.round(p * (n - 1))));
  }

  function knobOffsetOf(pct, radiusPx) {
    var p = clamp01(pct);
    var r = typeof radiusPx === "number" && Number.isFinite(radiusPx) ? radiusPx : KNOB_RADIUS;
    return "calc(" + r + "px + (100% - " + (r * 2) + "px) * " + p + ")";
  }

  function motionSettled(state, params) {
    if (!state) return true;
    var cfg = params || MOTION_FAST;
    var dist = Math.abs((Number(state.target) || 0) - (Number(state.x) || 0));
    var vel = Math.abs(Number(state.v) || 0);
    return dist <= cfg.snapEps && vel <= cfg.velEps;
  }

  function motionStep(state, dtSeconds, params) {
    if (!state) return;
    var cfg = params || MOTION_FAST;
    var dt = Number(dtSeconds);
    if (!Number.isFinite(dt) || dt <= 0) return;
    if (dt > 0.05) dt = 0.05;

    var target = clamp01(state.target);
    var x = clamp01(state.x);
    var v = Number(state.v) || 0;
    var diff = target - x;
    var dist = Math.abs(diff);

    if (dist <= cfg.snapEps && Math.abs(v) <= cfg.velEps) {
      state.x = target;
      state.v = 0;
      state.a = 0;
      return;
    }

    var dir = diff >= 0 ? 1 : -1;
    var movingTowards = v * dir >= 0;
    var stopDist = (v * v) / (2 * cfg.decel);
    var a = 0;

    if (!movingTowards) {
      a = dir * cfg.accel;
    } else if (stopDist >= dist) {
      a = -dir * cfg.decel;
    } else {
      a = dir * cfg.accel;
    }

    var nextV = clampAbs(v + a * dt, cfg.maxSpeed);
    var nextX = x + nextV * dt;

    if ((target - x) * (target - nextX) <= 0 && Math.abs(nextV) <= cfg.maxSpeed) {
      state.x = target;
      state.v = 0;
      state.a = 0;
      return;
    }

    if (nextX <= 0) {
      state.x = 0;
      state.v = Math.max(0, nextV);
      state.a = a;
      return;
    }
    if (nextX >= 1) {
      state.x = 1;
      state.v = Math.min(0, nextV);
      state.a = a;
      return;
    }

    state.x = nextX;
    state.v = nextV;
    state.a = a;
  }

  // ── 22 颗黄金分割确定性星尘与色彩引擎（Codex Nebula） ─────────────────────────
  var PARTICLE_COUNT = 22;
  var STARFIELD_DURATION_MEAN = 1.5;
  var STARFIELD_DURATION_SPREAD = 0.08;
  var STARFIELD_MIN = 0.5;
  var GOLDEN_RATIO = 0.6180339887498949;
  var MAX_SPEED_FACTOR = 2;
  var REDUCED_MOTION_SLOWDOWN = 2.6;

  function starHash01(index, salt) {
    var value = ((index + 1) * (salt || 1) * 2654435761) % 4294967296;
    return ((value >>> 8) % 1000) / 1000;
  }

  var PARTICLES = (function buildParticles() {
    var count = PARTICLE_COUNT;
    var minSlots = 3;
    var out = [];
    var i;
    for (i = 0; i < count; i += 1) {
      var b = STARFIELD_MIN + (1 - STARFIELD_MIN) * starHash01(i, 61);
      out.push({
        id: i,
        y: 0,
        phase: ((i + 1) * GOLDEN_RATIO) % 1,
        threshold: i / count,
        brightness: Math.round(b * 1000) / 1000
      });
    }
    var byPhase = [];
    for (i = 0; i < count; i += 1) byPhase.push(i);
    byPhase.sort(function (a, b) {
      return out[a].phase - out[b].phase;
    });
    var slots = null;
    for (var salt = 71; salt < 4000 && slots === null; salt += 1) {
      var candidate = [];
      for (i = 0; i < count; i += 1) candidate.push(i);
      candidate.sort(function (a, b) {
        var ha = starHash01(a, salt);
        var hb = starHash01(b, salt);
        return ha === hb ? a - b : ha - hb;
      });
      var ok = true;
      for (var k = 1; k < count && ok; k += 1) {
        if (Math.abs(candidate[k] - candidate[k - 1]) < minSlots) ok = false;
      }
      if (ok) slots = candidate;
    }
    if (slots === null) {
      slots = [];
      for (i = 0; i < count; i += 1) slots.push((i * 5) % count);
    }
    for (var rank = 0; rank < count; rank += 1) {
      var yVal = 8 + (slots[rank] / (count - 1)) * 84;
      out[byPhase[rank]].y = Math.round(yVal * 100) / 100;
    }
    for (i = 0; i < count; i += 1) {
      Object.freeze(out[i]);
    }
    return Object.freeze(out);
  })();

  function isOffLevel(text) {
    if (text === null || text === undefined) return false;
    if (typeof text === "object") {
      return isOffLevel(text.id || text.name || text.effort || text.label || "");
    }
    var s = String(text).trim().toLowerCase();
    if (!s) return false;
    return (
      s === "off" ||
      s === "none" ||
      s === "disabled" ||
      s === "0" ||
      s === "关闭" ||
      s === "关" ||
      s === "不推理" ||
      s === "无"
    );
  }

  function replayCssAnimations(el, classes, names, includeSubtree = false) {
    var alreadyActive = el.classList.contains(classes[0]);
    el.classList.add(...classes);
    if (!alreadyActive) return;
    var animations = el.getAnimations?.({ subtree: includeSubtree }) ?? [];
    for (var animation of animations) {
      if (!names.includes(animation.animationName)) continue;
      animation.currentTime = 0;
      animation.play();
    }
  }

  function energyStopsFor(levels) {
    var list = Array.isArray(levels) ? levels : [];
    var n = list.length;
    if (n <= 1) return { start: 0, end: 0.5, hasOffFirst: false };
    var first = list[0];
    var firstLabel = first && typeof first === "object" ? (first.effort || first.label || first.id || "") : String(first || "");
    var hasOffFirst = isOffLevel(firstLabel);
    var start = hasOffFirst ? 1 / (n - 1) : 0;
    var end = (start + 1) / 2;
    return { start: start, end: end, hasOffFirst: hasOffFirst };
  }

  function energyForPct(pct, startOverride) {
    var p = clamp01(pct);
    var start = typeof startOverride === "number" && Number.isFinite(startOverride) ? clamp01(startOverride) : ENERGY_START;
    if (p <= start || start >= 1) return 0;
    return clamp01((p - start) / (1 - start));
  }

  function speedFor(pct, startOverride) {
    var e = energyForPct(pct, startOverride);
    return Math.min(MAX_SPEED_FACTOR, Math.max(0.35, 2 * e));
  }

  function starDurationFor(starOrIndex, speedFactor) {
    var idx = typeof starOrIndex === "number"
      ? starOrIndex
      : (starOrIndex && typeof starOrIndex.id === "number" ? starOrIndex.id : 0);
    var speed = Math.min(
      MAX_SPEED_FACTOR,
      Math.max(0.35, typeof speedFactor === "number" && Number.isFinite(speedFactor) ? speedFactor : MAX_SPEED_FACTOR)
    );
    var spread = 1 - STARFIELD_DURATION_SPREAD + 2 * STARFIELD_DURATION_SPREAD * starHash01(idx, 29);
    return (STARFIELD_DURATION_MEAN * MAX_SPEED_FACTOR) / speed * spread;
  }

  function starDelayFor(starOrIndex, duration) {
    var idx = typeof starOrIndex === "number"
      ? starOrIndex
      : (starOrIndex && typeof starOrIndex.id === "number" ? starOrIndex.id : 0);
    var particle = PARTICLES[idx];
    var phase = particle && typeof particle.phase === "number" ? particle.phase : 0;
    var dur = typeof duration === "number" && duration > 0 ? duration : starDurationFor(idx, MAX_SPEED_FACTOR);
    var jitter = starHash01(idx, 53) * 0.03;
    return -((phase + jitter) % 1) * dur;
  }

  function starLayerOpacityFor(energyOrPct, startOverride) {
    var e = typeof startOverride === "number" ? energyForPct(energyOrPct, startOverride) : clamp01(energyOrPct);
    if (e <= 0) return 0;
    return Math.round((0.6 + 0.4 * e) * 1000) / 1000;
  }

  function parseHexRgb(hex) {
    var clean = String(hex || "").replace(/^#/, "");
    var num = parseInt(clean, 16);
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
  }

  function mixHex(hexA, hexB, t) {
    var ratio = clamp01(t);
    var a = parseHexRgb(hexA);
    var b = parseHexRgb(hexB);
    var r = Math.round(a[0] + (b[0] - a[0]) * ratio);
    var g = Math.round(a[1] + (b[1] - a[1]) * ratio);
    var bl = Math.round(a[2] + (b[2] - a[2]) * ratio);
    return (
      "#" +
      ((1 << 24) | (r << 16) | (g << 8) | bl)
        .toString(16)
        .slice(1)
    );
  }

  function fillColorFor(pct, startOverride, endOverride) {
    var p = clamp01(pct);
    var start = typeof startOverride === "number" && Number.isFinite(startOverride) ? startOverride : ENERGY_START;
    var end = typeof endOverride === "number" && Number.isFinite(endOverride) ? endOverride : ENERGY_END;
    if (p <= start + 1e-6) return "#4d93f8";
    if (p <= end + 1e-6) {
      var span1 = Math.max(1e-6, end - start);
      return mixHex("#4d93f8", "#9333ea", (p - start) / span1);
    }
    var span2 = Math.max(1e-6, 1 - end);
    return mixHex("#9333ea", "#4c1d95", (p - end) / span2);
  }

  function fillBackgroundFor(pct, startOverride, endOverride) {
    var p = clamp01(pct);
    var start = typeof startOverride === "number" && Number.isFinite(startOverride) ? startOverride : ENERGY_START;
    var end = typeof endOverride === "number" && Number.isFinite(endOverride) ? endOverride : ENERGY_END;
    if (p <= start + 1e-6) return "#4d93f8";
    var endColor = fillColorFor(p, start, end);
    if (p <= end + 1e-6) {
      var stopBlue = start > 0 ? Math.round((start / p) * 100) : 0;
      if (stopBlue <= 0) {
        return "linear-gradient(90deg, #4d93f8 0%, " + endColor + " 100%)";
      }
      return "linear-gradient(90deg, #4d93f8 0%, #4d93f8 " + stopBlue + "%, " + endColor + " 100%)";
    }
    var stopStart = start > 0 ? Math.round((start / p) * 100) : 0;
    var stopMid = Math.round((end / p) * 100);
    if (stopStart <= 0) {
      return "linear-gradient(90deg, #4d93f8 0%, #9333ea " + stopMid + "%, " + endColor + " 100%)";
    }
    return (
      "linear-gradient(90deg, #4d93f8 0%, #4d93f8 " +
      stopStart +
      "%, #9333ea " +
      stopMid +
      "%, " +
      endColor +
      " 100%)"
    );
  }

  function valueColorFor(label, index, count, isMax, hasOffFirst) {
    if (isOffLevel(label)) return "";
    var n = Number(count) || 0;
    if (n <= 1) return "";
    if (isMax || index === n - 1) return "#8b5cf6";
    var idx = typeof index === "number" && index >= 0 ? index : 0;
    var firstActive = hasOffFirst ? 1 : 0;
    if (idx <= firstActive) return "#4d93f8";
    var denom = Math.max(1, n - 1 - firstActive);
    var t = clamp01((idx - firstActive) / denom);
    return mixHex("#4d93f8", "#8b5cf6", t);
  }

  function extractEffortKey(item) {
    if (item === null || item === undefined) return "";
    if (typeof item === "string") return item;
    if (typeof item === "object") {
      return String(item.effort || item.id || item.value || item.key || item.label || "");
    }
    return String(item);
  }

  function extractEffortDisplayLabel(item, effortKey, seat) {
    if (item && typeof item === "object" && typeof item.label === "string") {
      return item.label;
    }
    if (seat && typeof seat.formatEffortLabel === "function") {
      try {
        var formatted = seat.formatEffortLabel(effortKey);
        if (formatted) return String(formatted);
      } catch (err) {
        // 忽略格式化异常
      }
    }
    var lower = String(effortKey || "").toLowerCase();
    if (AG_EFFORT_LABELS[lower]) return AG_EFFORT_LABELS[lower];
    return String(effortKey || "");
  }

  function mountCodexEffortSlider(options) {
    var opts = options || {};
    var container = opts.container;
    var seat = opts.seat;
    var doc = opts.document || (container && container.ownerDocument) || (typeof document !== "undefined" ? document : null);
    var win = opts.window || (doc && doc.defaultView) || (typeof window !== "undefined" ? window : globalRoot);

    if (!container || !doc) {
      return { unmount: function () {}, refresh: function () {} };
    }

    container.innerHTML = "";
    var rootEl = doc.createElement("div");
    rootEl.className = "ces-root";
    rootEl.setAttribute("role", "slider");
    rootEl.setAttribute("aria-label", opts.caption);

    var trackEl = doc.createElement("div");
    trackEl.className = "ces-track";
    trackEl.setAttribute("data-ces-part", "track");

    var fillEl = doc.createElement("div");
    fillEl.className = "ces-fill";
    fillEl.setAttribute("data-ces-part", "fill");
    trackEl.appendChild(fillEl);

    var energyEl = doc.createElement("div");
    energyEl.className = "ces-energy";
    energyEl.setAttribute("data-ces-part", "energy");
    var sweepEl = doc.createElement("div");
    sweepEl.className = "ces-energy__sweep";
    sweepEl.setAttribute("data-ces-part", "sweep");
    energyEl.appendChild(sweepEl);
    trackEl.appendChild(energyEl);

    var starsEl = doc.createElement("div");
    starsEl.className = "ces-stars";
    starsEl.setAttribute("data-ces-part", "stars");

    var starNodes = [];
    for (var sIdx = 0; sIdx < PARTICLES.length; sIdx += 1) {
      var p = PARTICLES[sIdx];
      var starEl = doc.createElement("span");
      starEl.className = "ces-star";
      starEl.setAttribute("data-ces-part", "star");
      starEl.style.top = p.y + "%";
      starEl.style.display = "none";

      var dotEl = doc.createElement("span");
      dotEl.className = "ces-star__dot";
      dotEl.setAttribute("data-ces-part", "particle");
      var bStr = p.brightness.toFixed(3);
      dotEl.setAttribute("data-brightness", bStr);
      dotEl.style.setProperty("--ces-b", bStr);
      starEl.appendChild(dotEl);

      starsEl.appendChild(starEl);
      starNodes.push({ el: starEl, dot: dotEl, meta: p });
    }
    trackEl.appendChild(starsEl);

    var ticksEl = doc.createElement("div");
    ticksEl.className = "ces-ticks";
    ticksEl.setAttribute("data-ces-part", "ticks");
    trackEl.appendChild(ticksEl);

    var knobEl = doc.createElement("div");
    knobEl.className = "ces-knob";
    knobEl.setAttribute("data-ces-part", "knob");
    trackEl.appendChild(knobEl);

    rootEl.appendChild(trackEl);
    container.appendChild(rootEl);

    var destroyed = false;
    var rafId = null;
    var lastFrameMs = 0;

    var dragging = false;
    var buttonDown = false;
    var draftPct = null;
    var draftIndex = null;
    var snapIndex = null;
    var lastShownMax = null;

    var motionState = null;
    var tickNodes = [];
    var lastRenderedTickCount = -1;
    var lastAppliedEnergy = -1;
    var lastAppliedSlowdown = -1;

    function nowMs() {
      if (win && win.performance && typeof win.performance.now === "function") {
        return win.performance.now();
      }
      return Date.now();
    }

    function readSeatSnapshot() {
      var rawLevels = (seat && Array.isArray(seat.effortLevels) ? seat.effortLevels : []).slice();
      var levels = rawLevels.map(function (item) {
        var key = extractEffortKey(item);
        return {
          raw: item,
          effort: key,
          label: extractEffortDisplayLabel(item, key, seat)
        };
      });
      var count = levels.length;
      var curEffort = extractEffortKey(seat && seat.currentEffort);
      var officialIndex = 0;
      for (var i = 0; i < count; i += 1) {
        if (String(levels[i].effort).toLowerCase() === String(curEffort).toLowerCase()) {
          officialIndex = i;
          break;
        }
      }
      var locked = Boolean((seat && seat.locked) || count <= 1);
      var visualMax = count === 1 && levels[0].label === "";
      var stops = energyStopsFor(levels);
      var baseName = (seat && seat.baseName) || (seat && seat.modelName) || "";
      return {
        baseName: baseName,
        levels: levels,
        count: count,
        officialIndex: officialIndex,
        locked: locked,
        visualMax: visualMax,
        energyStart: stops.start,
        energyEnd: stops.end,
        hasOffFirst: stops.hasOffFirst
      };
    }

    function currentShownIndex(snap) {
      if (dragging && draftIndex !== null) return draftIndex;
      if (snapIndex !== null) return snapIndex;
      return snap.officialIndex;
    }

    function ensureMotion(snap) {
      if (!motionState) {
        var initPct = pctFromIndex(currentShownIndex(snap), snap.count);
        motionState = {
          x: initPct,
          v: 0,
          a: 0,
          target: initPct
        };
      }
      return motionState;
    }

    function syncHeaderAndTrigger(snap, showIdx, energy, pct) {
      var count = snap.count;
      var safeIdx = Math.max(0, Math.min(Math.max(0, count - 1), showIdx));
      var levelItem = snap.levels[safeIdx];
      var label = levelItem ? levelItem.label : "";
      var isMax = snap.visualMax || (!snap.locked && count > 1 && safeIdx === count - 1 && !isOffLevel(label));
      var accentRgb = "139, 92, 246";

      if (lastShownMax !== null && isMax !== lastShownMax) {
        if (isMax) triggerMaxEffects();
        else clearMaxEffects();
      }
      lastShownMax = isMax;

      var rowEl =
        opts.row ||
        (container.closest &&
          (container.closest(".ces-ag-effort-row") ||
            container.closest('[data-ces-effort-row="true"]') ||
            container.closest('[role="menuitem"]')));

      if (rowEl) {
        if (rowEl.getAttribute("data-ces-effort-row") !== "true") {
          rowEl.setAttribute("data-ces-effort-row", "true");
        }
        if (rowEl.getAttribute("data-motion") !== "fast") {
          rowEl.setAttribute("data-motion", "fast");
        }
        if (rowEl.style && typeof rowEl.style.setProperty === "function") {
          rowEl.style.setProperty("--ces-accent-rgb", accentRgb);
        }
        if (isMax) {
          if (rowEl.getAttribute("data-ces-max") !== "true") {
            rowEl.setAttribute("data-ces-max", "true");
          }
        } else if (rowEl.hasAttribute("data-ces-max")) {
          rowEl.removeAttribute("data-ces-max");
        }
      }

      var valEl = opts.valueElement;
      if (valEl) {
        if (valEl.textContent !== label) {
          valEl.textContent = label;
          if (label && !prefersReducedMotion(win)) {
            if (valEl.__cesRiseTimer) {
              clearTimeout(valEl.__cesRiseTimer);
              valEl.__cesRiseTimer = null;
            }
            replayCssAnimations(valEl, ["ces-text-rise"], ["ces-claude-rise"]);
            valEl.__cesRiseTimer = setTimeout(function () {
              if (valEl && valEl.classList) {
                valEl.classList.remove("ces-text-rise");
              }
              valEl.__cesRiseTimer = null;
            }, 240);
          }
        }
        var vColor = snap.locked ? "" : valueColorFor(label, safeIdx, count, isMax, snap.hasOffFirst) || "";
        if (valEl.style && valEl.style.color !== vColor) {
          valEl.style.color = vColor;
        }
      }

      if (typeof opts.onVisualChange === "function") {
        try {
          opts.onVisualChange({
            index: safeIdx,
            count: count,
            label: label,
            effort: levelItem ? levelItem.effort : "",
            isMax: isMax,
            locked: snap.locked,
            baseName: snap.baseName,
            theme: "codex",
            element: "codex",
            energy: typeof energy === "number" ? energy : 0,
            pct: typeof pct === "number" ? pct : 0
          });
        } catch (err) {
          // 忽略外部视觉回调错误
        }
      }
    }

    function renderTicks(snap, effectivePct) {
      var count = snap.count;
      if (count <= 1) {
        if (ticksEl.style.display !== "none") {
          ticksEl.style.display = "none";
        }
        return;
      }
      if (ticksEl.style.display !== "") {
        ticksEl.style.display = "";
      }

      if (lastRenderedTickCount !== count) {
        ticksEl.innerHTML = "";
        tickNodes = [];
        for (var i = 0; i < count; i += 1) {
          var tick = doc.createElement("span");
          tick.className = "ces-tick";
          tick.setAttribute("data-ces-part", "tick");
          var tickPct = pctFromIndex(i, count);
          tick.style.left = knobOffsetOf(tickPct, KNOB_RADIUS);
          ticksEl.appendChild(tick);
          tickNodes.push({ el: tick, pct: tickPct });
        }
        lastRenderedTickCount = count;
      }

      for (var j = 0; j < tickNodes.length; j += 1) {
        var node = tickNodes[j];
        var reached = effectivePct + 1e-4 >= node.pct;
        var nextTickClass = reached ? "ces-tick is-on" : "ces-tick";
        if (node.el.className !== nextTickClass) {
          node.el.className = nextTickClass;
        }
      }
    }

    function applyVisualPct(snap, effectivePct, showIdx) {
      var p = snap.visualMax ? 1 : clamp01(effectivePct);
      var count = snap.count;
      var safeIdx = Math.max(0, Math.min(Math.max(0, count - 1), showIdx));
      var levelItem = snap.levels[safeIdx];
      var label = levelItem ? levelItem.label : "";
      var accentRgb = "139, 92, 246";

      if (rootEl.getAttribute("data-theme") !== "codex") rootEl.setAttribute("data-theme", "codex");
      if (trackEl.getAttribute("data-theme") !== "codex") trackEl.setAttribute("data-theme", "codex");
      if (rootEl.getAttribute("data-element") !== "codex") rootEl.setAttribute("data-element", "codex");
      if (rootEl.getAttribute("data-motion") !== "fast") rootEl.setAttribute("data-motion", "fast");
      rootEl.style.setProperty("--ces-accent-rgb", accentRgb);
      if (container && container.setAttribute) {
        if (container.getAttribute("data-theme") !== "codex") container.setAttribute("data-theme", "codex");
        if (container.getAttribute("data-element") !== "codex") container.setAttribute("data-element", "codex");
        if (container.style) container.style.setProperty("--ces-accent-rgb", accentRgb);
      }

      var nextTabIndex = snap.locked ? "-1" : "0";
      if (rootEl.getAttribute("tabindex") !== nextTabIndex) rootEl.setAttribute("tabindex", nextTabIndex);
      if (rootEl.getAttribute("aria-valuemin") !== "0") rootEl.setAttribute("aria-valuemin", "0");
      var nextValMax = String(Math.max(0, count - 1));
      if (rootEl.getAttribute("aria-valuemax") !== nextValMax) rootEl.setAttribute("aria-valuemax", nextValMax);
      var nextValNow = String(safeIdx);
      if (rootEl.getAttribute("aria-valuenow") !== nextValNow) rootEl.setAttribute("aria-valuenow", nextValNow);
      if (label) {
        if (rootEl.getAttribute("aria-valuetext") !== label) rootEl.setAttribute("aria-valuetext", label);
      } else if (rootEl.hasAttribute("aria-valuetext")) rootEl.removeAttribute("aria-valuetext");
      var nextDisabled = snap.locked ? "true" : "false";
      if (rootEl.getAttribute("aria-disabled") !== nextDisabled) rootEl.setAttribute("aria-disabled", nextDisabled);

      if (snap.locked && !snap.visualMax) {
        if (!trackEl.classList.contains("is-locked")) trackEl.classList.add("is-locked");
      } else if (trackEl.classList.contains("is-locked")) {
        trackEl.classList.remove("is-locked");
      }
      trackEl.style.cursor = snap.visualMax ? "not-allowed" : "";

      var offsetCss = knobOffsetOf(p, KNOB_RADIUS);
      var fillBg = fillBackgroundFor(p, snap.energyStart, snap.energyEnd);
      trackEl.style.setProperty("--ces-fill", offsetCss);
      trackEl.style.setProperty("--ces-fill-bg", fillBg);
      fillEl.style.width = offsetCss;
      fillEl.style.background = fillBg;
      energyEl.style.width = offsetCss;
      starsEl.style.width = offsetCss;
      knobEl.style.left = offsetCss;

      var animateTrack = !snap.locked || snap.visualMax;
      var energy = animateTrack ? energyForPct(p, snap.energyStart) : 0;

      var modeNow = motionMode(win);
      var slowdown = modeNow === "quick" ? REDUCED_MOTION_SLOWDOWN : 0.8;
      if (Math.abs(energy - lastAppliedEnergy) > 1e-5 || slowdown !== lastAppliedSlowdown) {
        lastAppliedEnergy = energy;
        lastAppliedSlowdown = slowdown;

        var energyOn = energy > 0 ? "1" : "0";
        var energyStr = String(Math.round(energy * 1000) / 1000);
        if (rootEl.getAttribute("data-energy") !== energyOn) rootEl.setAttribute("data-energy", energyOn);
        rootEl.style.setProperty("--ces-energy", energyStr);
        if (container && container.setAttribute) {
          if (container.getAttribute("data-energy") !== energyOn) container.setAttribute("data-energy", energyOn);
          if (container.style) container.style.setProperty("--ces-energy", energyStr);
        }

        var starLayerOpacity = starLayerOpacityFor(energy);
        trackEl.style.setProperty("--ces-star-opacity", String(starLayerOpacity));
        starsEl.style.opacity = String(starLayerOpacity);

        var visibleCount = Math.round(energy * PARTICLES.length);
        var speedFactor = speedFor(p, snap.energyStart);
        starsEl.setAttribute("data-count", String(visibleCount));

        for (var i = 0; i < starNodes.length; i += 1) {
          var sNode = starNodes[i];
          var dur = starDurationFor(i, speedFactor) * slowdown;
          var delay = starDelayFor(i, dur);
          sNode.el.style.display = i < visibleCount ? "" : "none";
          sNode.el.style.animationDuration = dur.toFixed(3) + "s";
          sNode.el.style.animationDelay = delay.toFixed(3) + "s";
        }
      }

      renderTicks(snap, p);
      syncHeaderAndTrigger(snap, safeIdx, energy, p);
    }

    function stopFrames() {
      if (rafId !== null && win && typeof win.cancelAnimationFrame === "function") {
        win.cancelAnimationFrame(rafId);
      }
      rafId = null;
      lastFrameMs = 0;
    }

    function stepFrame(ts) {
      rafId = null;
      if (destroyed) return;
      var snap = readSeatSnapshot();
      var m = ensureMotion(snap);
      var mode = motionMode(win);
      var params = motionParamsForMode(mode);

      var now = typeof ts === "number" && ts > 0 ? ts : nowMs();
      var dt = lastFrameMs > 0 ? (now - lastFrameMs) / 1000 : 1 / 60;
      lastFrameMs = now;

      motionStep(m, dt, params);
      var showIdx = currentShownIndex(snap);
      applyVisualPct(snap, m.x, showIdx);

      if (!motionSettled(m, params)) {
        startFrames();
      } else {
        m.x = clamp01(m.target);
        m.v = 0;
        m.a = 0;
        if (!dragging) {
          snapIndex = null;
        }
        applyVisualPct(snap, m.x, currentShownIndex(snap));
      }
    }

    function startFrames() {
      if (destroyed || rafId !== null) return;
      if (win && typeof win.requestAnimationFrame === "function") {
        rafId = win.requestAnimationFrame(stepFrame);
      } else {
        stepFrame(nowMs());
      }
    }

    function clearMaxEffects() {
      var valEl = opts.valueElement;
      if (valEl && valEl.classList && valEl.classList.contains("is-glowing")) {
        valEl.classList.remove("is-glowing");
        if (valEl.__cesGlowTimer) {
          clearTimeout(valEl.__cesGlowTimer);
          valEl.__cesGlowTimer = null;
        }
      }
    }

    function triggerMaxEffects() {
      if (prefersReducedMotion(win)) return;
      var valEl = opts.valueElement;
      if (valEl && valEl.classList) {
        if (valEl.style && typeof valEl.style.setProperty === "function") {
          valEl.style.setProperty("--ces-glow-color", "rgba(168, 85, 247, 0.9)");
        }
        replayCssAnimations(valEl, ["is-glowing"], ["ces-text-bloom", "ces-glow-flash"], true);
        if (valEl.__cesGlowTimer) {
          clearTimeout(valEl.__cesGlowTimer);
        }
        valEl.__cesGlowTimer = setTimeout(function () {
          if (valEl && valEl.classList) valEl.classList.remove("is-glowing");
          valEl.__cesGlowTimer = null;
        }, 300);
      }
    }

    function commitAtIndex(targetIndex, reason) {
      var snap = readSeatSnapshot();
      if (snap.locked || snap.count <= 1) return;
      var clampedIdx = Math.max(0, Math.min(snap.count - 1, targetIndex));
      var item = snap.levels[clampedIdx];
      if (!item) return;

      if (seat && typeof seat.selectEffort === "function") {
        try {
          seat.selectEffort(item.raw !== undefined ? item.raw : item.effort, clampedIdx);
        } catch (err) {
        }
      }
      if (typeof opts.onCommit === "function") {
        try {
          opts.onCommit(item, clampedIdx, reason);
        } catch (err) {
          // 忽略外部回调异常
        }
      }
    }

    function pctAtClientX(clientX) {
      var rect = trackEl.getBoundingClientRect ? trackEl.getBoundingClientRect() : null;
      if (!rect || !(rect.width > 0)) return null;
      var usable = Math.max(1, rect.width - KNOB_RADIUS * 2);
      var raw = (clientX - rect.left - KNOB_RADIUS) / usable;
      return clamp01(raw);
    }

    var hasDragged = false;
    var downClientX = NaN;

    function moveToClientX(clientX, isInitialDown) {
      var snap = readSeatSnapshot();
      if (snap.locked || snap.count <= 0) return;

      var ptrPct = pctAtClientX(clientX);
      if (ptrPct === null) ptrPct = pctFromIndex(snap.officialIndex, snap.count);

      var mode = motionMode(win);
      var nowIndex = indexFromPct(ptrPct, snap.count);
      var targetPct = ptrPct;

      draftPct = ptrPct;
      draftIndex = nowIndex;

      var m = ensureMotion(snap);
      if (isInitialDown && mode !== "quick") {
        m.target = pctFromIndex(nowIndex, snap.count);
        applyVisualPct(snap, m.x, nowIndex);
        startFrames();
      } else {
        m.target = targetPct;
        m.x = targetPct;
        m.v = 0;
        m.a = 0;
        stopFrames();
        applyVisualPct(snap, m.x, nowIndex);
      }
    }

    function endDrag(clientX, cancelled = false) {
      if (!dragging) return;
      var snap = readSeatSnapshot();
      var ptrPct = draftPct !== null ? draftPct : pctFromIndex(snap.officialIndex, snap.count);
      if (typeof clientX === "number") {
        var p = pctAtClientX(clientX);
        if (p !== null) ptrPct = p;
      }

      var mode = motionMode(win);
      var finalIndex = cancelled ? snap.officialIndex : indexFromPct(ptrPct, snap.count);

      var wasDragged = hasDragged;
      dragging = false;
      hasDragged = false;
      buttonDown = false;
      draftPct = null;
      draftIndex = null;
      snapIndex = finalIndex;

      if (!cancelled && finalIndex !== snap.officialIndex) {
        commitAtIndex(finalIndex, "release");
      }

      var m = ensureMotion(snap);
      m.target = pctFromIndex(finalIndex, snap.count);

      if (mode === "quick") {
        m.x = m.target;
        m.v = 0;
        m.a = 0;
        snapIndex = null;
        stopFrames();
        applyVisualPct(readSeatSnapshot(), m.x, finalIndex);
      } else {
        if (wasDragged) {
          m.x = ptrPct;
          m.v = 0;
          m.a = 0;
        }
        applyVisualPct(readSeatSnapshot(), m.x, finalIndex);
        startFrames();
      }
    }

    function swallowEvent(ev) {
      if (!ev) return;
      if (typeof ev.stopPropagation === "function") ev.stopPropagation();
    }

    function onPointerDown(ev) {
      if (ev && typeof ev.button === "number" && ev.button !== 0) return;
      var snap = readSeatSnapshot();
      if (snap.locked || snap.count <= 1) return;
      swallowEvent(ev);
      if (typeof ev.preventDefault === "function") ev.preventDefault();

      dragging = true;
      hasDragged = false;
      downClientX = Number(ev && ev.clientX);
      buttonDown = true;
      snapIndex = null;

      try {
        if (trackEl.setPointerCapture && ev.pointerId !== undefined) {
          trackEl.setPointerCapture(ev.pointerId);
        }
      } catch (err) {
        // 忽略不支持 pointerCapture 的环境
      }

      moveToClientX(ev.clientX, true);
    }

    function onPointerMove(ev) {
      if (!dragging) return;
      if (ev && ev.buttons === 0 && !buttonDown) return;
      swallowEvent(ev);
      var cx = Number(ev && ev.clientX);
      if (!hasDragged && (!Number.isFinite(downClientX) || !Number.isFinite(cx) || Math.abs(cx - downClientX) >= 1)) {
        hasDragged = true;
      }
      moveToClientX(ev.clientX, false);
    }

    function onPointerUp(ev) {
      if (!dragging) return;
      swallowEvent(ev);
      endDrag(ev && typeof ev.clientX === "number" ? ev.clientX : undefined);
      try {
        if (trackEl.releasePointerCapture && ev && ev.pointerId !== undefined) {
          trackEl.releasePointerCapture(ev.pointerId);
        }
      } catch (err) {
        // 忽略释放失败
      }
    }

    function onPointerCancel(ev) {
      if (!dragging) return;
      swallowEvent(ev);
      endDrag(undefined, true);
    }

    function onKeyDown(ev) {
      var snap = readSeatSnapshot();
      if (snap.locked || snap.count <= 1) return;
      var key = ev && ev.key;
      var curIdx = currentShownIndex(snap);
      var nextIdx = null;
      if (key === "ArrowLeft" || key === "ArrowDown") {
        nextIdx = Math.max(0, curIdx - 1);
      } else if (key === "ArrowRight" || key === "ArrowUp") {
        nextIdx = Math.min(snap.count - 1, curIdx + 1);
      } else if (key === "Home") {
        nextIdx = 0;
      } else if (key === "End") {
        nextIdx = snap.count - 1;
      } else {
        return;
      }
      swallowEvent(ev);
      if (typeof ev.preventDefault === "function") ev.preventDefault();

      snapIndex = nextIdx;
      commitAtIndex(nextIdx, "key");
      var m = ensureMotion(snap);
      m.target = pctFromIndex(nextIdx, snap.count);

      if (motionMode(win) === "quick") {
        m.x = m.target;
        m.v = 0;
        m.a = 0;
        snapIndex = null;
        stopFrames();
        applyVisualPct(readSeatSnapshot(), m.x, nextIdx);
      } else {
        applyVisualPct(readSeatSnapshot(), m.x, nextIdx);
        startFrames();
      }
    }

    function onBlockMenuClose(ev) {
      swallowEvent(ev);
    }

    trackEl.addEventListener("pointerdown", onPointerDown);
    trackEl.addEventListener("pointermove", onPointerMove);
    trackEl.addEventListener("pointerup", onPointerUp);
    trackEl.addEventListener("pointercancel", onPointerCancel);
    trackEl.addEventListener("lostpointercapture", onPointerCancel);
    trackEl.addEventListener("click", onBlockMenuClose);
    trackEl.addEventListener("mouseup", onBlockMenuClose);
    rootEl.addEventListener("keydown", onKeyDown);

    function syncFromExternal() {
      if (destroyed || dragging) return;
      var snap = readSeatSnapshot();
      var m = ensureMotion(snap);
      var targetIdx = snap.officialIndex;
      var targetPct = pctFromIndex(targetIdx, snap.count);
      m.target = targetPct;

      if (
        snap.locked ||
        motionMode(win) === "quick" ||
        motionSettled(m, motionParamsForMode(motionMode(win)))
      ) {
        m.x = targetPct;
        m.v = 0;
        m.a = 0;
        snapIndex = null;
        stopFrames();
        applyVisualPct(snap, m.x, targetIdx);
      } else {
        applyVisualPct(snap, m.x, targetIdx);
        startFrames();
      }
    }

    var offSeat =
      seat && typeof seat.subscribe === "function"
        ? seat.subscribe(function () {
            syncFromExternal();
          })
        : function () {};

    var initSnap = readSeatSnapshot();
    var initMotion = ensureMotion(initSnap);
    initMotion.x = pctFromIndex(initSnap.officialIndex, initSnap.count);
    initMotion.target = initMotion.x;
    applyVisualPct(initSnap, initMotion.x, initSnap.officialIndex);

    return {
      unmount: function () {
        destroyed = true;
        stopFrames();
        clearMaxEffects();
        var valEl = opts.valueElement;
        if (valEl && valEl.__cesRiseTimer) {
          clearTimeout(valEl.__cesRiseTimer);
          valEl.__cesRiseTimer = null;
        }
        valEl?.classList.remove("ces-text-rise");
        if (typeof offSeat === "function") offSeat();
        trackEl.removeEventListener("pointerdown", onPointerDown);
        trackEl.removeEventListener("pointermove", onPointerMove);
        trackEl.removeEventListener("pointerup", onPointerUp);
        trackEl.removeEventListener("pointercancel", onPointerCancel);
        trackEl.removeEventListener("lostpointercapture", onPointerCancel);
        trackEl.removeEventListener("click", onBlockMenuClose);
        trackEl.removeEventListener("mouseup", onBlockMenuClose);
        rootEl.removeEventListener("keydown", onKeyDown);
        if (rootEl.parentNode === container) {
          container.removeChild(rootEl);
        }
      },
      refresh: function () {
        syncFromExternal();
      }
    };
  }

  return { mountCodexEffortSlider, valueColorFor };
}

export const UPSTREAM_EFFORT_CSS = `
@keyframes ces-sweep {
  0% { transform: translateX(100%); }
  100% { transform: translateX(-100%); }
}
@keyframes ces-star-sweep {
  0% { transform: translate3d(0, 0, 0); opacity: 0; }
  6% { opacity: 1; }
  94% { opacity: 1; }
  100% { transform: translate3d(-100%, 0, 0); opacity: 0; }
}
.ces-inline {
  width: 100%;
  box-sizing: border-box;
  padding-top: 6px;
  user-select: none !important;
  -webkit-user-select: none !important;
}
.ces-root,
.ces-root:focus,
.ces-root:focus-visible,
.ces-root:focus-within {
  position: relative;
  width: 100%;
  box-sizing: border-box;
  box-shadow: none !important;
  user-select: none !important;
  -webkit-user-select: none !important;
  -webkit-tap-highlight-color: transparent !important;
}
.ces-track {
  position: relative;
  width: 100%;
  height: 28px;
  border-radius: 999px;
  background: rgba(128, 128, 145, 0.18);
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.24), inset 0 0 0 1px rgba(255, 255, 255, 0.06);
  cursor: pointer;
  touch-action: none;
  box-sizing: border-box;
  transition: opacity 0.15s ease, box-shadow 0.2s ease, border-radius 0.18s ease;
}
.ces-inline[data-energy='1'] .ces-track,
.ces-root[data-energy='1'] .ces-track {
  box-shadow: 0 0 calc(var(--ces-energy, 0) * 14px) rgba(var(--ces-accent-rgb, 168, 85, 247), 0.42), inset 0 1px 2px rgba(0, 0, 0, 0.24);
}
.ces-inline[data-energy='0'] .ces-star,
.ces-inline[data-energy='0'] .ces-energy__sweep,
.ces-root[data-energy='0'] .ces-star,
.ces-root[data-energy='0'] .ces-energy__sweep {
  animation-play-state: paused;
}
.ces-track.is-locked {
  opacity: 0.45;
  cursor: not-allowed;
  filter: saturate(0.25);
}
.ces-fill {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  width: var(--ces-fill, 14px);
  border-radius: 14px 0 0 14px;
  background: var(--ces-fill-bg, #4d93f8);
  pointer-events: none;
  will-change: width, background;
}
.ces-energy {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  width: var(--ces-fill, 14px);
  border-radius: 14px 0 0 14px;
  overflow: hidden;
  pointer-events: none;
  opacity: var(--ces-energy, 0);
  transition: opacity 0.2s ease;
  background: linear-gradient(90deg, #3b1178 0%, #6d28d9 30%, #9333ea 62%, #c084fc 100%);
}
.ces-root {
  --ces-sweep-dur: 1.92s;
}
.ces-energy__sweep {
  position: absolute;
  inset: 0;
  background: linear-gradient(100deg, transparent 18%, rgba(255, 255, 255, 0.30) 50%, transparent 82%);
  transform: translateX(100%);
  animation: ces-sweep var(--ces-sweep-dur, 1.92s) linear infinite;
  pointer-events: none;
}
.ces-stars {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  width: var(--ces-fill, 14px);
  border-radius: 14px 0 0 14px;
  opacity: var(--ces-star-opacity, 0);
  transition: opacity 0.2s ease;
  pointer-events: none;
  overflow: hidden;
}
.ces-star {
  position: absolute;
  left: 0;
  right: 0;
  height: 3px;
  margin-top: -1.5px;
  pointer-events: none;
  animation-name: ces-star-sweep;
  animation-timing-function: linear;
  animation-iteration-count: infinite;
}
.ces-star__dot {
  position: absolute;
  left: 100%;
  top: 0;
  width: 3px;
  height: 3px;
  margin-left: -1.5px;
  border-radius: 50%;
  background: #f5f3ff;
  box-shadow: 0 0 5px rgba(216, 180, 254, 0.95);
  opacity: var(--ces-b, 1);
  transform: scale(var(--ces-b, 1));
}
.ces-ticks {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.ces-tick {
  position: absolute;
  top: 50%;
  width: 3px;
  height: 3px;
  margin: -1.5px 0 0 -1.5px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.28);
  pointer-events: none;
  transition: background-color 0.12s ease;
}
.ces-tick.is-on {
  background: rgba(255, 255, 255, 0.65);
}
.ces-knob {
  position: absolute;
  top: 50%;
  left: var(--ces-fill, 14px);
  width: 28px;
  height: 28px;
  margin: -14px 0 0 -14px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 5px rgba(0, 0, 0, 0.34), 0 0 0 0.5px rgba(0, 0, 0, 0.06);
  pointer-events: none;
  will-change: left;
}
@keyframes ces-claude-rise {
  0% { transform: translateY(85%) scale(0.96); opacity: 0; }
  55% { opacity: 1; }
  80% { transform: translateY(-6%) scale(1.01); }
  100% { transform: translateY(0) scale(1); opacity: 1; }
}
.ces-ag-effort-row {
  --ces-rise-dur: 0.20s;
  --ces-glow-dur: 0.28s;
}
.ces-ag-effort-value.ces-text-rise {
  animation: ces-claude-rise var(--ces-rise-dur, 0.24s) cubic-bezier(0.2, 0.85, 0.25, 1) forwards;
}
.ces-ag-effort-value.ces-text-rise.is-glowing {
  animation: ces-claude-rise var(--ces-rise-dur, 0.24s) cubic-bezier(0.2, 0.85, 0.25, 1) forwards, ces-text-bloom var(--ces-glow-dur, 0.36s) cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
.ces-ag-section,
.ces-ag-section:focus,
.ces-ag-section:focus-visible,
.ces-ag-section * {
  user-select: none !important;
  -webkit-user-select: none !important;
  -webkit-tap-highlight-color: transparent !important;
}
.ces-ag-section {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  width: 100%;
  box-sizing: border-box;
}
.ces-ag-effort-row {
  display: flex;
  flex-direction: column;
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px 8px 8px;
  border-radius: 6px;
  transition: box-shadow 0.2s ease, background-color 0.2s ease;
}
.ces-ag-effort-row:hover {
  background-color: rgba(128, 128, 145, 0.08);
}
.ces-ag-effort-row[data-ces-max='true'], [data-ces-effort-row='true'][data-ces-max='true'] {
  box-shadow: inset 0 0 0 1px rgba(var(--ces-accent-rgb, 139, 92, 246), 0.42), 0 0 14px -4px rgba(var(--ces-accent-rgb, 139, 92, 246), 0.42) !important;
  background-color: rgba(var(--ces-accent-rgb, 139, 92, 246), 0.06);
}
.ces-ag-effort-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  font-size: 12px;
  line-height: 16px;
}
.ces-ag-effort-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: inherit;
  font-weight: 500;
  opacity: 0.9;
}
.ces-ag-effort-value {
  position: relative;
  z-index: 1;
  display: inline-block;
  font-size: 12px;
  font-weight: 600;
  transition: color 0.15s ease;
}
.ces-ag-effort-value::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  width: 52px;
  height: 26px;
  border-radius: 999px;
  transform: translate(-50%, -50%) scale(0.6);
  background: radial-gradient(ellipse at center, var(--ces-glow-color, rgba(168, 85, 247, 0.85)) 0%, var(--ces-glow-color, rgba(168, 85, 247, 0.45)) 45%, rgba(168, 85, 247, 0) 75%);
  filter: blur(8px);
  pointer-events: none;
  opacity: 0;
  z-index: -1;
}
@keyframes ces-glow-flash {
  0% {
    opacity: 0.95;
    transform: translate(-50%, -50%) scale(0.65);
    filter: blur(6px);
  }
  25% {
    opacity: 1;
    transform: translate(-50%, -50%) scale(1.15);
    filter: blur(8px);
  }
  100% {
    opacity: 0;
    transform: translate(-50%, -50%) scale(1.5);
    filter: blur(14px);
  }
}
@keyframes ces-text-bloom {
  0% { text-shadow: 0 0 8px var(--ces-glow-color, #c084fc); }
  30% { text-shadow: 0 0 14px var(--ces-glow-color, #c084fc), 0 0 3px #ffffff; }
  100% { text-shadow: none; }
}
.ces-ag-effort-value.is-glowing {
  animation: ces-text-bloom var(--ces-glow-dur, 0.36s) cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
.ces-ag-effort-value.is-glowing::after {
  animation: ces-glow-flash var(--ces-glow-dur, 0.36s) cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
@media (prefers-reduced-motion: reduce) {
  .ces-ag-effort-value.is-glowing { animation: none !important; }
  .ces-ag-effort-value.is-glowing::after { animation: none !important; }
  .ces-ag-effort-value.ces-text-rise { animation: none !important; }
}
`;
