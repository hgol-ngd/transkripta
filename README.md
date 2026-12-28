# Transkripta

Handy-Web-App (PWA) für Android-Chrome: Audio aufnehmen, lokal transkribieren, Sprecher unterscheiden und benennen. Alles läuft auf dem Gerät.

## Technik
- Aufnahme: AudioWorklet, 16 kHz mono, Rauschunterdrückung/AGC des Browsers, wird alle 5 s in IndexedDB gesichert (absturzsicher)
- Sprechererkennung: pyannote-segmentation-3.0 (Sprachabschnitte) + WeSpeaker ResNet34 (Stimmabdruck) + Clustering
- Namen: aus Vorstellungssätzen ("ich bin …", "ich heiße …", "mein Name ist …"), optional per LLM; Stimmprofile für spätere Aufnahmen
- Spracherkennung: Whisper (Base/Small/Large-v3-Turbo) via transformers.js, WebGPU wenn vorhanden, sonst WASM
- LLM (optional): Qwen3 0.6B/1.7B für Namen, Zusammenfassung, experimentelles Glätten
- Modelle werden beim ersten Mal von huggingface.co geladen und im Browser-Cache gehalten, danach offline

## Entwickeln
    npm install
    npm run dev        # http://localhost:5173
    npm run build      # Ergebnis in dist/
    node test/logic.test.mjs

## Hosten
Der Inhalt von `dist/` muss über HTTPS ausgeliefert werden (Mikrofon braucht HTTPS), z. B. GitHub Pages, Netlify, Cloudflare Pages oder jeder Webserver.
