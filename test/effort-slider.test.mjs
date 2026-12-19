import test from 'node:test';
import assert from 'node:assert/strict';
import { createUpstreamEffort } from '../agy-monitor-zh/sidecars/agy_monitor_zh/effort_upstream.mjs';
import { createMotionThemes } from '../agy-monitor-zh/sidecars/agy_monitor_zh/motion_themes.mjs';

function makeElement() {
  const attributes = new Map();
  const classes = new Set();
  const listeners = new Map();
  return {
    children: [],
    classList: {
      add(...names) { for (const name of names) classes.add(name); },
      remove(...names) { for (const name of names) classes.delete(name); },
      contains: name => classes.has(name),
    },
    style: { setProperty(name, value) { this[name] = value; } },
    setAttribute: (name, value) => attributes.set(name, value),
    getAttribute: name => attributes.get(name),
    hasAttribute: name => attributes.has(name),
    removeAttribute: name => attributes.delete(name),
    appendChild(child) { this.children.push(child); child.parentNode = this; },
    removeChild(child) {
      this.children.splice(this.children.indexOf(child), 1);
      child.parentNode = null;
    },
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: name => listeners.delete(name),
    dispatch: (name, event) => listeners.get(name)?.(event),
  };
}

function mountSlider(baseName, startingEffort) {
  const frames = new Map();
  const levels = [{ effort: 'low', label: 'Low' }, { effort: 'medium', label: 'Medium' }, { effort: 'high', label: 'High' }];
  const motion = { matches: false };
  let frameId = 0;
  let now = 1;
  const window = {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    requestAnimationFrame(callback) { frames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame: id => frames.delete(id),
    matchMedia: () => motion,
    performance: { now: () => now },
  };
  const document = {
    body: makeElement(),
    documentElement: makeElement(),
    createElement() {
      const element = makeElement();
      element.getBoundingClientRect = () => ({ width: 280, height: 28, left: 0 });
      return element;
    },
  };
  const container = makeElement();
  const value = makeElement();
  const selections = [];
  const seat = {
    baseName,
    currentEffort: startingEffort,
    effortLevels: levels,
    selectEffort(item) {
      selections.push(item.effort);
      this.currentEffort = item.effort;
    },
  };
  const slider = createUpstreamEffort().mountCodexEffortSlider({ container, valueElement: value, seat, document, window });
  const root = container.children[0];
  return {
    slider, value, root, track: root.children[0], selections, frames, motion,
    tick(time) {
      now = time;
      const scheduled = [...frames.values()];
      frames.clear();
      for (const callback of scheduled) callback(time);
    },
  };
}

const pointer = clientX => ({ clientX, button: 0, buttons: 1, pointerId: 1 });

test('dragging across tiers previews their effects and only commits the release tier', t => {
  const { slider, value, track, selections } = mountSlider('Gemini', 'low');
  t.after(() => slider.unmount());

  track.dispatch('pointerdown', pointer(140));
  assert.equal(value.textContent, 'Medium');
  track.dispatch('pointermove', pointer(266));
  assert.equal(value.textContent, 'High');
  assert.equal(value.classList.contains('is-glowing'), true);
  track.dispatch('pointermove', pointer(140));
  assert.equal(value.textContent, 'Medium');
  assert.deepEqual(selections, []);

  track.dispatch('pointerup', pointer(140));
  track.dispatch('lostpointercapture', pointer(140));
  assert.deepEqual(selections, ['medium']);
});

test('tap and keyboard commit without waiting for the slider animation', t => {
  const { slider, root, track, selections } = mountSlider('Gemini', 'low');
  t.after(() => slider.unmount());

  track.dispatch('pointerdown', pointer(140));
  track.dispatch('pointerup', pointer(140));
  assert.deepEqual(selections, ['medium']);
  root.dispatch('keydown', { key: 'ArrowRight' });
  assert.deepEqual(selections, ['medium', 'high']);
});

test('pointer cancellation discards the draft and restores the selected tier', t => {
  const { slider, value, track, selections } = mountSlider('Gemini', 'low');
  t.after(() => slider.unmount());

  track.dispatch('pointerdown', pointer(14));
  track.dispatch('pointermove', pointer(266));
  assert.equal(value.textContent, 'High');
  track.dispatch('pointercancel', pointer(266));
  assert.equal(value.textContent, 'Low');
  assert.deepEqual(selections, []);
});

test('switching tiers replays only the matching CSS effects without reading offsetWidth', t => {
  const { slider, value, root } = mountSlider('Gemini', 'low');
  t.after(() => slider.unmount());
  let widthReads = 0;
  Object.defineProperty(value, 'offsetWidth', { get() { widthReads++; return 100; } });
  const replayed = [];
  const rise = { animationName: 'ces-claude-rise', currentTime: 80, play: () => replayed.push('rise') };
  const glow = { animationName: 'ces-glow-flash', currentTime: 100, play: () => replayed.push('glow') };
  const other = { currentTime: 160, play: () => replayed.push('other') };
  value.getAnimations = ({ subtree }) => [rise, other, ...(subtree ? [glow] : [])];

  root.dispatch('keydown', { key: 'ArrowRight' });
  value.classList.add('is-glowing');
  root.dispatch('keydown', { key: 'End' });

  assert.equal(value.textContent, 'High');
  assert.equal(widthReads, 0);
  assert.deepEqual(replayed, ['rise', 'glow', 'rise']);
  assert.equal(rise.currentTime, 0);
  assert.equal(glow.currentTime, 0);
  assert.equal(other.currentTime, 160);
});

test('tapping glides smoothly from the current position without teleporting in fast mode', t => {
  const { slider, track, selections, frames, tick } = mountSlider('Codex', 'low');
  t.after(() => slider.unmount());
  track.dispatch('pointerdown', pointer(266));
  assert.equal(track.style['--ces-fill'], 'calc(14px + (100% - 28px) * 0)', 'knob stays at origin on pointerdown rather than teleporting');
  assert.ok(frames.size > 0, 'schedules rAF glide immediately');
  track.dispatch('pointerup', pointer(266));
  assert.deepEqual(selections, ['high']);
  let count = 0;
  for (let time = 17; frames.size > 0 && count < 120; time += 16) {
    tick(time);
    count++;
  }
  assert.equal(frames.size, 0, 'glide settles completely');
  assert.equal(track.style['--ces-fill'], 'calc(14px + (100% - 28px) * 1)');
  assert.ok(count >= 3 && count < 40, `expected fast glide (${count} frames) to finish quickly`);
});

test('slider uses the 1/2 midpoint rule without 1/3 ratchet or flick inertia', t => {
  const { slider, track, selections, tick } = mountSlider('Gemini', 'low');
  t.after(() => slider.unmount());
  // Move to 40% of the first interval (past 1/3, before 1/2 midpoint) quickly (as a flick)
  track.dispatch('pointerdown', pointer(14));
  tick(17);
  track.dispatch('pointermove', pointer(64.4)); // 14 + 0.20 * 252 (between Low=0 and Medium=0.5)
  tick(33);
  track.dispatch('pointerup', pointer(64.4));
  assert.deepEqual(selections, [], 'below 1/2 midpoint does not advance even past 1/3 or on fast move');
});

test('motionThemes classifies Gemini 5 elements (with Flash fallback), Claude 3 models, and Codex accurately', () => {
  const mt = createMotionThemes();
  assert.deepEqual(mt.classifyModel('Gemini 4 Neon'), { family: 'gemini', element: 'neon' });
  assert.deepEqual(mt.classifyModel('Gemini 4 Argon'), { family: 'gemini', element: 'argon' });
  assert.deepEqual(mt.classifyModel('Gemini 4 Hydrogen'), { family: 'gemini', element: 'hydrogen' });
  assert.deepEqual(mt.classifyModel('Gemini 4 Carbon'), { family: 'gemini', element: 'carbon' });
  assert.deepEqual(mt.classifyModel('Gemini 3 Pro'), { family: 'gemini', element: 'flash' });
  assert.deepEqual(mt.classifyModel('Gemini 3 Flash'), { family: 'gemini', element: 'flash' });
  assert.deepEqual(mt.classifyModel('Orchestrator → Gemini 4 Argon'), { family: 'gemini', element: 'argon' });
  assert.deepEqual(mt.classifyModel('Claude Opus 4.6'), { family: 'claude', element: 'opus' });
  assert.deepEqual(mt.classifyModel('Claude Sonnet 4.6'), { family: 'claude', element: 'sonnet' });
  assert.deepEqual(mt.classifyModel('Claude Haiku 4.5'), { family: 'claude', element: 'haiku' });
  assert.deepEqual(mt.classifyModel('Claude'), { family: 'claude', element: 'opus' });
  assert.deepEqual(mt.classifyModel('GPT-5.4 Codex'), { family: 'codex', element: 'codex' });
  assert.equal(mt.dotColorFor('Claude Opus 4.6'), mt.CLAUDE_PALETTES.opus.accent);
  assert.equal(mt.dotColorFor('Claude Opus 4.6'), '#e07b53');
  assert.ok(mt.CLAUDE_PALETTES.opus.core[0] > mt.CLAUDE_PALETTES.opus.core[2], 'Opus slider core should be warm orange, not purple');
  assert.equal(mt.dotColorFor('Claude Sonnet 4.6'), mt.CLAUDE_PALETTES.sonnet.accent);
  assert.equal(mt.dotColorFor('Claude Haiku 4.5'), mt.CLAUDE_PALETTES.haiku.accent);
  assert.equal(mt.dotColorFor('Gemini 4 Neon'), mt.GEMINI_PALETTES.neon.accent);
  assert.equal(mt.dotColorFor('GPT-5.4 Codex'), '#8b5cf6');
  assert.equal(mt.dotColorFor('Gemini 3 Flash'), '#eab308');
  assert.equal(mt.resolvePalette('Claude Opus 5.5').id, 'opus');
  assert.equal(mt.resolvePalette('Claude Sonnet 5.5').id, 'sonnet');
  assert.equal(mt.resolvePalette('Gemini 3.8 Flash').id, 'flash');
  assert.deepEqual(mt.resolveOrchestratorEngine({}, 'Gemini 4 Neon'), { kind: 'classic', style: 'dock', shape: 'pill' });
  assert.deepEqual(mt.resolveOrchestratorEngine({}, 'Claude Sonnet 4.6'), { kind: 'classic', style: 'dock', shape: 'pill' });
});

test('Codex slider enforces codex theme, highlight ticks, and fast motion across all models', t => {
  const run = mountSlider('Gemini 4 Neon', 'high');
  t.after(() => run.slider.unmount());
  assert.equal(run.root.getAttribute('data-theme'), 'codex');
  assert.equal(run.root.getAttribute('data-element'), 'codex');
  assert.equal(run.root.getAttribute('data-motion'), 'fast');
  const ticks = run.track.children.find(c => c.className === 'ces-ticks');
  assert.equal(ticks.children.length, 3);
  assert.ok(ticks.children.every(tk => tk.className === 'ces-tick is-on'));
  const stars = run.track.children.find(c => c.className === 'ces-stars');
  const firstDur = parseFloat(stars.children[0].style.animationDuration);
  assert.ok(Number.isFinite(firstDur) && firstDur > 0);
});
