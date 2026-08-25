const speedInput = document.querySelector("#speed");
const speedValue = document.querySelector("#speedValue");
const targetUrlInput = document.querySelector("#targetUrl");
const targetMode = document.querySelector("#targetMode");
const targetUrlError = document.querySelector("#targetUrlError");
const message = document.querySelector("#message");
const startButton = document.querySelector("#start");
const pauseButton = document.querySelector("#pause");
const stopButton = document.querySelector("#stop");
const recordButton = document.querySelector("#record");
const recordLabel = document.querySelector("#recordLabel");
const pageForm = document.querySelector("#pageForm");
const pageUrlInput = document.querySelector("#pageUrl");
const addPageButton = document.querySelector("#addPage");
const clearPagesButton = document.querySelector("#clearPages");
const pageList = document.querySelector("#pageList");
const pageCount = document.querySelector("#pageCount");
const pageUrlError = document.querySelector("#pageUrlError");
const extractPagesButton = document.querySelector("#extractPages");

const LEAD_IN_MS = 1500;
const BETWEEN_PAGES_MS = 1500;
const TAIL_OUT_MS = 1500;
const PAGE_READY_MS = 500;
const BOTTOM_POLL_MS = 250;
const BOTTOM_STABLE_CHECKS = 3;

let isRunning = false;
let isPaused = false;
let isExtractingPages = false;
let isResolvingTarget = false;
let currentTargetTabId = null;
let currentTargetTabUrl = null;
let currentTargetWindowId = null;
let detectedTargetUrl = null;
let captureAuthorizedTabId = null;
let captureAuthorizedUrl = null;
let pendingCaptureTabId = null;
let pendingRecordAfterAuthorization = false;
let addedPages = [];
let activeRecordingJob = null;

initialize();

async function initialize() {
  const saved = await chrome.storage.local.get(["speed", "targetTabId"]);
  if (saved.speed) speedInput.value = saved.speed;

  // Queued pages are intentionally session-only. Remove data left by older
  // versions so reopening the control window always starts with a clean list.
  await chrome.storage.local.remove("pageQueue").catch(() => {});
  addedPages = [];
  updateSpeedLabel();
  await loadTarget(saved.targetTabId);
}

async function loadTarget(tabId, { clearQueue = false, authorized = true } = {}) {
  if (clearQueue) addedPages = [];

  currentTargetTabId = tabId ?? null;
  currentTargetTabUrl = null;
  currentTargetWindowId = null;
  detectedTargetUrl = null;
  if (authorized) {
    captureAuthorizedTabId = currentTargetTabId;
    captureAuthorizedUrl = null;
  }
  targetUrlInput.value = "";
  targetUrlInput.title = "";
  setTargetUrlError("");

  if (!currentTargetTabId) {
    setMessage("Select a website tab", "error");
    refreshUi();
    return;
  }

  try {
    const tab = await chrome.tabs.get(currentTargetTabId);
    currentTargetTabUrl = tab.url || null;
    currentTargetWindowId = tab.windowId ?? null;
    detectedTargetUrl = tab.url || null;
    targetUrlInput.value = tab.url || "";
    targetUrlInput.title = tab.title || tab.url || "";
    if (authorized) {
      captureAuthorizedTabId = tab.id;
      captureAuthorizedUrl = tab.url || null;
    }
    setMessage("Ready");
  } catch {
    setMessage("Target tab unavailable", "error");
  }

  refreshUi();
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.targetTabId) {
    handleTargetInvocation({ tabId: changes.targetTabId.newValue });
  }
});

chrome.runtime.onMessage.addListener((incomingMessage) => {
  if (incomingMessage.type === "target-invoked") {
    handleTargetInvocation(incomingMessage);
  }
});

async function handleTargetInvocation(invocation) {
  const tabId = invocation.tabId;
  if (!Number.isInteger(tabId)) return;

  captureAuthorizedTabId = tabId;
  captureAuthorizedUrl = invocation.url || null;

  if (tabId === currentTargetTabId) {
    if (!captureAuthorizedUrl) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      captureAuthorizedUrl = tab?.url || currentTargetTabUrl;
    }

    const shouldResumeRecording = pendingRecordAfterAuthorization
      && pendingCaptureTabId === tabId;
    if (!shouldResumeRecording && (activeRecordingJob || isRunning || isPaused)) {
      return;
    }
    pendingCaptureTabId = null;
    pendingRecordAfterAuthorization = false;
    setMessage(shouldResumeRecording ? "Starting recording…" : "Ready");
    refreshUi();

    if (shouldResumeRecording) {
      setTimeout(() => startAutomatedRecording(), 0);
    }
    return;
  }

  if (!activeRecordingJob && !isRunning && !isPaused) {
    pendingCaptureTabId = null;
    pendingRecordAfterAuthorization = false;
    await loadTarget(tabId, { clearQueue: true, authorized: true });
  }
}

targetUrlInput.addEventListener("input", () => {
  setTargetUrlError("");
  refreshUi();
});

targetUrlInput.addEventListener("blur", () => {
  try {
    commitTargetUrl();
  } catch (error) {
    setTargetUrlError(error.message || "Enter a valid target URL.");
    refreshUi();
  }
});

speedInput.addEventListener("input", async () => {
  updateSpeedLabel();
  const speed = getSelectedSpeed();
  await chrome.storage.local.set({ speed });

  if (isRunning && !activeRecordingJob) {
    await sendCommand({ type: "set-speed", speed }).catch(() => {});
  }
});

speedInput.addEventListener("change", () => {
  chrome.storage.local.set({ speed: getSelectedSpeed() });
});

pageForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (isSequenceLocked()) return;

  try {
    const pageUrl = normalizePageUrl(pageUrlInput.value);
    const existingPages = getRecordingPages();
    if (existingPages.some((page) => getComparablePageUrl(page.url) === getComparablePageUrl(pageUrl))) {
      throw new Error("That page is already in the list.");
    }

    addedPages.push(pageUrl);
    pageUrlInput.value = "";
    setPageUrlError("");
    setMessage("Page added");
    refreshUi();
    pageUrlInput.focus();
  } catch (error) {
    setPageUrlError(error.message || "Enter a valid URL.");
    pageUrlInput.focus();
  }
});

pageUrlInput.addEventListener("input", () => setPageUrlError(""));

pageUrlInput.addEventListener("blur", () => {
  if (!pageUrlInput.value.trim()) return;
  try {
    pageUrlInput.value = normalizePageUrl(pageUrlInput.value);
    setPageUrlError("");
  } catch (error) {
    setPageUrlError(error.message || "Enter a valid URL.");
  }
});

clearPagesButton.addEventListener("click", () => {
  if (isSequenceLocked() || addedPages.length === 0) return;

  const clearedCount = addedPages.length;
  addedPages = [];
  setMessage(`${clearedCount} ${clearedCount === 1 ? "page" : "pages"} cleared`);
  refreshUi();
});

extractPagesButton.addEventListener("click", extractNavbarPages);

pageList.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-page-index]");
  if (!button || isSequenceLocked()) return;

  const index = Number(button.dataset.pageIndex);
  if (!Number.isInteger(index) || index < 0 || index >= addedPages.length) return;

  addedPages.splice(index, 1);
  setMessage("Page removed");
  refreshUi();
});

startButton.addEventListener("click", startManualScrolling);

pauseButton.addEventListener("click", () => {
  runManualCommand({
    type: isPaused ? "start" : "pause",
    speed: getSelectedSpeed(),
  });
});

stopButton.addEventListener("click", async () => {
  if (pendingRecordAfterAuthorization) {
    pendingRecordAfterAuthorization = false;
    pendingCaptureTabId = null;
    setMessage("Recording request cancelled");
    refreshUi();
    return;
  }

  if (activeRecordingJob) {
    const hasVideo = activeRecordingJob.recorder?.state === "recording";
    await finishRecording(
      activeRecordingJob,
      hasVideo ? "Recording stopped and saved" : "Recording cancelled",
      hasVideo,
    );
    return;
  }

  await runManualCommand({ type: "stop" });
});

recordButton.addEventListener("click", startAutomatedRecording);

function updateSpeedLabel() {
  speedValue.textContent = `${speedInput.value} px/s`;
}

function getSelectedSpeed() {
  return Math.max(10, Math.min(1000, Number(speedInput.value) || 80));
}

function normalizePageUrl(value) {
  const rawValue = value.trim();
  if (!rawValue) throw new Error("Enter a page URL.");

  const candidate = /^https?:\/\//i.test(rawValue) ? rawValue : `https://${rawValue}`;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("Enter a valid web address.");
  }

  if (!isRecordablePageUrl(parsed.href)) {
    throw new Error("Use a regular http:// or https:// page.");
  }

  return parsed.href;
}

function isRecordablePageUrl(url) {
  try {
    return ["http:", "https:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

function getComparablePageUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return url;
  }
}

function getValidTargetUrl() {
  try {
    return normalizePageUrl(targetUrlInput.value);
  } catch {
    return null;
  }
}

function commitTargetUrl() {
  const targetUrl = normalizePageUrl(targetUrlInput.value);
  targetUrlInput.value = targetUrl;
  setTargetUrlError("");
  updateTargetMode();
  return targetUrl;
}

function updateTargetMode() {
  const targetUrl = getValidTargetUrl();
  let label = "Auto";
  let state = "auto";

  if (!targetUrl) {
    label = "Check URL";
    state = "invalid";
  } else if (!detectedTargetUrl || getComparablePageUrl(targetUrl) !== getComparablePageUrl(detectedTargetUrl)) {
    label = "Edited";
    state = "edited";
  }

  targetMode.textContent = label;
  targetMode.dataset.state = state;
}

async function ensureTargetTab(targetUrl) {
  let currentTab = null;
  if (currentTargetTabId) {
    currentTab = await chrome.tabs.get(currentTargetTabId).catch(() => null);
  }

  if (
    currentTab
    && isRecordablePageUrl(currentTab.url)
    && getComparablePageUrl(currentTab.url) === getComparablePageUrl(targetUrl)
  ) {
    if (currentTab.status !== "complete") {
      await waitForTabReady(currentTab.id);
      currentTab = await chrome.tabs.get(currentTab.id);
    }
    currentTargetTabUrl = currentTab.url;
    currentTargetWindowId = currentTab.windowId ?? currentTargetWindowId;
    return { tab: currentTab, openedNew: false };
  }

  const createProperties = { url: targetUrl, active: true };
  const destinationWindowId = currentTab?.windowId ?? currentTargetWindowId;
  if (Number.isInteger(destinationWindowId)) {
    createProperties.windowId = destinationWindowId;
  }

  const createdTab = await chrome.tabs.create(createProperties);
  if (!createdTab.id) throw new Error("Chrome could not open the target page.");

  await waitForTabReady(createdTab.id);
  const readyTab = await chrome.tabs.get(createdTab.id);
  currentTargetTabId = readyTab.id;
  currentTargetTabUrl = readyTab.url || targetUrl;
  currentTargetWindowId = readyTab.windowId ?? destinationWindowId ?? null;
  targetUrlInput.value = targetUrl;
  updateTargetMode();
  return { tab: readyTab, openedNew: true };
}

function waitForTabReady(tabId) {
  return new Promise((resolve, reject) => {
    let timeoutId;

    const onUpdated = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === "complete") finish();
    };

    const finish = (error) => {
      clearTimeout(timeoutId);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      if (error) reject(error);
      else resolve();
    };

    timeoutId = setTimeout(() => {
      finish(new Error("The target page took too long to open."));
    }, 45000);

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId)
      .then((tab) => {
        if (tab.status === "complete") finish();
      })
      .catch(finish);
  });
}

function isCaptureAuthorized(tab, targetUrl) {
  return tab.id === captureAuthorizedTabId
    && Boolean(captureAuthorizedUrl)
    && getComparablePageUrl(tab.url || targetUrl) === getComparablePageUrl(captureAuthorizedUrl);
}

async function extractNavbarPages() {
  if (isSequenceLocked() || !currentTargetTabId) return;

  let targetUrl;
  try {
    targetUrl = commitTargetUrl();
  } catch (error) {
    setTargetUrlError(error.message || "Enter a valid target URL.");
    targetUrlInput.focus();
    refreshUi();
    return;
  }

  setExtractingPages(true);
  setMessage("Finding navbar pages…");

  try {
    const { tab, openedNew } = await ensureTargetTab(targetUrl);
    const response = await sendCommand({ type: "extract-nav-links" }, tab.id);
    const existingUrls = new Set(
      getRecordingPages().map((page) => getComparablePageUrl(page.url)),
    );
    const extractedUrls = [];

    (Array.isArray(response.links) ? response.links : []).forEach((link) => {
      if (!isRecordablePageUrl(link?.url)) return;
      const comparableUrl = getComparablePageUrl(link.url);
      if (existingUrls.has(comparableUrl)) return;
      existingUrls.add(comparableUrl);
      extractedUrls.push(comparableUrl);
    });

    if (extractedUrls.length > 0) {
      addedPages.push(...extractedUrls);
      setMessage(`${extractedUrls.length} ${extractedUrls.length === 1 ? "page" : "pages"} added`);
    } else if (response.navigationCount > 0) {
      setMessage("No new navbar pages found");
    } else {
      setMessage("No navbar found — add URLs manually");
    }

    if (openedNew) targetUrlInput.title = tab.title || targetUrl;
  } catch (error) {
    setMessage(error.message || "Could not find navbar pages.", "error");
  } finally {
    setExtractingPages(false);
  }
}

function setExtractingPages(active) {
  isExtractingPages = active;
  extractPagesButton.textContent = active ? "Finding…" : "Find navbar pages";
  extractPagesButton.setAttribute("aria-busy", active ? "true" : "false");
  refreshUi();
}

function setResolvingTarget(active) {
  isResolvingTarget = active;
  startButton.textContent = active ? "Opening…" : "Start";
  refreshUi();
}

function getRecordingPages() {
  const pages = [];
  const targetUrl = getValidTargetUrl();
  if (targetUrl) pages.push({ url: targetUrl, current: true });

  addedPages.forEach((url, queueIndex) => {
    pages.push({ url, current: false, queueIndex });
  });
  return pages;
}

function formatPageAddress(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.replace(/^www\./, "")}${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

function isSequenceLocked() {
  return Boolean(activeRecordingJob)
    || isExtractingPages
    || isResolvingTarget
    || pendingRecordAfterAuthorization
    || isRunning
    || isPaused;
}

function renderPageSequence() {
  const fragment = document.createDocumentFragment();
  const sequenceLocked = isSequenceLocked();
  const targetUrl = getValidTargetUrl();
  const totalPages = targetUrl ? addedPages.length + 1 : 0;

  addedPages.forEach((url, queueIndex) => {
    const item = document.createElement("li");
    item.className = "page-item";

    const number = document.createElement("span");
    number.className = "page-number";
    number.textContent = String(queueIndex + 2);
    number.setAttribute("aria-hidden", "true");

    const address = document.createElement("div");
    address.className = "page-address";
    address.textContent = formatPageAddress(url);
    address.title = url;

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "remove-page";
    removeButton.textContent = "Remove";
    removeButton.dataset.pageIndex = String(queueIndex);
    removeButton.disabled = sequenceLocked;
    removeButton.setAttribute("aria-label", `Remove page ${queueIndex + 2}: ${url}`);

    item.append(number, address, removeButton);
    fragment.append(item);
  });

  if (addedPages.length === 0) {
    const emptyItem = document.createElement("li");
    emptyItem.className = "page-item page-empty";
    emptyItem.textContent = "No additional pages";
    fragment.append(emptyItem);
  }

  pageList.replaceChildren(fragment);
  pageCount.textContent = `${addedPages.length} added`;
  targetUrlInput.disabled = sequenceLocked;
  pageUrlInput.disabled = sequenceLocked;
  addPageButton.disabled = sequenceLocked;
  clearPagesButton.disabled = sequenceLocked || addedPages.length === 0;
  extractPagesButton.disabled = sequenceLocked || !currentTargetTabId || !targetUrl;
  speedInput.disabled = Boolean(activeRecordingJob);
  recordButton.disabled = sequenceLocked || !currentTargetTabId || totalPages === 0;
  updateRecordLabel(totalPages);
}

function updateRecordLabel(totalPages = getRecordingPages().length) {
  if (activeRecordingJob) {
    recordLabel.textContent = `Recording ${activeRecordingJob.pageIndex + 1} of ${activeRecordingJob.pages.length}`;
    return;
  }

  recordLabel.textContent = totalPages === 1 ? "Record page" : `Record ${totalPages} pages`;
}

function refreshUi() {
  updateTargetMode();
  renderPageSequence();
  updateButtons();
}

function setTargetUrlError(errorText) {
  targetUrlError.textContent = errorText;
  targetUrlInput.setAttribute("aria-invalid", errorText ? "true" : "false");
}

function setPageUrlError(errorText) {
  pageUrlError.textContent = errorText;
  pageUrlInput.setAttribute("aria-invalid", errorText ? "true" : "false");
}

async function sendCommand(command, targetTabId = currentTargetTabId) {
  const response = await chrome.runtime.sendMessage({
    type: "scroll-command",
    command,
    targetTabId,
  });
  if (!response?.ok) throw new Error(response?.error || "Could not reach the page.");
  return response;
}

async function startManualScrolling() {
  if (isSequenceLocked() || !currentTargetTabId) return;

  let targetUrl;
  try {
    targetUrl = commitTargetUrl();
  } catch (error) {
    setTargetUrlError(error.message || "Enter a valid target URL.");
    targetUrlInput.focus();
    refreshUi();
    return;
  }

  setResolvingTarget(true);
  setMessage("Opening target…");

  try {
    const { tab } = await ensureTargetTab(targetUrl);
    await sendCommand({ type: "start", speed: getSelectedSpeed() }, tab.id);
    isRunning = true;
    isPaused = false;
    setMessage(`Scrolling at ${getSelectedSpeed()} px/s`);
  } catch (error) {
    setMessage(error.message || "Could not start scrolling.", "error");
  } finally {
    setResolvingTarget(false);
  }
}

async function runManualCommand(command) {
  try {
    await sendCommand(command);
    if (command.type === "start") { isRunning = true; isPaused = false; }
    if (command.type === "pause") { isRunning = false; isPaused = true; }
    if (command.type === "stop") { isRunning = false; isPaused = false; }
    setMessage(isRunning ? "Scrolling" : isPaused ? "Paused" : "Ready");
  } catch (error) {
    setMessage(error.message || "Could not reach the page.", "error");
  } finally {
    refreshUi();
  }
}

function updateButtons() {
  const targetReady = Boolean(currentTargetTabId && getValidTargetUrl());

  if (activeRecordingJob) {
    startButton.disabled = true;
    pauseButton.disabled = true;
    stopButton.disabled = false;
    stopButton.textContent = "Stop";
    return;
  }

  if (isExtractingPages || isResolvingTarget) {
    startButton.disabled = true;
    pauseButton.disabled = true;
    stopButton.disabled = true;
    return;
  }

  if (pendingRecordAfterAuthorization) {
    startButton.disabled = true;
    pauseButton.disabled = true;
    stopButton.disabled = false;
    stopButton.textContent = "Cancel";
    return;
  }

  startButton.disabled = isRunning || isPaused || !targetReady;
  pauseButton.disabled = !isRunning && !isPaused;
  stopButton.disabled = !isRunning && !isPaused;
  pauseButton.textContent = isPaused ? "Resume" : "Pause";
  stopButton.textContent = "Stop";
}

async function startAutomatedRecording() {
  if (isSequenceLocked() || !currentTargetTabId) return;

  let pages;
  try {
    commitTargetUrl();
    pages = getRecordingPages();
  } catch (error) {
    setTargetUrlError(error.message || "Enter a valid target URL.");
    targetUrlInput.focus();
    refreshUi();
    return;
  }

  if (pages.length === 0) return;

  let targetTab;
  setResolvingTarget(true);
  setMessage("Opening target…");

  try {
    ({ tab: targetTab } = await ensureTargetTab(pages[0].url));
  } catch (error) {
    setMessage(error.message || "Could not open the target page.", "error");
    return;
  } finally {
    setResolvingTarget(false);
  }

  if (!isCaptureAuthorized(targetTab, pages[0].url)) {
    pendingCaptureTabId = targetTab.id;
    pendingRecordAfterAuthorization = true;
    setMessage("Click the extension icon on the target tab to record");
    refreshUi();
    if (Number.isInteger(targetTab.windowId)) {
      await chrome.windows.update(targetTab.windowId, { focused: true }).catch(() => {});
    }
    return;
  }

  const job = {
    tabId: targetTab.id,
    speed: getSelectedSpeed(),
    pages,
    pageIndex: 0,
    cancelled: false,
    chunks: [],
    recorder: null,
    stream: null,
    stopPromise: null,
  };
  activeRecordingJob = job;
  setRecordingUi(true);

  try {
    setMessage("Preparing capture…");
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: job.tabId });
    if (!isActive(job)) return;

    job.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: "tab",
          chromeMediaSourceId: streamId,
          maxFrameRate: 30,
        },
      },
    });

    if (!isActive(job)) {
      stopTracks(job.stream);
      return;
    }

    setMessage(`Opening page 1 of ${job.pages.length}`);
    await openPageAndWait(job.tabId, job.pages[0].url);
    if (!isActive(job)) return;

    await preparePageForScroll(job);

    job.recorder = createMediaRecorder(job.stream);
    job.recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) job.chunks.push(event.data);
    });
    job.recorder.start(1000);

    for (let pageIndex = 0; pageIndex < job.pages.length; pageIndex += 1) {
      job.pageIndex = pageIndex;
      updateRecordLabel();

      if (pageIndex > 0) {
        setMessage(`Opening page ${pageIndex + 1} of ${job.pages.length}`);
        await openPageAndWait(job.tabId, job.pages[pageIndex].url);
        if (!isActive(job)) return;
        await preparePageForScroll(job);
      }

      setMessage(`Page ${pageIndex + 1} of ${job.pages.length} · starting soon`);
      await delay(LEAD_IN_MS);
      if (!isActive(job)) return;

      await sendCommand({ type: "start", speed: job.speed }, job.tabId);
      isRunning = true;
      isPaused = false;
      setMessage(`Recording page ${pageIndex + 1} of ${job.pages.length}`);

      await waitUntilBottom(job);
      if (!isActive(job)) return;

      await sendCommand({ type: "stop" }, job.tabId);
      isRunning = false;

      const isFinalPage = pageIndex === job.pages.length - 1;
      setMessage(isFinalPage ? "Finishing recording…" : "Next page…");
      await delay(isFinalPage ? TAIL_OUT_MS : BETWEEN_PAGES_MS);
      if (!isActive(job)) return;
    }

    await finishRecording(job, "Recording saved", true);
  } catch (error) {
    if (!isActive(job)) return;
    await finishRecording(job, friendlyRecordingError(error), false);
  }
}

async function preparePageForScroll(job) {
  await delay(PAGE_READY_MS);
  if (!isActive(job)) return;
  await sendCommand({ type: "hide-scrollbar" }, job.tabId);
  await sendCommand({ type: "top" }, job.tabId);
}

async function openPageAndWait(tabId, url) {
  const tab = await chrome.tabs.get(tabId);
  const shouldReload = tab.url === url;

  return waitForTabLoad(tabId, () => (
    shouldReload
      ? chrome.tabs.reload(tabId)
      : chrome.tabs.update(tabId, { url })
  ));
}

function waitForTabLoad(tabId, startNavigation) {
  return new Promise((resolve, reject) => {
    let timeoutId;

    const onUpdated = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === "complete") finish();
    };

    const finish = (error) => {
      clearTimeout(timeoutId);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      if (error) reject(error);
      else resolve();
    };

    timeoutId = setTimeout(() => {
      finish(new Error("A page took too long to open."));
    }, 45000);

    chrome.tabs.onUpdated.addListener(onUpdated);
    startNavigation().catch(finish);
  });
}

async function waitUntilBottom(job) {
  let stableChecks = 0;

  while (isActive(job)) {
    const status = await sendCommand({ type: "status" }, job.tabId);
    stableChecks = status.atBottom ? stableChecks + 1 : 0;
    if (stableChecks >= BOTTOM_STABLE_CHECKS) return;
    await delay(BOTTOM_POLL_MS);
  }
}

function createMediaRecorder(stream) {
  const supportedType = [
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
  ].find((type) => MediaRecorder.isTypeSupported(type));

  const options = { videoBitsPerSecond: 6000000 };
  if (supportedType) options.mimeType = supportedType;
  return new MediaRecorder(stream, options);
}

async function finishRecording(job, finalMessage, shouldDownload) {
  if (job.stopPromise) return job.stopPromise;

  job.cancelled = true;
  job.stopPromise = (async () => {
    try {
      await sendCommand({ type: "stop" }, job.tabId).catch(() => {});

      try {
        if (job.recorder?.state === "recording") {
          await new Promise((resolve) => {
            job.recorder.addEventListener("stop", resolve, { once: true });
            job.recorder.stop();
          });
        }
      } finally {
        await sendCommand({ type: "show-scrollbar" }, job.tabId).catch(() => {});
      }

      stopTracks(job.stream);

      if (shouldDownload && job.chunks.length > 0) {
        setMessage("Saving…");
        const mimeType = job.recorder?.mimeType || "video/webm";
        const blob = new Blob(job.chunks, { type: mimeType });
        await downloadRecording(blob);
      }

      setMessage(finalMessage, shouldDownload ? "normal" : "error");
    } catch (error) {
      stopTracks(job.stream);
      setMessage(`Could not save: ${error.message || error}`, "error");
    } finally {
      isRunning = false;
      isPaused = false;
      if (activeRecordingJob === job) activeRecordingJob = null;
      setRecordingUi(false);
    }
  })();

  return job.stopPromise;
}

async function downloadRecording(blob) {
  const objectUrl = URL.createObjectURL(blob);
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");

  try {
    await chrome.downloads.download({
      url: objectUrl,
      filename: `constant-scroll-${timestamp}.webm`,
      saveAs: false,
    });
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
  }
}

function setRecordingUi(active) {
  document.body.classList.toggle("recording", active);
  refreshUi();
}

function setMessage(text, tone = "normal") {
  message.textContent = text;
  message.dataset.tone = tone;
}

function friendlyRecordingError(error) {
  const detail = error?.message || String(error);
  if (/active stream|already.*captur/i.test(detail)) {
    return "This tab is already being recorded";
  }
  if (/permission|not allowed|denied/i.test(detail)) {
    return "Chrome denied tab recording — select the target tab and retry";
  }
  return `Recording failed: ${detail}`;
}

function isActive(job) {
  return activeRecordingJob === job && !job.cancelled;
}

function stopTracks(stream) {
  stream?.getTracks().forEach((track) => track.stop());
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
