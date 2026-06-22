const DEFAULTS = {
  targetLanguage: "English"
};

const MAX_CHARS_PER_BATCH = 3200;
const MAX_PDF_BYTES = 25 * 1024 * 1024;
const MAX_STREAM_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_EXTRACTED_CHARS = 120000;
const MIN_PARAGRAPH_LENGTH = 2;

const elements = {
  file: document.querySelector("#pdfFile"),
  targetLanguage: document.querySelector("#targetLanguage"),
  translatePdf: document.querySelector("#translatePdf"),
  clearTranslations: document.querySelector("#clearTranslations"),
  preview: document.querySelector("#pdfPreview"),
  previewPane: document.querySelector(".preview-pane"),
  viewer: document.querySelector("#viewer"),
  status: document.querySelector("#status")
};

let currentPages = [];
let paragraphElements = [];
let previewUrl = "";

document.addEventListener("DOMContentLoaded", init);

async function init() {
  const settings = await chrome.storage.local.get(DEFAULTS);
  elements.targetLanguage.value = settings.targetLanguage;
  elements.targetLanguage.addEventListener("change", saveSettings);
  elements.file.addEventListener("change", loadPdf);
  elements.translatePdf.addEventListener("click", translatePdf);
  elements.clearTranslations.addEventListener("click", clearTranslations);
}

async function saveSettings() {
  await chrome.storage.local.set({ targetLanguage: elements.targetLanguage.value });
}

async function loadPdf(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  if (file.size > MAX_PDF_BYTES) {
    setStatus(`PDF is too large. Limit is ${Math.round(MAX_PDF_BYTES / 1024 / 1024)} MB.`);
    return;
  }

  setBusy(true, `Reading ${file.name}...`);
  clearTranslations();

  try {
    setPdfPreview(file);
    const buffer = await file.arrayBuffer();
    currentPages = await extractPdfText(buffer);
    renderPages(currentPages, file.name);

    const totalParagraphs = currentPages.reduce((sum, page) => sum + page.paragraphs.length, 0);
    elements.translatePdf.disabled = totalParagraphs === 0;
    elements.clearTranslations.disabled = true;

    if (totalParagraphs === 0) {
      setStatus("No selectable text found. Scanned PDFs need OCR before translation.");
    } else {
      setStatus(`Loaded ${file.name}: ${currentPages.length} pages, ${totalParagraphs} text blocks.`);
    }
  } catch (error) {
    currentPages = [];
    paragraphElements = [];
    clearPdfPreview();
    showEmpty("Could not read PDF", error.message);
    setStatus(error.message);
  } finally {
    setBusy(false);
  }
}

function setPdfPreview(file) {
  clearPdfPreview();
  previewUrl = URL.createObjectURL(file);
  elements.preview.src = previewUrl;
  elements.previewPane.classList.add("loaded");
}

function clearPdfPreview() {
  elements.preview.removeAttribute("src");
  elements.previewPane.classList.remove("loaded");
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = "";
}

async function translatePdf() {
  await saveSettings();

  const entries = paragraphElements
    .map((entry) => ({ ...entry, text: entry.source.textContent.trim() }))
    .filter((entry) => entry.text.length >= MIN_PARAGRAPH_LENGTH);

  if (!entries.length) {
    setStatus("No PDF text is available to translate.");
    return;
  }

  setBusy(true, "Translating PDF...");

  try {
    let translated = 0;
    for (const batch of createBatches(entries)) {
      const response = await chrome.runtime.sendMessage({
        type: "translateBatch",
        items: batch.map((entry) => entry.text),
        targetLanguage: elements.targetLanguage.value
      });

      if (!response?.ok) throw new Error(response?.error || "PDF translation failed.");

      response.translations.forEach((translation, index) => {
        const entry = batch[index];
        entry.translation.textContent = translation;
        entry.container.classList.add("translated");
        translated += 1;
      });

      setStatus(`Translated ${translated} of ${entries.length} PDF text blocks...`);
    }

    elements.clearTranslations.disabled = false;
    setStatus(`Added ${translated} PDF immersion translations.`);
  } catch (error) {
    setStatus(error.message);
  } finally {
    setBusy(false);
  }
}

function clearTranslations() {
  paragraphElements.forEach((entry) => {
    entry.translation.textContent = "";
    entry.container.classList.remove("translated");
  });
  elements.clearTranslations.disabled = true;
}

function renderPages(pages, filename) {
  paragraphElements = [];

  if (!pages.length) {
    showEmpty("No pages found", "This PDF did not expose readable page text.");
    return;
  }

  elements.viewer.replaceChildren();
  pages.forEach((page) => {
    const section = document.createElement("section");
    section.className = "page";

    const header = document.createElement("div");
    header.className = "page-header";
    const title = document.createElement("strong");
    title.textContent = filename;
    const meta = document.createElement("span");
    meta.className = "page-meta";
    meta.textContent = `Page ${page.number}`;
    header.append(title, meta);
    section.append(header);

    if (!page.paragraphs.length) {
      const empty = document.createElement("p");
      empty.className = "page-meta";
      empty.textContent = "No selectable text found on this page.";
      section.append(empty);
    }

    page.paragraphs.forEach((text) => {
      const paragraph = document.createElement("article");
      paragraph.className = "paragraph";

      const source = document.createElement("div");
      source.className = "source";
      source.textContent = text;

      const translation = document.createElement("div");
      translation.className = "translation";

      paragraph.append(source, translation);
      section.append(paragraph);
      paragraphElements.push({ container: paragraph, source, translation });
    });

    elements.viewer.append(section);
  });
}

async function extractPdfText(buffer) {
  const bytes = new Uint8Array(buffer);
  const pdf = bytesToBinaryString(bytes);
  const objects = parseObjects(pdf);
  const pageRefs = findPageRefs(objects);

  if (!pageRefs.length) {
    const fallbackText = await extractAllStreams(objects);
    return [{ number: 1, paragraphs: splitIntoParagraphs(fallbackText) }];
  }

  const pages = [];
  let remainingChars = MAX_TOTAL_EXTRACTED_CHARS;

  for (const [index, ref] of pageRefs.entries()) {
    if (remainingChars <= 0) break;

    const page = objects.get(ref);
    const contentRefs = findContentRefs(page?.body || "");
    const textParts = [];

    for (const contentRef of contentRefs) {
      if (remainingChars <= 0) break;
      const object = objects.get(contentRef);
      if (!object) continue;
      const streamText = await decodeObjectStream(object.body);
      const extracted = takeExtractedText(extractTextFromContentStream(streamText), remainingChars);
      remainingChars -= extracted.length;
      textParts.push(extracted);
    }

    pages.push({
      number: index + 1,
      paragraphs: splitIntoParagraphs(textParts.join(" "))
    });
  }

  return pages;
}

function parseObjects(pdf) {
  const objects = new Map();
  const pattern = /(\d+)\s+(\d+)\s+obj([\s\S]*?)endobj/g;
  let match;

  while ((match = pattern.exec(pdf))) {
    const key = `${match[1]} ${match[2]}`;
    objects.set(key, { id: Number(match[1]), generation: Number(match[2]), body: match[3] });
  }

  return objects;
}

function findPageRefs(objects) {
  const refs = [];
  for (const [key, object] of objects.entries()) {
    if (/\/Type\s*\/Page\b/.test(object.body) && !/\/Type\s*\/Pages\b/.test(object.body)) {
      refs.push([key, object.id]);
    }
  }
  return refs.sort((a, b) => a[1] - b[1]).map(([key]) => key);
}

function findContentRefs(pageBody) {
  const contentsMatch = pageBody.match(/\/Contents\s*(\[[^\]]+\]|\d+\s+\d+\s+R)/);
  if (!contentsMatch) return [];

  const refs = [];
  const refPattern = /(\d+)\s+(\d+)\s+R/g;
  let match;
  while ((match = refPattern.exec(contentsMatch[1]))) {
    refs.push(`${match[1]} ${match[2]}`);
  }
  return refs;
}

async function extractAllStreams(objects) {
  const parts = [];
  for (const object of objects.values()) {
    const streamText = await decodeObjectStream(object.body);
    if (streamText) parts.push(extractTextFromContentStream(streamText));
  }
  return parts.join(" ");
}

async function decodeObjectStream(body) {
  const streamIndex = body.indexOf("stream");
  const endIndex = body.lastIndexOf("endstream");
  if (streamIndex === -1 || endIndex === -1 || endIndex <= streamIndex) return "";

  let start = streamIndex + "stream".length;
  if (body[start] === "\r" && body[start + 1] === "\n") start += 2;
  else if (body[start] === "\n" || body[start] === "\r") start += 1;

  let stream = body.slice(start, endIndex);
  stream = stream.replace(/[\r\n]+$/, "");
  let bytes = binaryStringToBytes(stream);
  if (bytes.length > MAX_STREAM_BYTES) throw new Error("A PDF stream is too large to process safely.");

  if (/\/FlateDecode\b/.test(body)) {
    bytes = await inflate(bytes);
  }
  if (bytes.length > MAX_STREAM_BYTES) throw new Error("A decompressed PDF stream is too large to process safely.");

  return bytesToBinaryString(bytes);
}

async function inflate(bytes) {
  if (!("DecompressionStream" in window)) {
    throw new Error("This browser cannot decompress PDF streams. Try a newer Chrome version.");
  }

  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function extractTextFromContentStream(content) {
  const parts = [];
  const consumedRanges = [];
  const arrayPattern = /\[([\s\S]*?)\]\s*TJ/g;
  let arrayMatch;

  while ((arrayMatch = arrayPattern.exec(content))) {
    parts.push(...extractStringsFromPdfFragment(arrayMatch[1]));
    consumedRanges.push([arrayMatch.index, arrayPattern.lastIndex]);
  }

  let index = 0;

  while (index < content.length) {
    if (isConsumed(index, consumedRanges)) {
      index += 1;
      continue;
    }

    const char = content[index];
    if (char === "(") {
      const parsed = readLiteralString(content, index);
      if (parsed) {
        const tail = content.slice(parsed.end, parsed.end + 40);
        if (/^\s*(Tj|'|")/.test(tail)) parts.push(parsed.value);
        index = parsed.end;
        continue;
      }
    }

    if (char === "<" && content[index + 1] !== "<") {
      const end = content.indexOf(">", index + 1);
      if (end !== -1) {
        const tail = content.slice(end + 1, end + 41);
        if (/^\s*(Tj|'|")/.test(tail)) {
          parts.push(decodeHexString(content.slice(index + 1, end)));
        }
        index = end + 1;
        continue;
      }
    }

    index += 1;
  }

  return parts.join(" ");
}

function extractStringsFromPdfFragment(fragment) {
  const values = [];
  let index = 0;

  while (index < fragment.length) {
    if (fragment[index] === "(") {
      const parsed = readLiteralString(fragment, index);
      if (parsed) {
        values.push(parsed.value);
        index = parsed.end;
        continue;
      }
    }

    if (fragment[index] === "<" && fragment[index + 1] !== "<") {
      const end = fragment.indexOf(">", index + 1);
      if (end !== -1) {
        values.push(decodeHexString(fragment.slice(index + 1, end)));
        index = end + 1;
        continue;
      }
    }

    index += 1;
  }

  return values;
}

function isConsumed(index, ranges) {
  return ranges.some(([start, end]) => index >= start && index < end);
}

function readLiteralString(text, start) {
  let depth = 0;
  let escaped = false;
  let value = "";

  for (let index = start; index < text.length; index += 1) {
    const char = text[index];

    if (index === start) {
      depth = 1;
      continue;
    }

    if (escaped) {
      const decoded = decodeEscape(text, index);
      value += decoded.value;
      index = decoded.index;
      escaped = false;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      continue;
    }

    if (char === "(") {
      depth += 1;
      value += char;
      continue;
    }

    if (char === ")") {
      depth -= 1;
      if (depth === 0) return { value, end: index + 1 };
      value += char;
      continue;
    }

    value += char;
  }

  return null;
}

function decodeEscape(text, index) {
  const char = text[index];
  const escapes = {
    n: "\n",
    r: "\r",
    t: "\t",
    b: "\b",
    f: "\f",
    "(": "(",
    ")": ")",
    "\\": "\\"
  };

  if (/[0-7]/.test(char)) {
    let octal = char;
    let cursor = index + 1;
    while (cursor < text.length && octal.length < 3 && /[0-7]/.test(text[cursor])) {
      octal += text[cursor];
      cursor += 1;
    }
    return { value: String.fromCharCode(parseInt(octal, 8)), index: cursor - 1 };
  }

  if (char === "\r" && text[index + 1] === "\n") return { value: "", index: index + 1 };
  if (char === "\n" || char === "\r") return { value: "", index };
  return { value: escapes[char] ?? char, index };
}

function decodeHexString(hex) {
  const clean = hex.replace(/\s+/g, "");
  const bytes = [];
  for (let index = 0; index < clean.length; index += 2) {
    bytes.push(parseInt(clean.slice(index, index + 2).padEnd(2, "0"), 16));
  }

  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    let value = "";
    for (let index = 2; index + 1 < bytes.length; index += 2) {
      value += String.fromCharCode((bytes[index] << 8) | bytes[index + 1]);
    }
    return value;
  }

  return String.fromCharCode(...bytes);
}

function splitIntoParagraphs(text) {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?。！？])\s+|(?<=\S)\s{2,}/)
    .map((item) => item.trim())
    .filter((item) => item.length >= MIN_PARAGRAPH_LENGTH);
}

function createBatches(entries) {
  const batches = [];
  let current = [];
  let size = 0;

  for (const entry of entries) {
    const length = entry.text.length;
    if (current.length && size + length > MAX_CHARS_PER_BATCH) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(entry);
    size += length;
  }

  if (current.length) batches.push(current);
  return batches;
}

function setBusy(isBusy, message) {
  elements.translatePdf.disabled = isBusy || !paragraphElements.length;
  elements.file.disabled = isBusy;
  elements.targetLanguage.disabled = isBusy;
  if (message) setStatus(message);
}

function setStatus(message) {
  elements.status.textContent = message;
}

function showEmpty(title, message) {
  const section = document.createElement("section");
  section.className = "empty";
  const heading = document.createElement("h2");
  heading.textContent = title;
  const body = document.createElement("p");
  body.textContent = message;
  section.append(heading, body);
  elements.viewer.replaceChildren(section);
}

function takeExtractedText(text, remainingChars) {
  return String(text || "").slice(0, Math.max(0, remainingChars));
}

function bytesToBinaryString(bytes) {
  const chunks = [];
  const size = 0x8000;
  for (let index = 0; index < bytes.length; index += size) {
    chunks.push(String.fromCharCode(...bytes.subarray(index, index + size)));
  }
  return chunks.join("");
}

function binaryStringToBytes(value) {
  const bytes = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) {
    bytes[index] = value.charCodeAt(index) & 0xff;
  }
  return bytes;
}
