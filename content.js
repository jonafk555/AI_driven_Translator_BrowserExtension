const MAX_TEXT_NODES = 220;
const MAX_CHARS_PER_BATCH = 3000;
const MAX_TEXT_NODE_CHARS = 1200;
const MIN_TEXT_LENGTH = 2;
const IMMERSION_CLASS = "local-ollama-immersion-translation";
const IMMERSION_STYLE_ID = "local-ollama-immersion-style";

let originalText = new Map();
let immersionElements = new Set();
let isTranslating = false;

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "ping") {
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === "translatePage") {
    translatePage(message.targetLanguage)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "immersionPage") {
    immersionTranslatePage(message.targetLanguage)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "restorePage") {
    restorePage();
    sendResponse({ ok: true, restored: originalText.size });
    return false;
  }

  return false;
});

async function translatePage(targetLanguage) {
  if (isTranslating) throw new Error("Page translation is already running.");
  isTranslating = true;

  try {
    clearImmersionTranslations();
    const nodes = collectTextNodes();
    if (!nodes.length) return { translated: 0 };

    let translated = 0;
    for (const batch of createBatches(nodes)) {
      const response = await chrome.runtime.sendMessage({
        type: "translateBatch",
        items: batch.map((node) => node.nodeValue),
        targetLanguage
      });

      if (!response?.ok) throw new Error(response?.error || "Translation failed.");

      response.translations.forEach((translation, index) => {
        const node = batch[index];
        if (!originalText.has(node)) originalText.set(node, node.nodeValue);
        node.nodeValue = translation;
        translated += 1;
      });
    }

    return { translated };
  } finally {
    isTranslating = false;
  }
}

async function immersionTranslatePage(targetLanguage) {
  if (isTranslating) throw new Error("Page translation is already running.");
  isTranslating = true;

  try {
    clearImmersionTranslations();
    ensureImmersionStyles();

    const nodes = collectTextNodes();
    if (!nodes.length) return { translated: 0 };

    let translated = 0;
    for (const batch of createBatches(nodes)) {
      const response = await chrome.runtime.sendMessage({
        type: "translateBatch",
        items: batch.map((node) => node.nodeValue),
        targetLanguage
      });

      if (!response?.ok) throw new Error(response?.error || "Translation failed.");

      response.translations.forEach((translation, index) => {
        const node = batch[index];
        insertImmersionTranslation(node, translation);
        translated += 1;
      });
    }

    return { translated };
  } finally {
    isTranslating = false;
  }
}

function restorePage() {
  clearImmersionTranslations();

  for (const [node, text] of originalText.entries()) {
    node.nodeValue = text;
  }
  originalText = new Map();
}

function clearImmersionTranslations() {
  for (const element of immersionElements) {
    element.remove();
  }
  immersionElements = new Set();
}

function ensureImmersionStyles() {
  if (document.getElementById(IMMERSION_STYLE_ID)) return;

  const style = document.createElement("style");
  style.id = IMMERSION_STYLE_ID;
  style.textContent = `
    .${IMMERSION_CLASS} {
      display: inline;
      margin-inline-start: 0.35em;
      color: #166b5c;
      font: inherit;
      font-weight: 650;
      background: rgba(22, 107, 92, 0.09);
      border-radius: 4px;
      padding: 0.05em 0.22em;
      box-decoration-break: clone;
      -webkit-box-decoration-break: clone;
    }
  `;
  document.head.append(style);
}

function insertImmersionTranslation(node, translation) {
  const value = String(translation || "").trim();
  if (!value || !node.parentNode) return;

  const element = document.createElement("span");
  element.className = IMMERSION_CLASS;
  element.lang = "x-translated";
  element.textContent = value;
  node.parentNode.insertBefore(element, node.nextSibling);
  immersionElements.add(element);
}

function collectTextNodes() {
  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (!node.nodeValue || node.nodeValue.trim().length < MIN_TEXT_LENGTH) {
          return NodeFilter.FILTER_REJECT;
        }

        if (node.nodeValue.length > MAX_TEXT_NODE_CHARS) {
          return NodeFilter.FILTER_REJECT;
        }

        const parent = node.parentElement;
        if (!parent || shouldSkipElement(parent) || !isVisible(parent)) {
          return NodeFilter.FILTER_REJECT;
        }

        return NodeFilter.FILTER_ACCEPT;
      }
    }
  );

  const nodes = [];
  while (nodes.length < MAX_TEXT_NODES) {
    const node = walker.nextNode();
    if (!node) break;
    nodes.push(node);
  }
  return nodes;
}

function shouldSkipElement(element) {
  const tag = element.tagName;
  return [
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEXTAREA",
    "INPUT",
    "SELECT",
    "OPTION",
    "CODE",
    "PRE",
    "KBD",
    "SAMP",
    "SVG",
    "CANVAS"
  ].includes(tag) || element.closest(`.${IMMERSION_CLASS}, [contenteditable='true'], [aria-hidden='true']`);
}

function isVisible(element) {
  const style = window.getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
    return false;
  }

  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function createBatches(nodes) {
  const batches = [];
  let current = [];
  let size = 0;

  for (const node of nodes) {
    const length = node.nodeValue.length;
    if (current.length && size + length > MAX_CHARS_PER_BATCH) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(node);
    size += length;
  }

  if (current.length) batches.push(current);
  return batches;
}
