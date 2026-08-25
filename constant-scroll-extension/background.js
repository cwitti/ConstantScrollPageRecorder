const CONTROL_WINDOW = {
  width: 480,
  height: 800,
};
const HIDDEN_SCROLLBAR_TABS_KEY = "hiddenScrollbarTabIds";
const SCROLLBAR_GUARD_SCRIPT_ID = "constant-scroll-scrollbar-guard";

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;

  await chrome.storage.local.set({ targetTabId: tab.id });
  await chrome.runtime.sendMessage({
    type: "target-invoked",
    tabId: tab.id,
    url: tab.url || null,
    title: tab.title || null,
    windowId: tab.windowId,
  }).catch(() => {});
  const { controlWindowId } = await chrome.storage.session.get("controlWindowId");

  if (typeof controlWindowId === "number") {
    try {
      await chrome.windows.update(controlWindowId, { focused: true });
      return;
    } catch {
      await chrome.storage.session.remove("controlWindowId");
    }
  }

  const created = await chrome.windows.create({
    url: chrome.runtime.getURL("setup.html"),
    type: "popup",
    focused: true,
    width: CONTROL_WINDOW.width,
    height: CONTROL_WINDOW.height,
  });

  if (typeof created.id === "number") {
    await chrome.storage.session.set({ controlWindowId: created.id });
  }
});

chrome.windows.onRemoved.addListener(async (windowId) => {
  const { controlWindowId } = await chrome.storage.session.get("controlWindowId");
  if (windowId === controlWindowId) {
    await chrome.storage.session.remove("controlWindowId");
    await restoreAllHiddenScrollbars();
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  setScrollbarGuard(tabId, false).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "get-target") {
    chrome.storage.local.get("targetTabId").then(({ targetTabId }) => {
      sendResponse({ tabId: targetTabId });
    });
    return true;
  }

  if (message.type === "scroll-command") {
    sendScrollCommand(message.command, message.targetTabId, sendResponse);
    return true;
  }

  if (message.type === "should-hide-scrollbar") {
    const senderTabId = _sender.tab?.id;
    getHiddenScrollbarTabIds().then((tabIds) => {
      sendResponse({ hide: typeof senderTabId === "number" && tabIds.includes(senderTabId) });
    });
    return true;
  }
});

async function getHiddenScrollbarTabIds() {
  const stored = await chrome.storage.session.get(HIDDEN_SCROLLBAR_TABS_KEY);
  return Array.isArray(stored[HIDDEN_SCROLLBAR_TABS_KEY])
    ? stored[HIDDEN_SCROLLBAR_TABS_KEY].filter(Number.isInteger)
    : [];
}

async function setScrollbarGuard(tabId, hidden) {
  if (!Number.isInteger(tabId)) return;

  const tabIds = await getHiddenScrollbarTabIds();
  const nextTabIds = hidden
    ? [...new Set([...tabIds, tabId])]
    : tabIds.filter((storedTabId) => storedTabId !== tabId);
  await chrome.storage.session.set({ [HIDDEN_SCROLLBAR_TABS_KEY]: nextTabIds });

  if (hidden) {
    await ensureScrollbarGuardRegistered();
  } else if (nextTabIds.length === 0) {
    await unregisterScrollbarGuard();
  }
}

async function ensureScrollbarGuardRegistered() {
  const registered = await chrome.scripting.getRegisteredContentScripts({
    ids: [SCROLLBAR_GUARD_SCRIPT_ID],
  });
  if (registered.length > 0) return;

  await chrome.scripting.registerContentScripts([{
    id: SCROLLBAR_GUARD_SCRIPT_ID,
    matches: ["http://*/*", "https://*/*"],
    js: ["scrollbar-guard.js"],
    runAt: "document_start",
    persistAcrossSessions: false,
  }]);
}

async function unregisterScrollbarGuard() {
  await chrome.scripting.unregisterContentScripts({
    ids: [SCROLLBAR_GUARD_SCRIPT_ID],
  }).catch(() => {});
}

async function restoreAllHiddenScrollbars() {
  const tabIds = await getHiddenScrollbarTabIds();
  await chrome.storage.session.set({ [HIDDEN_SCROLLBAR_TABS_KEY]: [] });
  await unregisterScrollbarGuard();

  await Promise.allSettled(tabIds.map(async (tabId) => {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: applyScrollCommand,
      args: [{ type: "show-scrollbar" }],
    }).catch(() => {});
    await chrome.tabs.sendMessage(tabId, { type: "show-constant-scroll-scrollbar" }).catch(() => {});
  }));
}

async function sendScrollCommand(command, requestedTabId, sendResponse) {
  const stored = await chrome.storage.local.get("targetTabId");
  const tabId = requestedTabId ?? stored.targetTabId;

  if (!tabId) {
    sendResponse({ ok: false, error: "No target tab is selected." });
    return;
  }

  const isHideScrollbarCommand = command.type === "hide-scrollbar";
  const isShowScrollbarCommand = command.type === "show-scrollbar";

  if (isHideScrollbarCommand) {
    await setScrollbarGuard(tabId, true);
  } else if (isShowScrollbarCommand) {
    await setScrollbarGuard(tabId, false);
  }

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: applyScrollCommand,
      args: [command],
    });
    if (isShowScrollbarCommand) {
      await chrome.tabs.sendMessage(tabId, { type: "show-constant-scroll-scrollbar" }).catch(() => {});
    }
    sendResponse({ ok: true, ...(results[0]?.result ?? {}) });
  } catch {
    if (isHideScrollbarCommand) await setScrollbarGuard(tabId, false);
    if (isShowScrollbarCommand) {
      await chrome.tabs.sendMessage(tabId, { type: "show-constant-scroll-scrollbar" }).catch(() => {});
    }
    sendResponse({
      ok: false,
      error: "Chrome does not allow scrolling this page. Try a normal website tab.",
    });
  }
}

// This function is serialized and executed inside the target page. Keeping the
// animation loop in the page makes scrolling independent of the control window.
function applyScrollCommand(command) {
  const SCROLLBAR_STYLE_ID = "constant-scroll-hidden-scrollbar";
  const SCROLLBAR_CSS = `
    html, body {
      scrollbar-width: none !important;
      -ms-overflow-style: none !important;
    }
    html::-webkit-scrollbar,
    body::-webkit-scrollbar {
      display: none !important;
      width: 0 !important;
      height: 0 !important;
    }
  `;
  const state = window.__constantScrollState ?? {
    running: false,
    speed: 80,
    frame: null,
    lastTime: 0,
    fractionalDistance: 0,
  };
  window.__constantScrollState = state;

  const hideScrollbar = () => {
    if (!state.scrollbarOverrides) {
      state.scrollbarOverrides = [document.documentElement, document.body]
        .filter(Boolean)
        .map((element) => ({
          element,
          scrollbarWidth: element.style.getPropertyValue("scrollbar-width"),
          scrollbarWidthPriority: element.style.getPropertyPriority("scrollbar-width"),
          msOverflowStyle: element.style.getPropertyValue("-ms-overflow-style"),
          msOverflowStylePriority: element.style.getPropertyPriority("-ms-overflow-style"),
        }));
    }

    state.scrollbarOverrides.forEach(({ element }) => {
      if (!element?.isConnected) return;
      element.style.setProperty("scrollbar-width", "none", "important");
      element.style.setProperty("-ms-overflow-style", "none", "important");
    });

    let style = document.getElementById(SCROLLBAR_STYLE_ID);
    if (!style) {
      style = document.createElement("style");
      style.id = SCROLLBAR_STYLE_ID;
      style.textContent = SCROLLBAR_CSS;
      (document.head || document.documentElement).appendChild(style);
    }
  };

  const showScrollbar = () => {
    document.getElementById(SCROLLBAR_STYLE_ID)?.remove();
    state.scrollbarOverrides?.forEach((overrides) => {
      const { element } = overrides;
      if (!element?.isConnected) return;

      if (overrides.scrollbarWidth) {
        element.style.setProperty(
          "scrollbar-width",
          overrides.scrollbarWidth,
          overrides.scrollbarWidthPriority,
        );
      } else {
        element.style.removeProperty("scrollbar-width");
      }

      if (overrides.msOverflowStyle) {
        element.style.setProperty(
          "-ms-overflow-style",
          overrides.msOverflowStyle,
          overrides.msOverflowStylePriority,
        );
      } else {
        element.style.removeProperty("-ms-overflow-style");
      }
    });
    state.scrollbarOverrides = null;
  };

  const extractNavigationLinks = () => {
    const primarySelectors = [
      "header nav",
      "header [role='navigation']",
      "nav[aria-label*='primary' i]",
      "nav[aria-label*='main' i]",
      "[role='navigation'][aria-label*='primary' i]",
      "[role='navigation'][aria-label*='main' i]",
      "[id*='navbar' i]",
      "[class~='navbar']",
      "[class*='navbar' i]",
      "[class*='main-nav' i]",
      "[class*='primary-nav' i]",
      "[class*='nav-menu' i]",
      "[data-testid*='nav' i]",
    ];
    const fallbackSelectors = [
      "nav",
      "[role='navigation']",
      "[id*='nav' i]",
      "[class~='navigation']",
      "header",
    ];

    const findContainers = (selectors) => {
      const containers = [];
      const seen = new Set();
      selectors.forEach((selector) => {
        document.querySelectorAll(selector).forEach((element) => {
          if (
            seen.has(element)
            || element.closest("footer, [role='contentinfo']")
            || !element.querySelector("a[href]")
          ) return;
          seen.add(element);
          containers.push(element);
        });
      });
      return containers;
    };

    const primaryContainers = findContainers(primarySelectors);
    const navigationContainers = primaryContainers.length > 0
      ? primaryContainers
      : findContainers(fallbackSelectors);
    const currentUrl = new URL(location.href);
    currentUrl.hash = "";
    const currentSite = currentUrl.hostname.replace(/^www\./i, "").toLowerCase();
    const seenUrls = new Set([currentUrl.href]);
    const links = [];

    navigationContainers.forEach((container) => {
      container.querySelectorAll("a[href]").forEach((anchor) => {
        if (links.length >= 50 || anchor.hasAttribute("download")) return;

        const rawHref = anchor.getAttribute("href")?.trim() || "";
        if (!rawHref || rawHref.startsWith("#")) return;

        let url;
        try {
          url = new URL(rawHref, location.href);
        } catch {
          return;
        }

        if (!["http:", "https:"].includes(url.protocol)) return;
        const linkSite = url.hostname.replace(/^www\./i, "").toLowerCase();
        if (linkSite !== currentSite) return;

        url.hash = "";
        if (seenUrls.has(url.href)) return;
        seenUrls.add(url.href);

        const title = [
          anchor.textContent,
          anchor.getAttribute("aria-label"),
          url.pathname,
          url.hostname,
        ].map((value) => value?.replace(/\s+/g, " ").trim())
          .find(Boolean) || url.href;
        links.push({ url: url.href, title });
      });
    });

    return {
      links,
      navigationCount: navigationContainers.length,
      sourceUrl: currentUrl.href,
      sourceTitle: document.title,
    };
  };

  const getScrollRoot = () => (
    state.scrollOverrides?.element?.isConnected
      ? state.scrollOverrides.element
      : document.scrollingElement || document.documentElement
  );

  const restoreScrollStyles = () => {
    const overrides = state.scrollOverrides;
    if (!overrides) return;

    const { element } = overrides;
    if (element?.isConnected) {
      if (overrides.scrollBehavior) {
        element.style.setProperty(
          "scroll-behavior",
          overrides.scrollBehavior,
          overrides.scrollBehaviorPriority,
        );
      } else {
        element.style.removeProperty("scroll-behavior");
      }

      if (overrides.scrollSnapType) {
        element.style.setProperty(
          "scroll-snap-type",
          overrides.scrollSnapType,
          overrides.scrollSnapTypePriority,
        );
      } else {
        element.style.removeProperty("scroll-snap-type");
      }
    }

    state.scrollOverrides = null;
  };

  const forceInstantScrolling = () => {
    const root = document.scrollingElement || document.documentElement;
    if (state.scrollOverrides?.element !== root) {
      restoreScrollStyles();
      state.scrollOverrides = {
        element: root,
        scrollBehavior: root.style.getPropertyValue("scroll-behavior"),
        scrollBehaviorPriority: root.style.getPropertyPriority("scroll-behavior"),
        scrollSnapType: root.style.getPropertyValue("scroll-snap-type"),
        scrollSnapTypePriority: root.style.getPropertyPriority("scroll-snap-type"),
      };
    }

    root.style.setProperty("scroll-behavior", "auto", "important");
    root.style.setProperty("scroll-snap-type", "none", "important");
    return root;
  };

  const getStatus = () => {
    const root = getScrollRoot();
    const viewportHeight = root.clientHeight || window.innerHeight;
    const scrollHeight = Math.max(
      root.scrollHeight,
      document.documentElement.scrollHeight,
      document.body?.scrollHeight || 0,
    );
    const scrollTop = root.scrollTop;

    return {
      running: state.running,
      speed: state.speed,
      scrollTop,
      viewportHeight,
      scrollHeight,
      atBottom: scrollTop + viewportHeight >= scrollHeight - 2,
    };
  };

  if (command.type === "status") return getStatus();
  if (command.type === "hide-scrollbar") {
    hideScrollbar();
    return { scrollbarHidden: true };
  }
  if (command.type === "show-scrollbar") {
    showScrollbar();
    return { scrollbarHidden: false };
  }
  if (command.type === "extract-nav-links") return extractNavigationLinks();

  if (command.type === "top") {
    state.running = false;
    if (state.frame) cancelAnimationFrame(state.frame);
    state.frame = null;
    state.fractionalDistance = 0;
    const root = forceInstantScrolling();
    root.scrollTop = 0;
    return getStatus();
  }

  if (command.type === "start") {
    state.speed = Math.max(1, Number(command.speed) || 80);
    state.running = true;
    state.lastTime = performance.now();
    state.fractionalDistance = 0;
    forceInstantScrolling();

    if (!state.frame) {
      const tick = (now) => {
        const elapsed = Math.max(0, now - state.lastTime);
        state.lastTime = now;

        if (state.running) {
          const root = getScrollRoot();
          state.fractionalDistance += (state.speed * elapsed) / 1000;
          const wholePixels = Math.floor(state.fractionalDistance);

          if (wholePixels > 0) {
            root.scrollTop += wholePixels;
            state.fractionalDistance -= wholePixels;
          }

          const viewportHeight = root.clientHeight || window.innerHeight;
          if (root.scrollTop + viewportHeight >= root.scrollHeight - 2) {
            state.running = false;
            restoreScrollStyles();
          }
        }

        state.frame = state.running ? requestAnimationFrame(tick) : null;
      };
      state.frame = requestAnimationFrame(tick);
    }
  } else if (command.type === "pause") {
    state.running = false;
  } else if (command.type === "set-speed") {
    state.speed = Math.max(1, Number(command.speed) || 80);
  } else if (command.type === "stop") {
    state.running = false;
    if (state.frame) cancelAnimationFrame(state.frame);
    state.frame = null;
    state.fractionalDistance = 0;
    restoreScrollStyles();
  }

  return getStatus();
}
