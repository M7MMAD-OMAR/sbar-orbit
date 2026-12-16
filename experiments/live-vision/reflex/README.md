# Reflex: local, read-only latency lab

This is not a running Orbit service. It does not acquire a desktop, microphone, input capability or audio device. Use only trusted local fixtures. No automatic cloud fallback. No model output is executed.

From the repository root, with Bun and English Tesseract:

```sh
printf '%s\n' 'text Save changes before closing?' 'text Do not save changes' | bun experiments/live-vision/reflex/run.ts
bun experiments/live-vision/reflex/replay.ts
bun experiments/live-vision/reflex/bench.ts
bun experiments/live-vision/reflex/bench.ts --draft
```

Replay and benchmarks need ImageMagick and DejaVu Sans; benchmarks also need Liberation Sans. The CLI reads one operator-supplied line at a time: `text ...`, `png /path/to/one.png`, or `wav /path/to/clip.wav`. This is not a socket, a queue for live screen frames, or a parser for untrusted messages. PNG means an isolated, complete, high-contrast English line up to 2048x160. Tesseract scores are not calibrated probabilities. A missed word can flip meaning. Never authorize actions from captions.

* `--voice` writes WAVs in a new private temporary folder for recognized phrases only. No playback. Remove generated files after use. Vowel hints affect synthesis only.
* `--listen` replays trusted mono 16 kHz WAVs (up to 30 s) in real time, 80 ms per packet. Hypotheses and final ASR are review-only. No speech endpoint detector: EOF is supplied and padding is injected immediately.
* `--draft` sends otherwise unknown short English lines to the local Ollama endpoint on 127.0.0.1:11434 using `gemma3:4b`. Use only with a trusted local installation. Drafts stay silent. Formatting, question and digit checks cannot guarantee meaning. Model residency is requested for one minute after use.

## Optional native setup, outside checkout

Use a new private cache on Linux x64. Review model licenses before use or redistribution. The voice card refers to the training dataset rather than granting blanket rights. Sherpa 2.0.4 is not compatible with this Piper frontend.

```sh
umask 077
mkdir -p "$HOME/.cache/sbar-orbit"
mkdir "$HOME/.cache/sbar-orbit/reflex-v1" && cd "$HOME/.cache/sbar-orbit/reflex-v1" || exit 1
printf '%s\n' '{"private":true}' > package.json
bun add --exact --ignore-scripts sherpa-onnx-node@1.12.23 || exit 1
curl -fLsS 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-ar_JO-kareem-medium.tar.bz2' -o voice.tar.bz2 || exit 1
curl -fLsS 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10.tar.bz2' -o asr.tar.bz2 || exit 1
printf '%s\n' '9ebbcea30e0fbd588f7b2cb45ee897d6aeb1bf5791cbc037a7b5a3f641e3dbce  voice.tar.bz2' 'b2365f521a4e68cef277d37add05e05688e087ebfd93435d53740125a96b24b0  asr.tar.bz2' | sha256sum -c || exit 1
tar xjf voice.tar.bz2 --no-same-owner --no-same-permissions vits-piper-ar_JO-kareem-medium
tar xjf asr.tar.bz2 --no-same-owner --no-same-permissions sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10
```

## What was measured

On the local workstation, initial pass and repeat, no live personal data. Times are ms (nearest-rank median / p95). Fixture generation is outside the timer.

* 10 familiar lines x 2 fonts: cropped PNG to completed Arabic PCM 216 / 341, plus 659 startup once. Repeat: 312 / 438, max 463. All 20 OCR strings matched. No playback or disk write in benchmark.
* 11 other lines x 2 fonts: cropped PNG to warm Gemma draft 297 / 393. All 22 OCR strings matched, not 22 independent translations. Minor Arabic wording and spelling errors remained. First text-only request after eviction took about 8.84 s. Repeat: cold 11.79 s, warm 340 / 689, max 888 ms.
* Replay passes changing PNG rows through the observation serializer and watch scheduler. It counts polling delay from an independently timed state change. One 40 ms state became obsolete before OCR completed. Final run: five captions at 129 to 305 ms, one review and one suppressed obsolete state. The fixture knows its exact revision; production would need an equivalent damage signal paired with capture, not a title, wall-clock guess or PNG hash alone. `[changed]` and `[review]` are not translations.
* Five final synthetic Arabic examples: 3 exact transcripts ignoring vowel marks. Two failures included a damaged last word and a missing imperative prefix. Not representative of human speech or Syrian dialect. No microphone-to-response claim.

References: [Sherpa streaming example](https://github.com/k2-fsa/sherpa-onnx/blob/master/nodejs-examples/test-online-transducer.js), [multilingual weights](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10), [Piper voices](https://github.com/rhasspy/piper/blob/master/VOICES.md), [Ollama generate](https://docs.ollama.com/api/generate).
