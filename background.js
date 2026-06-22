const DEFAULTS = {
  endpoint: "http://localhost:11434/api/generate",
  model: "gemma4:e4b",
  targetLanguage: "English"
};
const ALLOWED_ENDPOINTS = new Set([
  "http://localhost:11434/api/generate",
  "http://127.0.0.1:11434/api/generate"
]);
const MAX_TEXT_CHARS = 6000;
const MAX_BATCH_ITEMS = 80;
const MAX_BATCH_CHARS = 12000;

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(DEFAULTS, (stored) => {
    chrome.storage.local.set({ ...DEFAULTS, ...stored });
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) {
    sendResponse({ ok: false, error: "Rejected message from an unknown sender." });
    return false;
  }

  if (message?.type === "translateText") {
    translateText(message.text, message.targetLanguage)
      .then((translation) => sendResponse({ ok: true, translation }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "translateBatch") {
    translateBatch(message.items, message.targetLanguage)
      .then((translations) => sendResponse({ ok: true, translations }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  return false;
});

async function getSettings() {
  const settings = await chrome.storage.local.get(DEFAULTS);
  const endpoint = ALLOWED_ENDPOINTS.has(settings.endpoint) ? settings.endpoint : DEFAULTS.endpoint;
  return { ...settings, endpoint };
}

async function translateText(text, targetLanguage) {
  const value = String(text || "").trim();
  if (!value) return "";
  if (value.length > MAX_TEXT_CHARS) throw new Error(`Text is too long. Limit is ${MAX_TEXT_CHARS} characters.`);

  const settings = await getSettings();
  const prompt = [
    `Translate the following text into ${targetLanguage || settings.targetLanguage}.`,
    "Return only the translation. Preserve meaning, numbers, names, URLs, and formatting where practical.",
    "",
    value
  ].join("\n");

  return generate(prompt, settings);
}

async function translateBatch(items, targetLanguage) {
  const sourceItems = Array.isArray(items) ? items.map((item) => String(item || "")) : [];
  if (!sourceItems.length) return [];
  if (sourceItems.length > MAX_BATCH_ITEMS) throw new Error(`Too many translation items. Limit is ${MAX_BATCH_ITEMS}.`);

  const totalChars = sourceItems.reduce((sum, item) => sum + item.length, 0);
  if (totalChars > MAX_BATCH_CHARS) {
    throw new Error(`Translation batch is too large. Limit is ${MAX_BATCH_CHARS} characters.`);
  }

  const settings = await getSettings();
  const language = targetLanguage || settings.targetLanguage;
  const prompt = [
    `Translate each string in this JSON array into ${language}.`,
    "Return only JSON. Prefer this exact shape: {\"translations\":[\"...\"]}",
    "The translations array must have the exact same length and order as the input array.",
    "Preserve numbers, names, URLs, placeholders, punctuation intent, and whitespace meaning.",
    "",
    JSON.stringify(sourceItems)
  ].join("\n");

  try {
    const raw = await generate(prompt, settings, "json");
    const parsed = parseTranslations(raw);
    if (parsed.length === sourceItems.length) {
      return parsed.map((item) => String(item));
    }
  } catch (_error) {
    // Fall back below. Small local models sometimes ignore strict JSON output.
  }

  return translateSequentially(sourceItems, language, settings);
}

async function translateSequentially(items, targetLanguage, settings) {
  const translations = [];

  for (const item of items) {
    if (!item.trim()) {
      translations.push("");
      continue;
    }

    const prompt = [
      `Translate the following text into ${targetLanguage}.`,
      "Return only the translation. Do not add explanations, labels, quotes, or markdown.",
      "Preserve numbers, names, URLs, placeholders, punctuation intent, and whitespace meaning.",
      "",
      item
    ].join("\n");

    translations.push(await generate(prompt, settings));
  }

  return translations;
}

async function generate(prompt, settings, format) {
  const response = await fetch(settings.endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: settings.model,
      prompt,
      stream: false,
      format,
      options: {
        temperature: 0.1
      }
    })
  });

  if (!response.ok) {
    if (response.status === 403) {
      throw new Error(
        "Ollama returned HTTP 403. Allow Chrome extension origins with OLLAMA_ORIGINS, then restart Ollama."
      );
    }
    throw new Error(`Ollama returned HTTP ${response.status}. Is Ollama running and is ${settings.model} pulled?`);
  }

  const data = await response.json();
  const text = String(data.response || "").trim();
  if (!text) throw new Error("Ollama returned an empty response.");
  return text;
}

function parseTranslations(text) {
  const trimmed = text.trim();

  try {
    const direct = JSON.parse(trimmed);
    const normalized = normalizeTranslations(direct);
    if (normalized) return normalized;
  } catch (_error) {
    // Some models wrap JSON in prose. Try extracting structured JSON below.
  }

  const objectStart = trimmed.indexOf("{");
  const objectEnd = trimmed.lastIndexOf("}");
  if (objectStart !== -1 && objectEnd > objectStart) {
    const normalized = normalizeTranslations(JSON.parse(trimmed.slice(objectStart, objectEnd + 1)));
    if (normalized) return normalized;
  }

  const arrayStart = trimmed.indexOf("[");
  const arrayEnd = trimmed.lastIndexOf("]");
  if (arrayStart !== -1 && arrayEnd > arrayStart) {
    const normalized = normalizeTranslations(JSON.parse(trimmed.slice(arrayStart, arrayEnd + 1)));
    if (normalized) return normalized;
  }

  throw new Error("Ollama did not return parseable translations.");
}

function normalizeTranslations(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.translations)) return value.translations;
  if (value && Array.isArray(value.translation)) return value.translation;
  if (value && Array.isArray(value.result)) return value.result;
  return null;
}
