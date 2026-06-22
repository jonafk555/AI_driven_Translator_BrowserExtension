# Local Ollama Translator

A Chrome extension that translates webpages and local PDFs through a local Ollama model.

## Requirements

- Chrome or another Chromium browser
- Ollama running locally
- The requested model available locally:

```sh
ollama pull gemma4:e4b
ollama serve
```

If your local model tag is different, change it in the extension popup. For example, some Ollama Gemma installs use tags such as `gemma3:4b`.

## Fix Ollama HTTP 403

Ollama rejects browser-extension origins unless they are allowed explicitly. If the popup shows `Ollama returned HTTP 403`, set `OLLAMA_ORIGINS` and restart Ollama.

For a terminal-launched Ollama server:

```sh
OLLAMA_ORIGINS=chrome-extension://* ollama serve
```

On macOS, if Ollama is running from the desktop app or launch service:

```sh
launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"
```

Then quit Ollama completely and start it again.

## Install

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Click Load unpacked.
4. Select this folder: `/Users/hostlocal/Desktop/vibe project/translator`.

## Use

- Click the extension icon.
- Choose a target language.
- Click `Translate Page` to replace visible page text with local translations.
- Click `Immersion` to keep the original page text and add translations inline beside it.
- Click `Restore` to put the original text back.
- Click `Open PDF Tool` to load a local PDF. The tool shows Chrome's native PDF preview and adds immersion translations in the text panel.

## Notes

- Website translation is limited to the first 220 visible text blocks per click to keep local model requests responsive.
- PDF preview uses Chrome's native PDF viewer. Translation appears in the extracted-text panel because the native viewer cannot be edited directly by the extension.
- PDF translation works on text-based PDFs with selectable text. Scanned or image-only PDFs need OCR first.
- PDF extraction is local and lightweight, so complex custom-encoded PDFs may expose partial text.
- Ollama is contacted at `http://localhost:11434/api/generate` by default.
