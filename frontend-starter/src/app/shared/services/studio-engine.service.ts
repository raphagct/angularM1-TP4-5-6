import { Injectable } from '@angular/core';
import { Clip, STUDIO_SAMPLE_RATE, Take, clipEnd, concatSamples } from '../utils/studio';

/**
 * Runs in the audio thread: copies the microphone samples while recording
 * and sends them by blocks, with the context frame of their first sample.
 * The frame is what lets the take be placed exactly on the timeline.
 */
const RECORDER_WORKLET = `
class StudioRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.buffer = new Float32Array(4096);
    this.length = 0;
    this.frame = 0;
    this.port.onmessage = (event) => {
      if (event.data === 'start') {
        this.recording = true;
        this.length = 0;
      } else if (event.data === 'stop') {
        this.flush();
        this.recording = false;
        this.port.postMessage({ done: true });
      }
    };
  }
  flush() {
    if (this.length) this.port.postMessage({ frame: this.frame, samples: this.buffer.slice(0, this.length) });
    this.length = 0;
  }
  process(inputs) {
    if (!this.recording) return true;
    const channel = inputs[0] && inputs[0][0];
    const size = channel ? channel.length : 128;
    if (this.length === 0) this.frame = currentFrame;
    // No input yet (device starting): silence keeps the timing right.
    if (channel) this.buffer.set(channel, this.length);
    else this.buffer.fill(0, this.length, this.length + size);
    this.length += size;
    if (this.length + 128 > this.buffer.length) this.flush();
    return true;
  }
}
registerProcessor('studio-recorder', StudioRecorder);
`;

export interface Recording {
  samples: Float32Array;
  /** Context time of the first sample. */
  firstSampleTime: number;
}

/**
 * Plays the instrumental and the clips together and records the
 * microphone, all on the same AudioContext clock so recordings line up.
 * Provided by the studio page: one engine per visit.
 */
@Injectable()
export class StudioEngine {
  private context: AudioContext | null = null;
  private instrumentalGain: GainNode | null = null;
  private voiceGain: GainNode | null = null;
  private sources: AudioBufferSourceNode[] = [];
  private startedAt = 0;
  private startPosition = 0;
  private playing = false;

  private stream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private recorder: AudioWorkletNode | null = null;
  private workletReady: Promise<void> | null = null;
  private chunks: { frame: number; samples: Float32Array }[] = [];
  private stopped: (() => void) | null = null;
  private levelData: Float32Array<ArrayBuffer> | null = null;

  private readonly buffers = new WeakMap<Take, AudioBuffer>();

  /** Loudest sample of each block received while recording, for the live waveform. */
  livePeaks: number[] = [];

  get sampleRate(): number {
    return this.ensureContext().sampleRate;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get micOpen(): boolean {
    return this.stream !== null;
  }

  /**
   * Time between the music leaving the page and the voice coming back
   * (output + input latency), taken off each recording.
   */
  get latency(): number {
    const context = this.ensureContext();
    const input = this.stream?.getAudioTracks()[0]?.getSettings() as MediaTrackSettings & { latency?: number };
    return (context.baseLatency ?? 0) + (context.outputLatency ?? 0) + (input?.latency ?? 0);
  }

  /** Must be called from a click: browsers only start audio after a user gesture. */
  async resume(): Promise<void> {
    const context = this.ensureContext();
    if (context.state === 'suspended') await context.resume();
  }

  async decode(blob: Blob): Promise<AudioBuffer> {
    return this.ensureContext().decodeAudioData(await blob.arrayBuffer());
  }

  setVolumes(instrumental: number, voice: number): void {
    this.ensureContext();
    this.instrumentalGain!.gain.value = instrumental;
    this.voiceGain!.gain.value = voice;
  }

  /**
   * Plays from `position` (seconds on the timeline). Returns the context
   * time at which that position is heard.
   */
  play(position: number, instrumental: AudioBuffer | null, clips: readonly Clip[], takes: ReadonlyMap<string, Take>): number {
    const context = this.ensureContext();
    this.stopSources();
    // A short delay lets every source start on the same frame.
    const at = context.currentTime + 0.05;

    if (instrumental && position < instrumental.duration) {
      this.schedule(instrumental, this.instrumentalGain!, at, position, instrumental.duration - position);
    }
    for (const clip of clips) {
      const take = takes.get(clip.takeId);
      if (!take || clipEnd(clip) <= position) continue;
      const buffer = this.bufferFor(take);
      if (clip.start >= position) {
        this.schedule(buffer, this.voiceGain!, at + clip.start - position, clip.offset, clip.duration);
      } else {
        const skipped = position - clip.start;
        this.schedule(buffer, this.voiceGain!, at, clip.offset + skipped, clip.duration - skipped);
      }
    }

    this.startedAt = at;
    this.startPosition = position;
    this.playing = true;
    return at;
  }

  stop(): void {
    this.stopSources();
    this.playing = false;
  }

  /** Current position on the timeline while playing. */
  position(): number {
    if (!this.playing || !this.context) return this.startPosition;
    return this.startPosition + Math.max(0, this.context.currentTime - this.startedAt);
  }

  /**
   * Asks for the microphone. Without headphones, echo cancellation keeps
   * the instrumental out of the recording, at some cost in voice quality.
   */
  async openMic(echoCancellation: boolean): Promise<void> {
    const context = this.ensureContext();
    this.closeMic();
    this.workletReady ??= this.loadWorklet(context);
    const [stream] = await Promise.all([
      navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
      }),
      this.workletReady,
    ]);
    this.stream = stream;
    this.micSource = context.createMediaStreamSource(stream);
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 1024;
    this.recorder = new AudioWorkletNode(context, 'studio-recorder', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
    this.recorder.port.onmessage = (event: MessageEvent) => this.onRecorderMessage(event.data);
    // The recorder must reach the destination to be processed; the gain keeps it silent.
    const mute = context.createGain();
    mute.gain.value = 0;
    this.micSource.connect(this.analyser);
    this.micSource.connect(this.recorder).connect(mute).connect(context.destination);
  }

  closeMic(): void {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.micSource?.disconnect();
    this.recorder?.disconnect();
    this.stream = null;
    this.micSource = null;
    this.analyser = null;
    this.recorder = null;
  }

  /** Microphone level from 0 to 1 (peak of the last few milliseconds). */
  inputLevel(): number {
    if (!this.analyser) return 0;
    this.levelData ??= new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(this.levelData);
    let peak = 0;
    for (const sample of this.levelData) peak = Math.max(peak, Math.abs(sample));
    return Math.min(1, peak);
  }

  startRecording(): void {
    if (!this.recorder) throw new Error('Microphone closed');
    this.chunks = [];
    this.livePeaks = [];
    this.recorder.port.postMessage('start');
  }

  /** Stops recording once the audio thread has sent its last samples. */
  stopRecording(): Promise<Recording> {
    const recorder = this.recorder;
    return new Promise<void>((resolve) => {
      if (!recorder) return resolve();
      const timeout = setTimeout(resolve, 1000);
      this.stopped = () => {
        clearTimeout(timeout);
        resolve();
      };
      recorder.port.postMessage('stop');
    }).then(() => {
      this.stopped = null;
      const chunks = this.chunks;
      this.chunks = [];
      return {
        samples: concatSamples(chunks.map((chunk) => chunk.samples)),
        firstSampleTime: chunks.length ? chunks[0].frame / this.sampleRate : this.startedAt,
      };
    });
  }

  dispose(): void {
    this.stop();
    this.closeMic();
    void this.context?.close();
    this.context = null;
  }

  private onRecorderMessage(data: { done?: boolean; frame?: number; samples?: Float32Array }): void {
    if (data.done) {
      this.stopped?.();
      return;
    }
    if (!data.samples) return;
    this.chunks.push({ frame: data.frame ?? 0, samples: data.samples });
    let peak = 0;
    for (const sample of data.samples) peak = Math.max(peak, Math.abs(sample));
    this.livePeaks.push(Math.min(1, peak));
  }

  private async loadWorklet(context: AudioContext): Promise<void> {
    const url = URL.createObjectURL(new Blob([RECORDER_WORKLET], { type: 'application/javascript' }));
    try {
      await context.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  private schedule(buffer: AudioBuffer, output: AudioNode, when: number, offset: number, duration: number): void {
    if (duration <= 0) return;
    const source = this.ensureContext().createBufferSource();
    source.buffer = buffer;
    source.connect(output);
    source.start(when, offset, duration);
    this.sources.push(source);
  }

  private stopSources(): void {
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        // Already ended.
      }
      source.disconnect();
    }
    this.sources = [];
  }

  private bufferFor(take: Take): AudioBuffer {
    let buffer = this.buffers.get(take);
    if (!buffer) {
      const context = this.ensureContext();
      buffer = context.createBuffer(take.channels.length, take.channels[0].length, take.sampleRate);
      take.channels.forEach((channel, i) => buffer!.copyToChannel(channel as Float32Array<ArrayBuffer>, i));
      this.buffers.set(take, buffer);
    }
    return buffer;
  }

  private ensureContext(): AudioContext {
    if (!this.context) {
      this.context = new AudioContext({ sampleRate: STUDIO_SAMPLE_RATE, latencyHint: 'interactive' });
      this.instrumentalGain = this.context.createGain();
      this.voiceGain = this.context.createGain();
      this.instrumentalGain.connect(this.context.destination);
      this.voiceGain.connect(this.context.destination);
    }
    return this.context;
  }
}
