const DEFAULTS = {
  endpoint: "http://localhost:11434/api/generate",
  model: "gemma4:e4b",
  targetLanguage: "English"
};

const elements = {
  targetLanguage: document.querySelector("#targetLanguage"),
  model: document.querySelector("#model"),
  endpoint: document.querySelector("#endpoint"),
  translatePage: document.querySelector("#translatePage"),
  immersionPage: document.querySelector("#immersionPage"),
  restorePage: document.querySelector("#restorePage"),
  openPdfTool: document.querySelector("#openPdfTool"),
  status: document.querySelector("#status"),
  statusDot: document.querySelector("#statusDot")
};

document.addEventListener("DOMContentLoaded", init);

async function init() {
  const settings = await chrome.storage.local.get(DEFAULTS);
  elements.targetLanguage.value = settings.targetLanguage;
  elements.model.value = settings.model;
  elements.endpoint.value = settings.endpoint;

  elements.targetLanguage.addEventListener("change", saveSettings);
  elements.model.addEventListener("change", saveSettings);
  elements.endpoint.addEventListener("change", saveSettings);
  elements.translatePage.addEventListener("click", translateActivePage);
  elements.immersionPage.addEventListener("click", immersionTranslateActivePage);
  elements.restorePage.addEventListener("click", restoreActivePage);
  elements.openPdfTool.addEventListener("click", openPdfTool);

  await checkOllama();
}

async function saveSettings() {
  const endpoint = normalizeEndpoint(elements.endpoint.value);
  await chrome.storage.local.set({
    targetLanguage: elements.targetLanguage.value,
    model: elements.model.value.trim() || DEFAULTS.model,
    endpoint
  });
  elements.endpoint.value = endpoint;
}

async function translateActivePage() {
  await saveSettings();
  withBusy(elements.translatePage, "Translating...", async () => {
    const tab = await getActiveTab();
    await ensureContentScript(tab.id);
    const response = await chrome.tabs.sendMessage(tab.id, {
      type: "translatePage",
      targetLanguage: elements.targetLanguage.value
    });
    if (!response?.ok) throw new Error(response?.error || "Could not translate this page.");
    setStatus(`Translated ${response.translated} text blocks.`, "ready");
  });
}

async function immersionTranslateActivePage() {
  await saveSettings();
  withBusy(elements.immersionPage, "Adding...", async () => {
    const tab = await getActiveTab();
    await ensureContentScript(tab.id);
    const response = await chrome.tabs.sendMessage(tab.id, {
      type: "immersionPage",
      targetLanguage: elements.targetLanguage.value
    });
    if (!response?.ok) throw new Error(response?.error || "Could not add immersion translations.");
    setStatus(`Added ${response.translated} immersion translations.`, "ready");
  });
}

async function restoreActivePage() {
  withBusy(elements.restorePage, "Restoring...", async () => {
    const tab = await getActiveTab();
    await ensureContentScript(tab.id);
    const response = await chrome.tabs.sendMessage(tab.id, { type: "restorePage" });
    if (!response?.ok) throw new Error(response?.error || "Could not restore this page.");
    setStatus("Restored original page text.", "ready");
  });
}

async function openPdfTool() {
  await saveSettings();
  chrome.tabs.create({ url: chrome.runtime.getURL("pdf.html") });
}

async function checkOllama() {
  try {
    const response = await chrome.runtime.sendMessage({
      type: "translateText",
      text: "Hello",
      targetLanguage: elements.targetLanguage.value
    });
    if (!response?.ok) throw new Error(response?.error || "Ollama check failed.");
    setStatus("Connected to local Ollama.", "ready");
  } catch (error) {
    setStatus(error.message, "error");
  }
}

async function withBusy(button, label, task) {
  const previous = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try {
    await task();
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = previous;
  }
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("No active tab found.");
  return tab;
}

async function ensureContentScript(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "ping" });
  } catch (_error) {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"]
    });
  }
}

function setStatus(message, state) {
  elements.status.textContent = message;
  elements.statusDot.className = `status-dot ${state || ""}`.trim();
}

function normalizeEndpoint(value) {
  const endpoint = String(value || "").trim();
  if (endpoint === "http://localhost:11434/api/generate") return endpoint;
  if (endpoint === "http://127.0.0.1:11434/api/generate") return endpoint;
  return DEFAULTS.endpoint;
}
