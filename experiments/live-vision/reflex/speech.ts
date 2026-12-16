import { homedir } from "node:os";
import { join } from "node:path";

// Native libraries and model weights are opt-in, external to Orbit.
const home = join(homedir(), ".cache/sbar-orbit/reflex-v1");
const pkg = join(home, "node_modules/sherpa-onnx-node");
type Wave = { samples: Float32Array; sampleRate: number };
type Stream = { acceptWaveform(x: Wave): void; inputFinished(): void };
type Engine = {
  OfflineTts: new (config: unknown) => { generate(request: { text: string; sid: number; speed: number }): Wave };
  OnlineRecognizer: new (config: unknown) => {
    createStream(): Stream; isReady(s: Stream): boolean; decode(s: Stream): void; getResult(s: Stream): { text: string };
  };
  readWave(path: string): Wave; writeWave(path: string, wave: Wave): boolean;
};
function native(): Engine {
  if (require(join(pkg, "package.json")).version !== "1.12.23") throw new Error("Expected Sherpa 1.12.23");
  return require(pkg);
}

const numbers: Record<string, string> = {
  3: "ثلاث", 4: "أربع", 5: "خمس", 6: "ست", 7: "سبع", 8: "ثماني", 9: "تسع", 10: "عشر",
};
// Vowel hints are only for the synthesizer. They never change the displayed translation.
const pronunciations = new Map([
  ["افتح الإعدادات", "اِفْتَحِ الْإِعْدَادَاتِ"],
  ["افتح نافذة الإعدادات من فضلك", "اِفْتَحْ نَافِذَةَ الْإِعْدَادَاتِ مِنْ فَضْلِكْ"],
  ["احفظ الملف", "اِحْفَظِ الْمَلَفّ"],
  ["تعذر الاتصال بالخادم", "تَعَذَّرَ الِاتِّصَالُ بِالْخَادِمْ"],
  ["لا تغلق هذه النافذة", "لَا تُغْلِقْ هَذِهِ النَّافِذَة"],
  ["اكتمل الرفع", "اِكْتَمَلَ الرَّفْعْ"], ["اكتمل التنزيل", "اِكْتَمَلَ التَّنْزِيلْ"],
  ["هل تريد حفظ التغييرات؟", "هَلْ تُرِيدُ حِفْظَ التَّغْيِيرَاتْ؟"],
  ["هل تريد حفظ التغييرات قبل الإغلاق؟", "هَلْ تُرِيدُ حِفْظَ التَّغْيِيرَاتِ قَبْلَ الْإِغْلَاقْ؟"],
  ["الملف غير موجود", "الْمَلَفُّ غَيْرُ مَوْجُودْ"], ["ملفك جاهز", "مَلَفُّكَ جَاهِزْ"],
  ["حفظت التغييرات", "حُفِظَتِ التَّغْيِيرَاتْ"], ["رفض الوصول", "رُفِضَ الْوُصُولْ"],
  ["انقطع الاتصال بالشبكة", "اِنْقَطَعَ الِاتِّصَالُ بِالشَّبَكَة"],
  ["كلمة المرور غير صحيحة", "كَلِمَةُ الْمُرُورِ غَيْرُ صَحِيحَة"],
  ["إلغاء", "إِلْغَاءْ"], ["إعادة المحاولة", "إِعَادَةُ الْمُحَاوَلَة"],
]);
function pronounce(line: string) {
  return pronunciations.get(line) ?? line.replace("تنتهي جلستك بعد", "تَنْتَهِي جَلْسَتُكَ بَعْدَ")
    .replace("يبدأ الاجتماع بعد", "يَبْدَأُ الِاجْتِمَاعُ بَعْدَ").replace("دقائق", "دَقَائِقْ")
    .replace("لديك", "لَدَيْكَ").replace("رسائل جديدة", "رَسَائِلَ جَدِيدَة")
    .replace(/[0-9]+/g, n => numbers[n] ?? n);
}

export function narrator() {
  const base = join(home, "vits-piper-ar_JO-kareem-medium");
  const api = native();
  const voice = new api.OfflineTts({ model: { numThreads: 2, provider: "cpu", vits: {
    model: join(base, "ar_JO-kareem-medium.onnx"), tokens: join(base, "tokens.txt"), dataDir: join(base, "espeak-ng-data"),
  } } });
  return (line: string, path?: string) => {
    if (!line.trim() || line.length > 160) throw new Error("Expected a short line");
    const text = pronounce(line);
    const wave = voice.generate({ text, sid: 0, speed: 1 });
    if (!wave.samples.some(s => Math.abs(s) > 0.01)) throw new Error("No voice output");
    if (path && !api.writeWave(path, wave)) throw new Error("WAV write failed");
    return Math.round(1000 * wave.samples.length / wave.sampleRate);
  };
}

export function listener() {
  const base = join(home, "sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10");
  const weight = (part: string) => join(base, `${part}-epoch-75-avg-11-chunk-16-left-128${part === "decoder" ? "" : ".int8"}.onnx`);
  const api = native();
  const asr = new api.OnlineRecognizer({ modelConfig: {
    numThreads: 2, provider: "cpu", tokens: join(base, "tokens.txt"),
    transducer: { encoder: weight("encoder"), decoder: weight("decoder"), joiner: weight("joiner") },
  } });
  // Replay a trusted WAV in 80 ms packets. No microphone. EOF is explicit, not detected silence.
  return async (path: string, partial: (hypothesis: string) => void) => {
    const { samples, sampleRate } = api.readWave(path);
    if (sampleRate !== 16000 || !samples.length || samples.length > 16000 * 30) throw new Error("Expected 16 kHz, 0-30 seconds");
    const stream = asr.createStream();
    const start = performance.now();
    let last = "";
    function decode() {
      while (asr.isReady(stream)) asr.decode(stream);
      return asr.getResult(stream).text.trim();
    }
    for (let i = 0; i < samples.length; i += 1280) {
      const chunk = samples.slice(i, i + 1280);
      const wait = start + (i + chunk.length) / 16 - performance.now();
      if (wait > 0) await Bun.sleep(Math.ceil(wait));
      stream.acceptWaveform({ samples: chunk, sampleRate });
      const text = decode();
      if (text && text !== last) partial(text);
      last = text;
    }
    stream.acceptWaveform({ samples: new Float32Array(8000), sampleRate });
    stream.inputFinished();
    const text = decode();
    return { text, afterEofMs: Math.round(performance.now() - start - samples.length / 16) };
  };
}
