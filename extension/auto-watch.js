(() => {
  if (globalThis.shopitAutoWatchLoaded) return;
  globalThis.shopitAutoWatchLoaded = true;

  let completionPaths = [];
  const currentRule = () => completionPaths.find(({ pathname, pathPrefix }) => pathPrefix
    ? location.pathname.startsWith(pathname) && location.pathname.length > pathname.length : location.pathname === pathname);
  const completionUrl = () => currentRule() ? location.href : undefined;

  let currentUrl;
  let observer;
  let scanTimer;
  let firstRetry;
  let scanning = false;
  let changedDuringScan = false;
  let pendingBaseline = false;
  let policyVersion = 0;

  function stop() {
    observer?.disconnect();
    observer = undefined;
    clearTimeout(scanTimer);
    clearTimeout(firstRetry);
    scanTimer = undefined;
    changedDuringScan = false;
    pendingBaseline = false;
  }

  function schedule(baseline = false) {
    if (!currentUrl) return;
    pendingBaseline ||= baseline === true;
    if (scanning) {
      changedDuringScan = true;
      return;
    }
    if (scanTimer !== undefined) return;
    scanTimer = setTimeout(() => {
      scanTimer = undefined;
      const initial = pendingBaseline;
      pendingBaseline = false;
      void scan(currentUrl, initial);
    }, pendingBaseline ? 0 : currentRule()?.custom ? 1200 : 320);
  }

  async function scan(url, baseline) {
    scanning = true;
    try {
      const response = await chrome.runtime.sendMessage({ type: "shopit:auto-detect", ...(baseline && { baseline: true }) });
      if (currentUrl !== url) return;
      if (!response?.watch || response.done && !currentRule()?.custom) return stop();
      if (!observer && document.documentElement) {
        observer = new MutationObserver(schedule);
        observer.observe(document.documentElement, {
          subtree: true, childList: true, characterData: true, attributes: true,
          attributeFilter: ["class", "hidden", "style", "aria-hidden"],
        });
        firstRetry = setTimeout(schedule, 800);
      }
    } catch {
      stop();
    } finally {
      scanning = false;
      if (changedDuringScan || currentUrl !== url) {
        changedDuringScan = false;
        schedule();
      }
    }
  }

  function pathChanged(baseline = false) {
    const url = completionUrl();
    if (currentUrl === url) return;
    stop();
    currentUrl = url;
    schedule(baseline);
  }

  async function refreshPolicy(ignoreCurrentPage) {
    const version = ++policyVersion;
    completionPaths = [];
    pathChanged();
    try {
      const reply = await chrome.runtime.sendMessage({ type: "shopit:watch-policy" });
      if (version !== policyVersion || !Array.isArray(reply?.paths)) return;
      completionPaths = reply.paths;
      pathChanged(ignoreCurrentPage);
    } catch {
      // The capability may have been removed while this page was open.
    }
  }

  // Existing tabs begin watching future navigation. Loading a new completion page starts immediately.
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== "shopit:refresh-watch-policy" || sender.id !== chrome.runtime.id) return;
    void refreshPolicy(true);
    respond({ ok: true });
  });
  window.navigation?.addEventListener("currententrychange", pathChanged);
  window.addEventListener("popstate", pathChanged);
  void refreshPolicy(Boolean(globalThis.shopitAutoIgnoreInitialPage));
})();
