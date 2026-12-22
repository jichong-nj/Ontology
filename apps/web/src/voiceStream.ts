// AIP 语音输入客户端：从 DSH 的 dsh-voice-stream 插件移植。
// 这里只负责浏览器的采集、能量 VAD 分段、逐段转写和串行拼接；
// 识别仍由后端同一个本地 SenseVoice 模型完成。
export type VoiceMode = 'auto' | 'zh' | 'en' | 'yue' | 'ja' | 'ko';

export interface VoiceSegmentOptions {
  sampleRate?: number;
  preRollMs?: number;
  hangoverMs?: number;
  minSpeechMs?: number;
  maxSegmentMs?: number;
  onSegment?: (samples: Float32Array, meta: { forced: boolean }) => void;
}

export function rmsOf(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** 16 kHz 单声道 Float32 → PCM16 WAV；与 DSH 官方语音录入使用同一契约。 */
export function encodeWave(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i);
  };
  text(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

const CJK = /[\u2e80-\u9fff\u3000-\u303f\uf900-\ufaff\uff00-\uffef]/;
export function joinText(left: string, right: string): string {
  const a = String(left ?? '').trim();
  const b = String(right ?? '').trim();
  if (a === '') return b;
  if (b === '') return a;
  return CJK.test(a[a.length - 1]) || CJK.test(b[0]) ? a + b : `${a} ${b}`;
}

export function formatDuration(seconds: number): string {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  const minutes = Math.floor(value / 60);
  const rest = value % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

export class VoiceSegmenter {
  private readonly sampleRate: number;
  private readonly frameSamples: number;
  private readonly preRollSamples: number;
  private readonly hangoverSamples: number;
  private readonly minVoicedSamples: number;
  private readonly maxSegmentSamples: number;
  private readonly tailKeepSamples: number;
  private readonly onSegment: ((samples: Float32Array, meta: { forced: boolean }) => void) | null;

  private carry = new Float32Array(0);
  private preRoll: Float32Array[] = [];
  private preRollLength = 0;
  private inSpeech = false;
  private onset = 0;
  private segment: Float32Array[] = [];
  private segmentLength = 0;
  private voicedSamples = 0;
  private lastVoicedAt = 0;
  private silenceSamples = 0;
  private noiseFloor = 0.004;
  level = 0;

  constructor(options: VoiceSegmentOptions = {}) {
    const sampleRate = Number(options.sampleRate) > 0 ? Number(options.sampleRate) : 16000;
    this.sampleRate = sampleRate;
    this.frameSamples = Math.max(80, Math.round(sampleRate * 0.02));
    this.preRollSamples = Math.round((sampleRate * (options.preRollMs ?? 300)) / 1000);
    this.hangoverSamples = Math.round((sampleRate * (options.hangoverMs ?? 600)) / 1000);
    this.minVoicedSamples = Math.round((sampleRate * (options.minSpeechMs ?? 260)) / 1000);
    this.maxSegmentSamples = Math.round((sampleRate * (options.maxSegmentMs ?? 15000)) / 1000);
    this.tailKeepSamples = Math.round(sampleRate * 0.12);
    this.onSegment = typeof options.onSegment === 'function' ? options.onSegment : null;
    this.reset();
  }

  reset(): void {
    this.carry = new Float32Array(0);
    this.preRoll = [];
    this.preRollLength = 0;
    this.inSpeech = false;
    this.onset = 0;
    this.segment = [];
    this.segmentLength = 0;
    this.voicedSamples = 0;
    this.lastVoicedAt = 0;
    this.silenceSamples = 0;
    this.noiseFloor = 0.004;
    this.level = 0;
  }

  threshold(): number {
    const floor = Math.min(Math.max(this.noiseFloor, 0.003), 0.03);
    return Math.max(0.006, Math.min(0.06, floor * 2.2));
  }

  push(samples: Float32Array): void {
    if (!samples || samples.length === 0) return;
    const merged = new Float32Array(this.carry.length + samples.length);
    merged.set(this.carry, 0);
    merged.set(samples, this.carry.length);
    let offset = 0;
    while (merged.length - offset >= this.frameSamples) {
      this.consume(merged.subarray(offset, offset + this.frameSamples));
      offset += this.frameSamples;
    }
    this.carry = merged.slice(offset);
  }

  private consume(frame: Float32Array): void {
    const rms = rmsOf(frame);
    this.level = rms;
    const voiced = rms > this.threshold();
    if (voiced) this.noiseFloor = Math.max(0.002, this.noiseFloor * 0.999);
    else this.noiseFloor = Math.min(0.05, this.noiseFloor * 0.98 + rms * 0.02);
    if (!this.inSpeech) {
      this.preRoll.push(frame.slice());
      this.preRollLength += frame.length;
      while (this.preRollLength > this.preRollSamples && this.preRoll.length > 1) {
        this.preRollLength -= this.preRoll[0].length;
        this.preRoll.shift();
      }
      if (voiced) this.onset += 1;
      else this.onset = 0;
      if (this.onset >= 2) this.begin();
      return;
    }
    this.segment.push(frame.slice());
    this.segmentLength += frame.length;
    if (voiced) {
      this.voicedSamples += frame.length;
      this.lastVoicedAt = this.segmentLength;
      this.silenceSamples = 0;
    } else {
      this.silenceSamples += frame.length;
    }
    if (this.silenceSamples >= this.hangoverSamples) this.close(false);
    else if (this.segmentLength >= this.maxSegmentSamples) this.close(true);
  }

  private begin(): void {
    this.inSpeech = true;
    this.onset = 0;
    this.segment = this.preRoll;
    this.segmentLength = this.preRollLength;
    this.voicedSamples = 0;
    this.lastVoicedAt = 0;
    this.silenceSamples = 0;
    this.preRoll = [];
    this.preRollLength = 0;
  }

  private close(forced: boolean): void {
    const kept = Math.min(this.segmentLength, Math.max(0, this.lastVoicedAt) + this.tailKeepSamples);
    const samples = new Float32Array(kept);
    let offset = 0;
    for (const frame of this.segment) {
      if (offset >= kept) break;
      const take = Math.min(frame.length, kept - offset);
      samples.set(frame.subarray(0, take), offset);
      offset += take;
    }
    const voiced = this.voicedSamples;
    this.inSpeech = false;
    this.segment = [];
    this.segmentLength = 0;
    this.voicedSamples = 0;
    this.lastVoicedAt = 0;
    this.silenceSamples = 0;
    this.onset = 0;
    if (voiced >= this.minVoicedSamples && kept > 0 && this.onSegment !== null) this.onSegment(samples, { forced });
  }

  flush(): void {
    if (this.inSpeech) this.close(true);
    this.carry = new Float32Array(0);
    this.preRoll = [];
    this.preRollLength = 0;
    this.onset = 0;
  }
}

function micError(kind: string): Error & { kind: string } {
  const error = new Error(kind) as Error & { kind: string };
  error.kind = kind;
  return error;
}

function mapMicError(error: unknown): Error & { kind: string } {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return micError('permission');
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') return micError('missing');
  }
  return micError('unavailable');
}

/** 一次录音的浏览器资源（麦克风 + AudioContext + 采集节点）。 */
class VoiceCapture {
  onSamples: ((samples: Float32Array) => void) | null = null;
  sampleRate = 16000;
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private mute: GainNode | null = null;
  private disposed = false;

  constructor(private readonly onLevel: (value: number) => void, private readonly onFailure: (error: unknown) => void) {}

  async start(): Promise<void> {
    if (typeof navigator === 'undefined' || navigator?.mediaDevices?.getUserMedia === undefined) throw micError('unavailable');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        video: false,
      });
    } catch (error) {
      throw mapMicError(error);
    }
    if (this.disposed) {
      stream.getTracks().forEach((track) => track.stop());
      throw micError('unavailable');
    }
    this.stream = stream;
    let context: AudioContext;
    try {
      context = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' });
    } catch {
      context = new AudioContext();
    }
    if (context.state === 'suspended') await context.resume();
    this.context = context;
    this.sampleRate = context.sampleRate;
    this.source = context.createMediaStreamSource(stream);
    this.processor = context.createScriptProcessor(2048, 1, 1);
    this.processor.onaudioprocess = (event: AudioProcessingEvent) => {
      if (this.disposed) return;
      const input = event.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);
      this.onLevel(rmsOf(copy));
      this.onSamples?.(copy);
    };
    this.mute = context.createGain();
    this.mute.gain.value = 0;
    this.source.connect(this.processor);
    this.processor.connect(this.mute);
    this.mute.connect(context.destination);
    stream.getTracks().forEach((track) => {
      track.addEventListener('ended', () => {
        if (!this.disposed) this.onFailure(micError('interrupted'));
      });
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try { this.stream?.getTracks?.().forEach((track) => track.stop()); } catch { /* ignore */ }
    try { this.processor?.disconnect?.(); this.source?.disconnect?.(); this.mute?.disconnect?.(); } catch { /* ignore */ }
    const context = this.context;
    this.context = null;
    this.stream = null;
    this.processor = null;
    this.source = null;
    this.mute = null;
    if (context !== null) void context.close?.().catch?.(() => undefined);
  }
}

export interface VoiceSessionOptions {
  language: string;
  transcribe: (audioBase64: string, language: string) => Promise<{ text: string }>;
  onText?: (part: string) => void;
  onLevel?: (level: number) => void;
  onFailure?: (error: unknown) => void;
}

async function toSixteenK(samples: Float32Array, sampleRate: number): Promise<Float32Array> {
  if (sampleRate === 16000) return samples;
  try {
    const target = Math.max(1, Math.round((samples.length * 16000) / sampleRate));
    const offline = new OfflineAudioContext(1, target, 16000);
    const buffer = offline.createBuffer(1, samples.length, sampleRate);
    buffer.getChannelData(0).set(samples);
    const source = offline.createBufferSource();
    source.buffer = buffer;
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0);
  } catch {
    return samples;
  }
}

export interface VoiceSession {
  readonly text: string;
  start(): Promise<void>;
  stop(): Promise<string>;
  dispose(): void;
}

/** 一次录音会话：采集 → 能量 VAD 切句 → 逐句串行转写 → 拼接文本。 */
export function createVoiceSession(options: VoiceSessionOptions): VoiceSession {
  const abort = new AbortController();
  let capture: VoiceCapture | null = null;
  let segmenter: VoiceSegmenter | null = null;
  let chain = Promise.resolve();
  let failure: unknown = null;
  let text = '';
  let stopping = false;
  let finished = false;

  const enqueue = (samples: Float32Array, sampleRate: number) => {
    if (finished || abort.signal.aborted) return;
    chain = chain.then(async () => {
      if (abort.signal.aborted || failure !== null) return;
      const pcm = await toSixteenK(samples, sampleRate);
      const audioBase64 = bytesToBase64(encodeWave(pcm));
      const result = await options.transcribe(audioBase64, options.language);
      if (abort.signal.aborted) return;
      const part = typeof result?.text === 'string' ? result.text.trim() : '';
      if (part !== '') {
        text = joinText(text, part);
        options.onText?.(part);
      }
    }).catch((error) => {
      if (abort.signal.aborted) return;
      failure = error;
      options.onFailure?.(error);
    });
  };

  const fail = (error: unknown) => {
    if (abort.signal.aborted || failure !== null) return;
    failure = error;
    options.onFailure?.(error);
  };

  return {
    get text() { return text; },
    async start() {
      capture = new VoiceCapture(options.onLevel ?? (() => undefined), fail);
      await capture.start();
      const sampleRate = capture.sampleRate;
      segmenter = new VoiceSegmenter({ sampleRate, onSegment: (samples) => enqueue(samples, sampleRate) });
      capture.onSamples = (samples) => segmenter?.push(samples);
    },
    async stop() {
      if (stopping) return text;
      stopping = true;
      try { capture?.dispose(); } catch { /* ignore */ }
      try { segmenter?.flush(); } catch { /* ignore */ }
      await chain;
      finished = true;
      if (abort.signal.aborted) throw micError('cancelled');
      if (failure !== null) throw failure;
      return text;
    },
    dispose() {
      finished = true;
      abort.abort();
      try { capture?.dispose(); } catch { /* ignore */ }
      capture = null;
      segmenter = null;
    },
  };
}

export function micErrorText(error: unknown): string {
  const kind = (error as { kind?: string } | null)?.kind ?? '';
  if (kind === 'permission') return '麦克风权限被拒绝';
  if (kind === 'missing') return '没有找到可用的麦克风';
  if (kind === 'interrupted') return '麦克风被中断';
  if (kind === 'empty') return '没有采集到音频';
  if (kind === 'cancelled') return '已取消';
  return '当前浏览器不支持麦克风采集';
}
