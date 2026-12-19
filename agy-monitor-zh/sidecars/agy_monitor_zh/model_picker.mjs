import { effortEffects, mountEffortBar, mountOrchestratorSwitch } from './effort_bar.mjs';
import { motionThemes } from './motion_themes.mjs';
import { readAgentState, renderAgentEntry } from './agent_entry.mjs';

// The desktop host owns the options and the selection. Re-read both from the
// current button before writing; a retained composer may belong to another chat.
export function resolveInheritedLabel(groupItems, selectedLabel) {
  if (!Array.isArray(groupItems) || !groupItems.length) return null;
  if (groupItems.some(item => item.label === selectedLabel)) return selectedLabel;
  const tierRe = /^(.*?)\s*\((off|low|medium|high|extra|xhigh|max|minimal)(?:\s+thinking)?\)$/i;
  const match = typeof selectedLabel === 'string' ? tierRe.exec(selectedLabel) : null;
  const cur = match ? match[2].toLowerCase() : null;
  const byTier = key => groupItems.find(item => item.tier && item.tier.toLowerCase() === key)?.label;
  if (cur) {
    const exact = byTier(cur);
    if (exact) return exact;
    if (cur === 'xhigh' || cur === 'extra' || cur === 'max') {
      const downgraded = byTier('high');
      if (downgraded) return downgraded;
    }
  }
  return byTier('high') || byTier('medium') || byTier('low') || groupItems[0]?.label || null;
}

export function readPickerState(trigger) {
  if (!trigger) return null;
  const key = Object.keys(trigger).find(key => key.startsWith('__reactFiber$'));
  let fiber = trigger[key];
  if (!fiber) return null;
  if (fiber.alternate) {
    let root = fiber;
    while (root.return) root = root.return;
    if (root.stateNode?.current && root !== root.stateNode.current) fiber = fiber.alternate;
  }

  let hasOwner = false, conversationId, selector, legacyProvider, options, plannerPreference;
  for (let node = fiber; node; node = node.return) {
    const props = node.memoizedProps;
    if (!props || typeof props !== 'object') continue;
    if (!hasOwner && 'placement' in props && 'conversationId' in props) {
      hasOwner = true;
      conversationId = props.conversationId;
    }
    const candidate = props.value && typeof props.value === 'object' ? props.value : props;
    if (!selector && typeof candidate.setSelectedModel === 'function' &&
        candidate.selectedModel && typeof candidate.selectedModel === 'object' &&
        Array.isArray(candidate.modelOptions)) {
      selector = candidate;
    }
    if (selector?.orchestratorPick && plannerPreference === undefined &&
        typeof props.value?.onDidChange === 'function' && typeof props.value?.getState === 'function') {
      plannerPreference = props.value.getState()?.getPrefValue?.('orchestratorModel');
    }
    if (!options) options = props.modelOptions ?? props.value?.modelOptions;
    if (!legacyProvider && typeof props.value?.getModelConfigForConversation === 'function' &&
        typeof props.value?.setModelConfigByLabelForConversation === 'function') {
      legacyProvider = props.value;
    }
  }

  const usable = list => {
    const map = new Map();
    for (const option of list) {
      if (!option || option.disabled || option.isDisabled || option.isAvailable === false || option.isHidden) continue;
      if (typeof option.label !== 'string' || !option.label.trim()) continue;
      if (!map.has(option.label)) map.set(option.label, option);
    }
    return map;
  };
  const tierRe = /^(.*?)\s*\((off|low|medium|high|extra|xhigh|max|minimal)(?:\s+thinking)?\)$/i;
  const summarize = (byLabel, extraDisabled = []) => {
    const labels = [...byLabel.keys()];
    const items = labels.map(label => {
      const opt = byLabel.get(label);
      return {
        label,
        disabled: false,
        tagTitle: typeof opt?.tagTitle === 'string' ? opt.tagTitle : '',
        tagDescription: typeof opt?.tagDescription === 'string' ? opt.tagDescription : '',
      };
    });
    const seenDisabled = new Set(labels);
    for (const opt of extraDisabled) {
      if (!opt || typeof opt.label !== 'string' || !opt.label.trim() || seenDisabled.has(opt.label)) continue;
      if (typeof opt.tagTitle !== 'string' || !opt.tagTitle.trim()) continue;
      seenDisabled.add(opt.label);
      items.push({
        label: opt.label,
        disabled: true,
        tagTitle: opt.tagTitle,
        tagDescription: typeof opt.tagDescription === 'string' ? opt.tagDescription : '',
      });
    }
    const groups = [];
    const byName = new Map();
    for (const entry of items) {
      const m = !entry.disabled ? tierRe.exec(entry.label) : null;
      const gk = m ? m[1].trim() : '\0' + entry.label;
      let g = byName.get(gk);
      if (!g) {
        g = { name: m ? m[1].trim() : entry.label, count: 0, matched: !!m, firstLabel: entry.label };
        byName.set(gk, g);
        groups.push(g);
      }
      g.count++;
    }
    const families = groups.map(g => (g.matched && g.count >= 2 ? g.name : g.firstLabel));
    return { labels, items, families };
  };

  if (selector) {
    if (!hasOwner) return null;
    const scopeId = typeof conversationId === 'string' && conversationId ? conversationId : '__new__';
    const byLabel = usable(selector.modelOptions);
    let selected = selector.selectedModel?.label;
    if (!byLabel.has(selected)) return null;
    const extraDisabled = [];
    const groupLists = Array.isArray(selector.groups)
      ? selector.groups
      : (Array.isArray(selector.modelSorts?.[0]?.groups) ? selector.modelSorts[0].groups : []);
    for (const grp of groupLists) {
      for (const opt of grp?.options || []) {
        if (opt && (opt.disabled || opt.isDisabled || opt.isAvailable === false)) extraDisabled.push(opt);
      }
    }
    const isOrchestrator = opt => /^(gemini-pro-coordinator|gemini-pro-orchestrator(?:-.+)?)$/.test(opt?.modelId || '');
    const selectedOption = byLabel.get(selected);
    const hostRoot = groupLists.flatMap(group => group?.options || [])
      .find(opt => isOrchestrator(opt) && byLabel.has(opt.label));
    const pick = selector.orchestratorPick;
    const plannerOptions = Array.isArray(selector.orchestratorPlanners) ? usable(selector.orchestratorPlanners) : new Map();
    if (hostRoot && typeof pick?.select === 'function' && plannerOptions.size && !selector.bestOfNConfig?.isBestOfNEnabled) {
      const rootOption = isOrchestrator(selectedOption) ? selectedOption : byLabel.get(hostRoot.label);
      const planners = new Map();
      const plannerChoices = new Map();
      const targets = Object.create(null);
      const defaultPlanner = [...plannerOptions.values()].find(opt => opt.value === plannerPreference)
        ?? plannerOptions.get(selector.orchestratorDefaultPlanner?.label);
      const currentPlanner = [...plannerOptions.values()].find(opt => opt.value === pick.model) ?? defaultPlanner;
      const plannerLabel = opt => 'Orchestrator → ' + opt.label;
      for (const opt of plannerOptions.values()) {
        const match = tierRe.exec(opt.label);
        const name = match?.[1].trim() ?? opt.label;
        const group = planners.get(name) ?? { name, items: [] };
        const label = plannerLabel(opt);
        group.items.push({ label, tier: match?.[2] ?? null });
        planners.set(name, group);
        plannerChoices.set(label, opt);
        const standalone = byLabel.get(opt.label);
        if (standalone && standalone.value === opt.value) targets[opt.label] = label;
      }
      const orchestrator = {
        planners: [...planners.values()],
        current: currentPlanner ? plannerLabel(currentPlanner) : null,
        active: isOrchestrator(selectedOption),
        standalone: targets[currentPlanner?.label] ? currentPlanner.label : null,
        targets,
      };
      // Keep the display row separate from the concrete host options and planner IDs.
      const displayOptions = new Map();
      for (const [label, opt] of byLabel) {
        if (!isOrchestrator(opt)) displayOptions.set(label, opt);
        else if (!displayOptions.has('Orchestrator')) displayOptions.set('Orchestrator', {
          tagTitle: hostRoot.tagTitle,
          tagDescription: 'Offloads routine steps to a faster executor.',
        });
      }
      const { labels, items, families } = summarize(displayOptions, extraDisabled.filter(opt => !isOrchestrator(opt)));
      if (orchestrator.active) selected = orchestrator.current ?? 'Orchestrator';
      return {
        conversationId: scopeId, labels: [...labels, ...plannerChoices.keys()], items, families, selected, orchestrator,
        choose(label) {
          const planner = plannerChoices.get(label);
          if (planner) {
            pick.select(planner.value === defaultPlanner?.value ? 0 : planner.value);
            return selector.setSelectedModel(rootOption);
          }
          const option = label === 'Orchestrator' ? rootOption : displayOptions.get(label);
          if (option) return selector.setSelectedModel(option);
        },
      };
    }
    const { labels, items, families } = summarize(byLabel, extraDisabled);
    return {
      conversationId: scopeId,
      labels,
      items,
      families,
      selected,
      choose(label) {
        const option = byLabel.get(label);
        if (!option) return;
        return selector.setSelectedModel(option);
      },
    };
  }

  if (!legacyProvider || typeof conversationId !== 'string' || !conversationId) return null;
  options ??= legacyProvider.visibleModelConfigs;
  if (!Array.isArray(options)) return null;
  const byLabel = usable(options);
  const selected = legacyProvider.getModelConfigForConversation(conversationId)?.label;
  if (!byLabel.has(selected)) return null;
  const { labels, items, families } = summarize(byLabel);
  return {
    conversationId,
    labels,
    items,
    families,
    selected,
    choose(label) {
      // Legacy 2.32.1 conversation-scoped path.
      return legacyProvider.setModelConfigByLabelForConversation(label, conversationId, false);
    },
  };
}

export function syncModelPicker(root, footer, prefsOrEnabled, labels, findFooterLeft) {
  const enabled = typeof prefsOrEnabled === 'boolean' ? prefsOrEnabled : prefsOrEnabled?.modelEffortPicker === true;
  const previous = root._modelPicker;
  if (!enabled && !previous) return;
  const trigger = enabled && footer.querySelector('button[data-testid="model-selector-trigger"]');
  const read = () => {
    let next;
    try { next = readPickerState(trigger); } catch { return null; }
    if (next) {
      try { next.agents = readAgentState(trigger); } catch { next.agents = null; }
    }
    return next;
  };
  const state = trigger && read();
  if (previous && (!state || previous.trigger !== trigger || previous.id !== state.conversationId)) {
    previous.dispose();
  }
  if (!state) return;

  const resolveCaption = src => (typeof src === 'string' ? src : src?.modelEffortPicker) || 'Enhanced model capsule';
  const resolveEffortCaption = src => (typeof src === 'object' && src?.effortLevel) || 'Effort level';
  const resolveUnconfirmed = src => (typeof src === 'object' && src?.modelPickerUnconfirmed) ||
    (document.documentElement.lang.startsWith('zh') ? '尚未确认切换，请查看原生菜单。' : 'Selection unconfirmed. Check the native menu.');

  if (root._modelPicker) {
    root._modelPicker.refresh(state, resolveCaption(labels), resolveUnconfirmed(labels), resolveEffortCaption(labels));
    return;
  }

  const SVG_INFO = '<svg class="dk-mp-info-svg" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true"><path d="M450-290h60V-520H450v230Zm30-298.46q13.73 0 23.02-9.29t9.29-23.02-9.29-23.02-23.02-9.29-23.02 9.29-9.29 23.02 9.29 23.02 23.02 9.29ZM480-100q-78.84 0-148.2-29.92t-120.69-81.21-81.21-120.69T100-480t29.92-148.2 81.21-120.69 120.69-81.21T480-860t148.2 29.92 120.69 81.21 81.21 120.69T860-480t-29.92 148.2-81.21 120.69-120.69 81.21T480-100Zm0-60q134 0 227-93t93-227-93-227-227-93-227 93-93 227 93 227 227 93Z"/></svg>';
  const SVG_CHECK = '<svg class="dk-mp-check" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true"><path d="M382-240 154-468l57-57 171 171 367-367 57 57-424 424Z"/></svg>';
  const SVG_CHEV = '<svg class="dk-mp-chev" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true"><path d="M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z"/></svg>';
  const SVG_DOWN = '<svg class="dk-mp-down" width="14" height="14" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true"><path d="M480-357.85L253.85-584L296-626.15l184,184l184-184L706.15-584L480-357.85Z"/></svg>';
  const SVG_GRAVITY = '<svg class="dk-mp-orch-ico" data-orch-icon="gravity" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="2.05" fill="currentColor" stroke="none"/><path d="M3.4 4.8A5.6 5.6 0 0 1 11.2 3.4"/><circle cx="11.6" cy="3.8" r="1.1" fill="currentColor" stroke="none"/><path d="M12.6 11.2A5.6 5.6 0 0 1 4.8 12.6"/><circle cx="4.4" cy="12.2" r="1.1" fill="currentColor" stroke="none"/></svg>';

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'dk-pill';
  button.dataset.el = 'modelPicker';
  const panel = document.createElement('div');
  panel.className = 'dk-model-options';
  panel.popover = 'auto';
  panel.dataset.effortMode = 'true';
  panel.setAttribute('role', 'dialog');
  const options = document.createElement('div');
  options.className = 'dk-model-list';
  options.setAttribute('role', 'menu');
  let effortBar = null;
  const orchestratorControl = mountOrchestratorSwitch(() => void commitSelection(null, 'switch'));
  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  const tip = document.createElement('div');
  tip.className = 'dk-model-tip';
  tip.popover = 'manual';
  tip.setAttribute('role', 'tooltip');
  const agentSlot = document.createElement('div');
  agentSlot.className = 'dk-agent-slot';
  agentSlot.hidden = true;
  panel.append(agentSlot, options, orchestratorControl.element, status, tip);
  root.prepend(button, panel);
  button.popoverTargetElement = panel;
  button.setAttribute('aria-haspopup', 'dialog');

  const tierOrder = { off: 0, minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, extra: 6, max: 7 };
  const tierRe = /^(.*?)\s*\((off|low|medium|high|extra|xhigh|max|minimal)(?:\s+thinking)?\)$/i;
  const displayTier = tier => tier?.toLowerCase() === 'xhigh' ? 'Extra High' : tier;
  const plannerText = label => {
    const name = label?.replace(/^Orchestrator → /, '') ?? '';
    const match = tierRe.exec(name);
    return match ? match[1].trim() + ' ' + displayTier(match[2]) : name;
  };
  const switchTarget = ({ orchestrator, selected }) => orchestrator?.active
    ? orchestrator.standalone : orchestrator?.targets[selected];
  const setFormattedLabel = (el, label, orchestrator) => {
    const match = tierRe.exec(label);
    const textWrap = document.createElement('span');
    textWrap.className = 'dk-mp-text';
    let leadingIcon = '';
    if (orchestrator?.active && orchestrator.current) {
      leadingIcon = SVG_GRAVITY;
      const rawPlanner = orchestrator.current.replace(/^Orchestrator → /, '');
      const plannerMatch = tierRe.exec(rawPlanner);
      if (!plannerMatch) {
        const nameEl = document.createElement('span');
        nameEl.className = 'dk-mp-name';
        nameEl.textContent = rawPlanner;
        textWrap.append(nameEl);
      } else {
        const nameEl = document.createElement('span');
        nameEl.className = 'dk-mp-name';
        nameEl.textContent = plannerMatch[1].trim();
        const effortEl = document.createElement('span');
        effortEl.className = 'dk-mp-effort';
        effortEl.textContent = ' ' + displayTier(plannerMatch[2]);
        textWrap.append(nameEl, effortEl);
      }
    } else if (!match) {
      textWrap.textContent = label;
    } else {
      const nameEl = document.createElement('span');
      nameEl.className = 'dk-mp-name';
      nameEl.textContent = match[1].trim();
      const effortEl = document.createElement('span');
      effortEl.className = 'dk-mp-effort';
      effortEl.textContent = ' ' + match[2];
      textWrap.append(nameEl, effortEl);
    }
    el.replaceChildren(textWrap);
    if (leadingIcon) el.insertAdjacentHTML('afterbegin', leadingIcon);
    el.insertAdjacentHTML('beforeend', SVG_DOWN);
  };

  let signature, pending = null, expiry;
  let queuedEffort = null;
  let currentCaption = resolveCaption(labels);
  let currentEffortCaption = resolveEffortCaption(labels);
  let currentUnconfirmed = resolveUnconfirmed(labels);
  let currentEffortLabels = [];
  const rememberedEffort = new Map();
  let lastEffortGroup = null;

  const hideTip = () => {
    if (tip.matches(':popover-open')) tip.hidePopover();
  };
  const showTipFor = infoEl => {
    const text = infoEl?.dataset?.tip;
    if (!text || !panel.matches(':popover-open')) { hideTip(); return; }
    tip.textContent = text;
    if (!tip.matches(':popover-open')) tip.showPopover();
    const ir = infoEl.getBoundingClientRect();
    const tr = tip.getBoundingClientRect();
    const left = Math.max(6, Math.min(ir.left + ir.width / 2 - tr.width / 2, innerWidth - tr.width - 6));
    let top = ir.top - tr.height - 6;
    if (top < 6) top = Math.min(innerHeight - tr.height - 6, ir.bottom + 6);
    tip.style.left = Math.round(left) + 'px';
    tip.style.top = Math.round(top) + 'px';
  };

  const applyNativeMode = active => {
    if (!active) {
      close();
      trigger.removeAttribute('data-deck-model-bubble');
      root.style.marginLeft = '6px';
      return;
    }
    if (trigger.getAttribute('data-deck-model-bubble') !== 'hidden') {
      trigger.setAttribute('data-deck-model-bubble', 'hidden');
    }
    // A replaced native button leaves its 0-width wrapper at the exact spot; drop the
    // strip's own left margin so the capsule starts where the native one did.
    root.style.marginLeft = '0px';
  };
  const close = () => {
    hideTip();
    if (panel.matches(':popover-open')) panel.hidePopover();
  };
  const isCurrent = () => findFooterLeft(footer) === footer && trigger.isConnected &&
    footer.querySelector('button[data-testid="model-selector-trigger"]') === trigger;

  const tintEffort = (node, group, label) => {
    if (!node) return;
    let color = '';
    if (group?.isMultiTier) {
      const idx = group.items.findIndex(item => item.label === label);
      if (idx >= 0) color = effortEffects().valueColorFor(group.items[idx].tier, idx, group.items.length,
        idx === group.items.length - 1, group.items[0].tier.toLowerCase() === 'off');
    }
    node.style.color = color;
    node.style.opacity = color ? '1' : '';
    node.style.fontWeight = color ? '600' : '';
  };

  applyNativeMode(true);

  const picker = {
    trigger, id: state.conversationId,
    setBubble(active) {
      applyNativeMode(active);
    },
    sync() {
      if (root._modelPicker !== picker) return;
      const next = isCurrent() ? read() : null;
      if (next && next.conversationId === picker.id) picker.refresh(next, currentCaption, currentUnconfirmed, currentEffortCaption);
      else picker.dispose();
    },
    dispose() {
      clearTimeout(expiry);
      close();
      orchestratorControl.dispose();
      effortBar?.setOpen(false);
      try { renderAgentEntry(agentSlot, null, { panel, button, footer, zh: false }); } catch {}
      button.remove();
      panel.remove();
      trigger.removeAttribute('data-deck-model-bubble');
      root.style.marginLeft = '6px';
      delete root._modelPicker;
    },
    refresh(next, caption, unconfirmed, effortLabel) {
      currentCaption = caption || currentCaption;
      currentUnconfirmed = unconfirmed || currentUnconfirmed;
      currentEffortCaption = effortLabel || currentEffortCaption;
      const expectedOrchIcon = next.orchestrator?.active && next.orchestrator.current ? 'gravity' : '';
      if (button.dataset.label !== next.selected || (button.dataset.orchIcon || '') !== expectedOrchIcon) {
        button.dataset.label = next.selected;
        button.dataset.orchIcon = expectedOrchIcon;
        setFormattedLabel(button, next.selected, next.orchestrator);
      }
      button.removeAttribute('title');
      button.setAttribute('aria-label', currentCaption + ': ' +
        (next.orchestrator?.active && next.orchestrator.current
          ? 'Orchestrator ' + plannerText(next.orchestrator.current)
          : next.selected));
      panel.setAttribute('aria-label', currentCaption);
      options.setAttribute('aria-label', currentCaption);
      if (pending && (next.selected === pending || (pending === 'Orchestrator' && next.orchestrator?.active))) {
        clearTimeout(expiry);
        pending = null;
        status.textContent = '';
        const queued = queuedEffort;
        queuedEffort = null;
        if (queued && queued !== next.selected) queueMicrotask(() => void commitSelection(queued, 'effort'));
      }
      const agentKey = next.agents ? [next.agents.items.map(item => [item.name, item.description]), next.agents.selected, currentCaption] : null;
      const key = JSON.stringify([next.items || next.labels, next.selected, next.orchestrator, pending, currentEffortCaption, agentKey]);
      if (key === signature) return;
      signature = key;

      // The custom-agent entry sits above the model list and only exists when the host offers custom agents.
      // Follow the plugin's own UI language (the caption is localized), not the host page's.
      const agentCtx = { panel, button, footer, zh: /[\u4e00-\u9fff]/.test(currentCaption) };
      const agents = next.agents && {
        ...next.agents,
        choose(name) {
          const result = next.agents.choose(name);
          setTimeout(() => picker.sync(), 30);
          return result;
        },
      };
      agentSlot.hidden = !agents;
      try {
        renderAgentEntry(agentSlot, agents, agentCtx);
      } catch {
        agentSlot.replaceChildren();
        agentSlot.hidden = true;
      }

      const rawItems = Array.isArray(next.items) && next.items.length
        ? next.items
        : next.labels.map(label => ({ label, disabled: false, tagTitle: '', tagDescription: '' }));

      const groups = [];
      const byName = new Map();
      for (const entry of rawItems) {
        const match = !entry.disabled ? tierRe.exec(entry.label) : null;
        const groupKey = match ? match[1].trim() : '\0' + entry.label;
        let group = byName.get(groupKey);
        if (!group) {
          group = { name: match ? match[1].trim() : entry.label, disabled: !!entry.disabled, items: [], tagTitle: '', tagDescription: '' };
          byName.set(groupKey, group);
          groups.push(group);
        }
        if (!group.tagTitle && entry.tagTitle) group.tagTitle = entry.tagTitle;
        if (!group.tagDescription && entry.tagDescription) group.tagDescription = entry.tagDescription;
        group.items.push({ label: entry.label, tier: match ? match[2] : null });
      }
      const sortTiers = (a, b) => (tierOrder[a.tier?.toLowerCase()] ?? 99) - (tierOrder[b.tier?.toLowerCase()] ?? 99);
      for (const group of groups) {
        group.isMultiTier = !group.disabled && group.items.length >= 2 && group.items.every(item => item.tier !== null);
        group.familyName = group.isMultiTier ? group.name : group.items[0].label;
        if (group.isMultiTier) group.items.sort(sortTiers);
        if (next.orchestrator && group.familyName === 'Orchestrator') {
          group.planner = next.orchestrator.current;
          group.planners = next.orchestrator.planners.map(planner => ({
            name: planner.name,
            items: [...planner.items].sort(sortTiers),
            isMultiTier: planner.items.length > 1 && planner.items.every(item => item.tier !== null),
          }));
        }
      }

      const activePlanner = next.orchestrator?.active && groups.find(group => group.planners)
        ?.planners.find(planner => planner.items.some(item => item.label === next.selected));
      const selectedInList = next.orchestrator?.active ? next.orchestrator.standalone : next.selected;
      const effortGroup = activePlanner || groups.find(group => group.items.some(item => item.label === next.selected));
      lastEffortGroup = effortGroup || null;
      if (selectedInList && effortGroup?.isMultiTier) rememberedEffort.set(effortGroup.name, selectedInList);
      tintEffort(button.querySelector('.dk-mp-effort'), effortGroup, next.selected);
      currentEffortLabels = effortGroup ? effortGroup.items.map(item => item.label) : [];

      const showOrchestrator = Boolean(next.orchestrator);
      const orchDisabled = !switchTarget(next);
      orchestratorControl.setState({
        visible: showOrchestrator,
        disabled: orchDisabled,
        ariaDisabled: orchDisabled || pending !== null,
        checked: next.orchestrator?.active === true,
        modelName: effortGroup?.name || next.selected,
      });
      if (effortGroup) {
        if (!effortBar) {
          effortBar = mountEffortBar(
            label => void commitSelection(label, 'effort'),
            info => orchestratorControl.setContext?.(info?.baseName, info?.energy),
          );
          orchestratorControl.element.after(effortBar.element);
        }
        effortBar.refresh(effortGroup, next.selected, pending, currentEffortCaption);
        effortBar.setOpen(panel.matches(':popover-open'));
      } else if (effortBar) {
        effortBar.setOpen(false);
        effortBar.element.remove();
        effortBar = null;
      }

      const visibleGroups = !showOrchestrator ? groups : groups.filter(group => !group.planners);

      const appendBadge = (container, group) => {
        if (!group.tagTitle) return;
        const badge = document.createElement('span');
        badge.className = 'dk-mp-badge';
        const badgeText = document.createElement('span');
        badgeText.textContent = group.tagTitle;
        badge.append(badgeText);
        if (group.tagDescription) {
          const info = document.createElement('span');
          info.className = 'dk-mp-info';
          info.innerHTML = SVG_INFO;
          info.dataset.tip = group.tagDescription;
          badge.append(info);
        }
        container.append(badge);
      };

      const appendModelDot = (container, name) => {
        const dot = document.createElement('span');
        dot.className = 'dk-mp-dot';
        dot.setAttribute('aria-hidden', 'true');
        dot.style.background = motionThemes().dotColorFor(name);
        container.append(dot);
      };

      const focusedFamily = options.getRootNode().activeElement?.closest('button.dk-model-row')?.dataset.family;
      options.replaceChildren();
      for (const group of visibleGroups) {
        if (group.disabled) {
          const row = document.createElement('div');
          row.className = 'dk-model-row dk-model-disabled';
          row.dataset.family = group.familyName;
          row.setAttribute('aria-disabled', 'true');
          const main = document.createElement('span');
          main.className = 'dk-model-main';
          appendModelDot(main, group.name);
          const nameEl = document.createElement('span');
          nameEl.className = 'dk-mp-name';
          nameEl.textContent = group.name;
          main.append(nameEl);
          appendBadge(main, group);
          row.append(main);
          options.append(row);
          continue;
        }
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'dk-model-row';
        row.setAttribute('role', 'menuitem');
        const isActiveGroup = group.planners ? next.orchestrator.active : group.items.some(item => item.label === selectedInList);
        const targetLabel = !group.isMultiTier ? group.items[0].label
          : (group.items.find(item => item.label === selectedInList)
            || group.items.find(item => item.label === rememberedEffort.get(group.name))
            || group.items.find(item => item.tier.toLowerCase() === 'medium') || group.items[0]).label;
        row.dataset.label = targetLabel;
        row.dataset.family = group.familyName;
        row.setAttribute('aria-label', group.planner ? group.name + ' ' + plannerText(group.planner) : targetLabel);
        row.setAttribute('aria-pressed', String(isActiveGroup));
        row.setAttribute('aria-disabled', String(pending !== null));

        const main = document.createElement('span');
        main.className = 'dk-model-main';
        if (!group.planners) appendModelDot(main, group.name);
        const nameEl = document.createElement('span');
        nameEl.className = 'dk-mp-name';
        main.append(nameEl);
        if (group.planner) {
          nameEl.textContent = group.name;
          nameEl.classList.add('dk-mp-orchestrator');
          const planner = document.createElement('span');
          planner.className = 'dk-mp-name dk-mp-effort dk-mp-planner';
          planner.textContent = plannerText(group.planner);
          main.append(planner);
        } else if (group.isMultiTier) {
          nameEl.textContent = group.name;
        } else {
          nameEl.textContent = group.items[0].label;
        }
        if (group.isMultiTier) {
          const displayTierName = group.items.find(item => item.label === targetLabel)?.tier || '';
          if (displayTierName) {
            const eff = document.createElement('span');
            eff.className = 'dk-mp-effort dk-mp-tier';
            const value = document.createElement('span');
            value.textContent = displayTierName;
            eff.append(value);
            // Reserve the widest tier even when a different tier is selected.
            for (const { tier } of group.items) {
              const size = document.createElement('span');
              size.dataset.sizeTier = tier;
              size.setAttribute('aria-hidden', 'true');
              eff.append(size);
            }
            tintEffort(eff, group, targetLabel);
            main.append(eff);
          }
        }

        appendBadge(main, group);

        const end = document.createElement('span');
        end.className = 'dk-mp-end';
        if (isActiveGroup) end.innerHTML = SVG_CHECK;
        else if (group.planners) end.innerHTML = SVG_CHEV;
        row.append(main, end);
        options.append(row);
        if (group.familyName === focusedFamily) row.focus({ preventScroll: true });
      }
      if (panel.matches(':popover-open')) positionPanel();
    },
  };
  root._modelPicker = picker;

  const commitSelection = async (label, source = 'model') => {
    if (!isCurrent()) return;
    const fromEffort = source === 'effort';
    if (fromEffort && !currentEffortLabels.includes(label)) return;
    if (pending) {
      // Keep only the newest effort choice while the host confirms the previous one.
      if (fromEffort && currentEffortLabels.includes(pending)) queuedEffort = label === pending ? null : label;
      return;
    }
    const current = read();
    if (!current || current.conversationId !== picker.id) {
      picker.dispose();
      return;
    }
    if (source === 'switch') {
      label = switchTarget(current);
      if (!label) return;
    } else if (source === 'model' && current.orchestrator?.active) {
      // Keep routing through Orchestrator only when the chosen model and tier are supported.
      label = current.orchestrator.targets[label] ?? label;
    }
    if (!current.labels.includes(label)) {
      picker.dispose();
      return;
    }
    if (label === current.selected || (label === 'Orchestrator' && current.orchestrator?.active)) {
      return;
    }
    pending = label;
    status.textContent = '';
    picker.refresh(current, currentCaption, currentUnconfirmed, currentEffortCaption);
    const fail = () => {
      if (root._modelPicker !== picker || pending !== label) return;
      pending = null;
      queuedEffort = null;
      status.textContent = currentUnconfirmed;
      const next = read();
      if (next && next.conversationId === picker.id) picker.refresh(next, currentCaption, currentUnconfirmed, currentEffortCaption);
      else picker.dispose();
    };
    expiry = setTimeout(fail, 3000);
    const check = () => {
      if (root._modelPicker !== picker) return;
      const next = read();
      if (isCurrent() && next?.conversationId === picker.id) picker.refresh(next, currentCaption, currentUnconfirmed, currentEffortCaption);
      else picker.dispose();
    };
    try {
      await current.choose(label);
      check();
      if (pending === label) requestAnimationFrame(check);
    } catch { fail(); }
  };

  let lastPanelWidth = 0;
  function positionPanel() {
    const rect = button.getBoundingClientRect();
    const measured = panel.matches(':popover-open') ? panel.getBoundingClientRect().width : 0;
    if (measured > 0) lastPanelWidth = measured;
    const maxWidth = Math.max(0, innerWidth - 12);
    const panelWidth = Math.min(measured || lastPanelWidth || 228, maxWidth);
    const centeredLeft = rect.left + (rect.width - panelWidth) / 2;
    panel.style.left = Math.round(Math.max(6, Math.min(centeredLeft, innerWidth - panelWidth - 6))) + 'px';
    panel.style.bottom = Math.round(Math.max(6, innerHeight - rect.top + 6)) + 'px';
    panel.style.maxHeight = Math.round(Math.max(48, rect.top - 12)) + 'px';
  }

  panel.addEventListener('beforetoggle', event => {
    if (event.newState !== 'open') { hideTip(); orchestratorControl.setOpen(false); effortBar?.setOpen(false); return; }
    picker.sync();
    if (root._modelPicker !== picker) return;
    positionPanel();
    orchestratorControl.setOpen(true);
    effortBar?.setOpen(true);
  });
  panel.addEventListener('toggle', event => {
    if (event.newState !== 'open') { hideTip(); orchestratorControl.setOpen(false); }
    else {
      positionPanel();
      orchestratorControl.setOpen(true);
    }
  });
  options.addEventListener('pointerover', event => {
    const info = event.target.closest('.dk-mp-info[data-tip]');
    if (info) showTipFor(info);
    else hideTip();
  });
  options.addEventListener('pointerout', event => {
    const info = event.target.closest('.dk-mp-info[data-tip]');
    if (info && !info.contains(event.relatedTarget)) hideTip();
  });
  options.addEventListener('pointerleave', hideTip);
  options.addEventListener('keydown', event => {
    const row = event.target.closest('button');
    if (!row) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const rows = [...options.querySelectorAll('button:not(:disabled)')];
      const step = event.key === 'ArrowDown' ? 1 : -1;
      rows[(rows.indexOf(row) + step + rows.length) % rows.length]?.focus();
      event.preventDefault();
      event.stopPropagation();
    }
  });
  options.addEventListener('click', event => {
    const choice = event.target.closest('button[data-label]');
    if (choice) void commitSelection(choice.dataset.label);
  });

  picker.refresh(state, currentCaption, currentUnconfirmed, currentEffortCaption);
}
