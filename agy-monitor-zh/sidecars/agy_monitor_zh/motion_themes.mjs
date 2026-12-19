// Shared model palette classification for dock Orchestrator and model dots.
// Self-contained factory so deck_injector.mjs can serialize createMotionThemes.toString().

export function createMotionThemes() {
  var GEMINI_PALETTES = Object.freeze({
    neon: Object.freeze({
      id: 'neon',
      family: 'gemini',
      stops: Object.freeze(['#3d0d26', '#7a193f', '#a82c52', '#bd534a']),
      accent: '#e14d67',
      core: Object.freeze([228, 92, 118]),
      glow: Object.freeze([248, 198, 192]),
    }),
    argon: Object.freeze({
      id: 'argon',
      family: 'gemini',
      stops: Object.freeze(['#19163c', '#342c7a', '#533ba6', '#6f58ba']),
      accent: '#7c5ce6',
      core: Object.freeze([148, 126, 232]),
      glow: Object.freeze([214, 218, 250]),
    }),
    hydrogen: Object.freeze({
      id: 'hydrogen',
      family: 'gemini',
      stops: Object.freeze(['#0d2e45', '#155275', '#217c9e', '#3c9cb5']),
      accent: '#38a3c7',
      core: Object.freeze([96, 192, 218]),
      glow: Object.freeze([204, 238, 248]),
    }),
    carbon: Object.freeze({
      id: 'carbon',
      family: 'gemini',
      stops: Object.freeze(['#151518', '#1f1f24', '#2b2b32', '#383840']),
      accent: '#c78c3c',
      core: Object.freeze([206, 162, 92]),
      glow: Object.freeze([238, 222, 186]),
    }),
    flash: Object.freeze({
      id: 'flash',
      family: 'gemini',
      stops: Object.freeze(['#3a2d0a', '#6e5412', '#a37b18', '#cca024']),
      accent: '#eab308',
      core: Object.freeze([234, 184, 36]),
      glow: Object.freeze([254, 244, 188]),
    }),
  });

  var CLAUDE_PALETTES = Object.freeze({
    opus: Object.freeze({
      id: 'opus',
      family: 'claude',
      stops: Object.freeze(['#3a1d10', '#843b1c', '#bc5a2e', '#e07b53']),
      accent: '#e07b53',
      core: Object.freeze([224, 123, 83]),
      glow: Object.freeze([255, 226, 206]),
    }),
    sonnet: Object.freeze({
      id: 'sonnet',
      family: 'claude',
      stops: Object.freeze(['#33221d', '#6e3c2e', '#9c5640', '#ba7256']),
      accent: '#d47c5d',
      core: Object.freeze([212, 134, 102]),
      glow: Object.freeze([248, 224, 210]),
    }),
    haiku: Object.freeze({
      id: 'haiku',
      family: 'claude',
      stops: Object.freeze(['#1a2d2d', '#2b5452', '#3f7874', '#5b9690']),
      accent: '#5ea8a0',
      core: Object.freeze([112, 184, 176]),
      glow: Object.freeze([212, 242, 238]),
    }),
  });

  var CODEX_PALETTE = Object.freeze({
    id: 'codex',
    family: 'codex',
    stops: Object.freeze(['#2563eb', '#6d28d9', '#5b21b6', '#4c1d95']),
    accent: '#8b5cf6',
    core: Object.freeze([139, 92, 246]),
    glow: Object.freeze([224, 231, 255]),
  });

  function classifyModel(name) {
    var raw = String(name || '').replace(/^Orchestrator\s*→\s*/i, '').trim();
    if (!raw) return { family: 'codex', element: 'codex' };
    if (/claude/i.test(raw)) {
      if (/sonnet/i.test(raw)) return { family: 'claude', element: 'sonnet' };
      if (/haiku/i.test(raw)) return { family: 'claude', element: 'haiku' };
      return { family: 'claude', element: 'opus' };
    }
    if (/\bneon\b/i.test(raw)) return { family: 'gemini', element: 'neon' };
    if (/\bargon\b/i.test(raw)) return { family: 'gemini', element: 'argon' };
    if (/\bhydrogen\b/i.test(raw)) return { family: 'gemini', element: 'hydrogen' };
    if (/\bcarbon\b/i.test(raw)) return { family: 'gemini', element: 'carbon' };
    if (/gemini|\bflash\b/i.test(raw)) return { family: 'gemini', element: 'flash' };
    return { family: 'codex', element: 'codex' };
  }

  function resolvePalette(baseName) {
    var cls = classifyModel(baseName);
    if (cls.family === 'gemini') {
      return GEMINI_PALETTES[cls.element] || GEMINI_PALETTES.flash;
    }
    if (cls.family === 'claude') {
      return CLAUDE_PALETTES[cls.element] || CLAUDE_PALETTES.opus;
    }
    return CODEX_PALETTE;
  }

  function dotColorFor(baseName) {
    return resolvePalette(baseName).accent;
  }

  function resolveOrchestratorEngine() {
    return { kind: 'classic', style: 'dock', shape: 'pill' };
  }

  return {
    GEMINI_PALETTES: GEMINI_PALETTES,
    CLAUDE_PALETTES: CLAUDE_PALETTES,
    CODEX_PALETTE: CODEX_PALETTE,
    classifyModel: classifyModel,
    resolvePalette: resolvePalette,
    dotColorFor: dotColorFor,
    resolveOrchestratorEngine: resolveOrchestratorEngine,
  };
}

export function motionThemes() {
  return motionThemes.instance ??= createMotionThemes();
}
