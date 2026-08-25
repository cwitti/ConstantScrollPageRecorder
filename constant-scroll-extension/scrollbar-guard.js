(() => {
  const STYLE_ID = "constant-scroll-hidden-scrollbar";
  const STYLE_TEXT = `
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
  let originalRootStyles = null;
  let rootObserver = null;
  let scrollbarRequested = true;

  const hideScrollbar = () => {
    const root = document.documentElement;
    if (!scrollbarRequested) return;
    if (!root) {
      if (!rootObserver) {
        rootObserver = new MutationObserver(() => {
          if (document.documentElement) {
            rootObserver.disconnect();
            rootObserver = null;
            hideScrollbar();
          }
        });
        rootObserver.observe(document, { childList: true });
      }
      return;
    }

    if (!originalRootStyles && root) {
      originalRootStyles = {
        scrollbarWidth: root.style.getPropertyValue("scrollbar-width"),
        scrollbarWidthPriority: root.style.getPropertyPriority("scrollbar-width"),
        msOverflowStyle: root.style.getPropertyValue("-ms-overflow-style"),
        msOverflowStylePriority: root.style.getPropertyPriority("-ms-overflow-style"),
      };
      root.style.setProperty("scrollbar-width", "none", "important");
      root.style.setProperty("-ms-overflow-style", "none", "important");
    }

    if (document.getElementById(STYLE_ID)) return;

    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = STYLE_TEXT;
    (document.head || document.documentElement).appendChild(style);
  };

  const showScrollbar = () => {
    scrollbarRequested = false;
    rootObserver?.disconnect();
    rootObserver = null;
    document.getElementById(STYLE_ID)?.remove();
    const root = document.documentElement;
    if (!root || !originalRootStyles) return;

    if (originalRootStyles.scrollbarWidth) {
      root.style.setProperty(
        "scrollbar-width",
        originalRootStyles.scrollbarWidth,
        originalRootStyles.scrollbarWidthPriority,
      );
    } else {
      root.style.removeProperty("scrollbar-width");
    }

    if (originalRootStyles.msOverflowStyle) {
      root.style.setProperty(
        "-ms-overflow-style",
        originalRootStyles.msOverflowStyle,
        originalRootStyles.msOverflowStylePriority,
      );
    } else {
      root.style.removeProperty("-ms-overflow-style");
    }
    originalRootStyles = null;
  };

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === "show-constant-scroll-scrollbar") showScrollbar();
  });

  // Dynamic registration is active only during a recording. Hide immediately
  // at document_start so a queued page cannot paint one frame with a scrollbar.
  hideScrollbar();
  chrome.runtime.sendMessage({ type: "should-hide-scrollbar" })
    .then((response) => {
      if (!response?.hide) showScrollbar();
    })
    .catch(showScrollbar);
})();
