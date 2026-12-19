import { createUpstreamEffort, UPSTREAM_EFFORT_CSS } from './effort_upstream.mjs';
import { motionThemes } from './motion_themes.mjs';

const ORCHESTRATOR_CSS = `
.dk-orch-slot {
  position: relative;
  width: 100%;
  box-sizing: border-box;
  margin: 5px 0 0;
  padding: 0;
  --orch-dur: 0.16s;
  --orch-burst-dur: 0.30s;
  --orch-icon-dur: 0.18s;
}
.dk-orch-slot[hidden] { display: none !important; }
.dk-orch-slot[data-style="dock"]:not([hidden]) + .agy-effort {
  margin-top: 0 !important;
}
.dk-orch-btn {
  position: relative;
  width: 100%;
  height: 30px;
  border: 0;
  padding: 0;
  margin: 0;
  border-radius: 8px;
  background: rgba(var(--orch-core-rgb, 139, 92, 246), 0.06);
  box-shadow: inset 0 0 0 1px rgba(var(--orch-core-rgb, 139, 92, 246), 0.42), 0 0 14px -4px rgba(var(--orch-core-rgb, 139, 92, 246), 0.35);
  overflow: hidden;
  font: inherit;
  cursor: pointer;
  outline: none;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  user-select: none;
  -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent;
  transition: transform 0.14s ease;
  --orch-off-text: color-mix(in srgb, var(--foreground, CanvasText) 74%, var(--orch-accent));
}
.dk-orch-btn:focus-visible {
  outline: 2px solid var(--orch-accent);
  outline-offset: -2px;
}
.dk-orch-btn[aria-disabled="true"] {
  opacity: 0.5;
  cursor: not-allowed;
}
.dk-orch-btn:not([aria-disabled="true"]):active {
  transform: scale3d(0.98, 0.98, 1);
}
.dk-orch-svg {
  width: 15px;
  height: 15px;
  flex: 0 0 auto;
  overflow: visible;
}
.dk-orch-svg.ico-gravity .orbit-ring {
  transform-origin: 8px 8px;
  transition: transform var(--orch-icon-dur) cubic-bezier(0.22, 1, 0.36, 1);
  will-change: transform;
}
.dk-orch-btn[aria-checked="true"] .dk-orch-svg.ico-gravity .orbit-ring { transform: rotate(180deg); }

@keyframes dk-orch-dock-flash { 0% { opacity: 0.9; } 100% { opacity: 0; } }
.dk-orch-slot[data-style="dock"]:has(+ .agy-effort) .dk-orch-btn[data-style="dock"] {
  border-radius: 8px 8px 0 0;
  box-shadow: inset 1px 0 0 rgba(var(--orch-core-rgb, 139, 92, 246), 0.42), inset -1px 0 0 rgba(var(--orch-core-rgb, 139, 92, 246), 0.42), inset 0 1px 0 rgba(var(--orch-core-rgb, 139, 92, 246), 0.42), inset 0 -1px 0 rgba(var(--orch-core-rgb, 139, 92, 246), 0.18), 0 -2px 12px -4px rgba(var(--orch-core-rgb, 139, 92, 246), 0.32);
}
.dk-orch-slot[data-style="dock"]:not([hidden]) + .agy-effort .ces-ag-effort-row {
  border-radius: 0 0 8px 8px;
  background-color: rgba(var(--orch-core-rgb, 139, 92, 246), 0.06);
  box-shadow: inset 1px 0 0 rgba(var(--orch-core-rgb, 139, 92, 246), 0.42), inset -1px 0 0 rgba(var(--orch-core-rgb, 139, 92, 246), 0.42), inset 0 -1px 0 rgba(var(--orch-core-rgb, 139, 92, 246), 0.42), 0 6px 14px -4px rgba(var(--orch-core-rgb, 139, 92, 246), 0.36) !important;
}
.dk-orch-btn[data-style="dock"] .dk-orch-wave {
  position: absolute; inset: 0;
  background: linear-gradient(90deg, var(--orch-c0, #4c1d95), var(--orch-c1, #7c3aed), var(--orch-c2, #a855f7));
  transform: translate3d(0, -104%, 0);
  transition: transform var(--orch-dur) cubic-bezier(0.16, 1, 0.3, 1);
  will-change: transform; pointer-events: none;
}
.dk-orch-btn[data-style="dock"][aria-checked="true"] .dk-orch-wave { transform: translate3d(0, 0, 0); }
.dk-orch-btn[data-style="dock"] .dk-orch-pulse {
  position: absolute; inset: 0; border-radius: inherit;
  box-shadow: inset 0 0 0 1.5px rgba(var(--orch-glow-rgb, 192, 132, 252), 0.92);
  opacity: 0; pointer-events: none; z-index: 4; will-change: opacity;
}
.dk-orch-btn[data-style="dock"][aria-checked="true"].is-burst .dk-orch-pulse {
  animation: dk-orch-dock-flash var(--orch-burst-dur) ease-out forwards;
}
.dk-orch-btn[data-style="dock"] .dk-orch-label {
  position: relative; z-index: 2;
  display: inline-flex; align-items: center; gap: 6px;
  font-size: 12px; font-weight: 500;
  color: var(--orch-off-text); transition: color 0.22s ease;
}
.dk-orch-btn[data-style="dock"][aria-checked="true"] .dk-orch-label { color: #ffffff; }
.dk-orch-btn[data-style="dock"] .dk-orch-badge {
  font-size: 10px; line-height: 1; padding: 2px 5px; border-radius: 99px;
  background: rgba(var(--orch-core-rgb, 139, 92, 246), 0.14); color: var(--orch-accent); font-weight: 600;
  transition: background-color 0.22s ease, color 0.22s ease;
}
.dk-orch-btn[data-style="dock"][aria-checked="true"] .dk-orch-badge {
  background: rgba(255, 255, 255, 0.22); color: #ffffff;
}
@media (prefers-reduced-motion: reduce) {
  .dk-orch-pulse { animation: none !important; }
  .dk-orch-btn, .dk-orch-btn * { transition-duration: 0.01s !important; }
}
`;

export const EFFORT_BAR_CSS = UPSTREAM_EFFORT_CSS +
' .ces-root:focus-visible { outline: 2px solid #a78bfa; outline-offset: 2px; }' +
' @media (prefers-reduced-motion: reduce) { .ces-star, .ces-energy__sweep { animation-play-state: paused !important; } }' +
ORCHESTRATOR_CSS;

export function effortEffects() {
  return effortEffects.instance ??= createUpstreamEffort();
}

export function mountEffortBar(choose, onVisualChange = null) {
  const effects = effortEffects();
  const element = document.createElement('div');
  element.className = 'agy-effort ces-ag-section';
  element.innerHTML = '<div class="ces-ag-effort-row"><div class="ces-ag-effort-head"><span class="ces-ag-effort-title"></span><span class="ces-ag-effort-value"></span></div><div class="ces-inline"></div></div>';
  const row = element.firstElementChild;
  const container = row.lastElementChild;
  const [caption, valueElement] = row.firstElementChild.children;

  let groupKey, mounted, open = false;
  const seat = {
    baseName: '',
    currentEffort: '',
    effortLevels: [],
    selectEffort(item) { choose(item.effort); },
  };

  function updateMount() {
    if (open && seat.effortLevels.length && !mounted) {
      mounted = effects.mountCodexEffortSlider({
        container,
        row,
        valueElement,
        seat,
        caption: caption.textContent,
        onVisualChange: info => onVisualChange?.(info),
      });
    }
  }

  return {
    element,
    setOpen(next) {
      open = next;
      if (open) updateMount();
      else {
        mounted?.unmount();
        mounted = null;
      }
    },
    refresh(group, selected, pending, label) {
      caption.textContent = label;
      const levels = group.items.map(item => ({ effort: item.label, label: item.tier ?? '' }));
      const nextKey = JSON.stringify([group.name, levels]);
      if (nextKey !== groupKey) {
        mounted?.unmount();
        mounted = null;
        groupKey = nextKey;
        seat.baseName = group.name;
        seat.effortLevels = levels;
      }
      seat.currentEffort = group.items.some(item => item.label === pending) ? pending : selected;
      updateMount();
      if (mounted) {
        container.firstElementChild.setAttribute('aria-label', label);
        const instance = mounted;
        queueMicrotask(() => { if (instance === mounted) instance.refresh(); });
      }
    },
  };
}

export function mountOrchestratorSwitch(onToggle) {
  const mt = motionThemes();
  const gravityIcon = '<svg class="dk-orch-svg ico-gravity" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true">' +
    '<circle cx="8" cy="8" r="2.05" fill="currentColor" stroke="none"/>' +
    '<g class="orbit-ring"><path d="M3.4 4.8A5.6 5.6 0 0 1 11.2 3.4"/><circle cx="11.6" cy="3.8" r="1.15" fill="currentColor" stroke="none"/>' +
    '<path d="M12.6 11.2A5.6 5.6 0 0 1 4.8 12.6"/><circle cx="4.4" cy="12.2" r="1.15" fill="currentColor" stroke="none"/></g></svg>';

  const slot = document.createElement('div');
  slot.className = 'dk-orch-slot';
  slot.hidden = true;
  slot.dataset.open = 'false';
  slot.dataset.style = 'dock';
  slot.dataset.engine = 'dock';
  slot.dataset.shape = 'pill';
  slot.dataset.icon = 'gravity';
  slot.dataset.motion = 'fast';

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'dk-orch-btn';
  button.dataset.style = 'dock';
  button.dataset.engine = 'dock';
  button.dataset.shape = 'pill';
  button.dataset.icon = 'gravity';
  button.setAttribute('role', 'switch');
  button.setAttribute('aria-checked', 'false');
  button.setAttribute('aria-label', 'Orchestrator');
  button.innerHTML =
    '<span class="dk-orch-pulse" aria-hidden="true"></span>' +
    '<span class="dk-orch-wave" aria-hidden="true"></span>' +
    `<span class="dk-orch-label">${gravityIcon}<span>Orchestrator</span><span class="dk-orch-badge" aria-hidden="true">OFF</span></span>`;
  slot.append(button);

  let modelName = '';
  let palette = mt.resolvePalette(modelName);
  let active = false, open = false, disposed = false;
  let burstRaf = 0;

  const sysReduced = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  const applyAdaptivePalette = () => {
    const coreRgb = palette.core.join(', ');
    const glowRgb = palette.glow.join(', ');
    palette.stops.forEach((stop, i) => slot.style.setProperty('--orch-c' + i, stop));
    slot.style.setProperty('--orch-core-rgb', coreRgb);
    slot.style.setProperty('--orch-glow-rgb', glowRgb);
    slot.style.setProperty('--orch-accent', palette.accent);
    if (slot.parentElement) slot.parentElement.style.setProperty('--orch-core-rgb', coreRgb);
  };

  const triggerBurst = () => {
    if (burstRaf) { cancelAnimationFrame(burstRaf); burstRaf = 0; }
    button.classList.remove('is-burst');
    if (!active || sysReduced() || !open || slot.hidden) return;
    burstRaf = requestAnimationFrame(() => {
      burstRaf = 0;
      if (!disposed && active) button.classList.add('is-burst');
    });
  };

  applyAdaptivePalette();

  button.addEventListener('click', () => {
    if (button.disabled || button.getAttribute('aria-disabled') === 'true') return;
    onToggle();
  });

  return {
    element: slot,
    button,
    setContext(nextModel) {
      if (typeof nextModel === 'string' && nextModel && nextModel !== modelName) {
        modelName = nextModel;
        palette = mt.resolvePalette(modelName);
        applyAdaptivePalette();
      }
    },
    setState({ visible, disabled, ariaDisabled, checked, modelName: nextModel }) {
      const wasHidden = slot.hidden;
      const prevActive = active;
      if (typeof nextModel === 'string' && nextModel && nextModel !== modelName) {
        modelName = nextModel;
        palette = mt.resolvePalette(modelName);
        applyAdaptivePalette();
      }
      slot.hidden = !visible;
      button.disabled = Boolean(disabled);
      button.setAttribute('aria-disabled', String(Boolean(ariaDisabled)));
      active = Boolean(checked);
      button.setAttribute('aria-checked', String(active));
      const badge = button.querySelector('.dk-orch-badge');
      if (badge) badge.textContent = active ? 'ON' : 'OFF';
      const animate = !wasHidden && open && prevActive !== active;
      if (animate) triggerBurst();
      else if (!active) button.classList.remove('is-burst');
    },
    setOpen(next) {
      open = Boolean(next);
      slot.dataset.open = String(open);
      if (!open) button.classList.remove('is-burst');
    },
    dispose() {
      disposed = true;
      if (burstRaf) { cancelAnimationFrame(burstRaf); burstRaf = 0; }
    },
  };
}
