// All three history consumers share one cache. The per-conversation usage counter
// is independent and does not require historical data.
export function hasUsageConsumers(prefs) {
  return prefs.showUsageActivity === true || prefs.showModelUsage === true ||
    prefs.showUsageCapsule === true || (prefs.launchPanel === true &&
      (prefs.launchShowUsage !== false || prefs.launchShowHeatmap !== false || prefs.launchShowModels !== false));
}

export function createUsageLifecycle({ history, now = Date.now, onFirstScan = () => {} }) {
  const launch = { at: 0, data: null, sig: '', scanning: false };
  let enabled = false, generation = 0;
  function sync(prefs) {
    const next = hasUsageConsumers(prefs);
    if (enabled && !next) {
      generation++;
      history.clear();
      Object.assign(launch, { at: 0, data: null, sig: '', scanning: false });
    }
    enabled = next;
  }
  function refresh() {
    if (!enabled || launch.scanning || (launch.at && now() - launch.at < 30_000)) return;
    const revision = generation, firstScan = launch.data === null;
    launch.scanning = true;
    history.read().then(data => {
      if (revision !== generation) return;
      launch.data = data;
      launch.sig = JSON.stringify(data);
    }, () => {}).finally(() => {
      // A scan interrupted by disabling usage cannot repopulate a cleared cache or
      // reset the TTL / scanning flag of a later re-enabled consumer.
      if (revision !== generation) return;
      launch.at = now();
      launch.scanning = false;
      if (firstScan) onFirstScan();
    });
  }
  return { sync, refresh, launch };
}
