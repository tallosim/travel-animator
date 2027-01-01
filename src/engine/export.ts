import { BufferTarget, CanvasSource, MovOutputFormat, Mp4OutputFormat, Output, WebMOutputFormat, canEncodeVideo, type VideoCodec } from 'mediabunny';
import type { Look } from '../types';
import { frameSize, type TripRenderer } from './renderer';

export type FileType = 'mp4' | 'mov' | 'webm' | 'gif';
export interface ExportOptions { type: FileType; short: number; fps: number; /** Longest part in seconds; 0 keeps the video in one piece. */ split: number }
export const GIF_FPS = 15;
export const FILE_TYPES: Record<FileType, { label: string; note: string; codecs: VideoCodec[] }> = {
  mp4: { label: 'MP4', note: 'Plays everywhere', codecs: ['avc', 'hevc'] },
  mov: { label: 'MOV', note: 'For Final Cut, iMovie', codecs: ['avc', 'hevc'] },
  webm: { label: 'WebM', note: 'For websites', codecs: ['vp9', 'av1', 'vp8'] },
  gif: { label: 'GIF', note: 'Silent loop, 480p', codecs: [] },
};

/**
 * First frame of every part, followed by the total. The parts are equally long and at most `split`
 * seconds, so that the last one is never a leftover of a moment.
 */
export function cuts(duration: number, { type, fps, split }: Pick<ExportOptions, 'type' | 'fps' | 'split'>): number[] {
  const frames = Math.ceil(duration * (type === 'gif' ? GIF_FPS : fps)), parts = split && type !== 'gif' ? Math.max(1, Math.ceil(frames / (split * fps))) : 1;
  return Array.from({ length: parts + 1 }, (_, i) => Math.round((i * frames) / parts));
}

/**
 * Renders every frame in order, waiting for map imagery, so no frame is ever blurry or dropped.
 * Hands over each part as soon as it is finished.
 */
export async function exportTrip(r: TripRenderer, look: Look, o: ExportOptions, progress: (done: number) => void, finished: (part: Blob) => void, signal: AbortSignal): Promise<void> {
  const duration = r.scene?.timeline.duration ?? 0;
  if (!duration) throw new Error('Add at least one place first.');
  const gif = o.type === 'gif', fps = gif ? GIF_FPS : o.fps;
  const [W, H] = frameSize(look.aspect, gif ? 480 : o.short), at = cuts(duration, o), frames = at[at.length - 1];
  r.setSize(W, H);

  const draw = async (i: number) => {
    signal.throwIfAborted();
    for (let tries = 0; tries < 12; tries++) {
      const missing = r.render(i / fps);
      if (!missing.length) break;
      await Promise.all(missing);
    }
    if (i % 4 === 0) { progress(i / frames); await breathe(); }
  };

  if (gif) {
    const { GIFEncoder, quantize, applyPalette } = await import('gifenc');
    const enc = GIFEncoder(), ctx = r.canvas.getContext('2d')!;
    for (let i = 0; i < frames; i++) {
      await draw(i);
      const { data } = ctx.getImageData(0, 0, W, H), palette = quantize(data, 256);
      enc.writeFrame(applyPalette(data, palette), W, H, { palette, delay: 1000 / fps });
    }
    enc.finish();
    finished(new Blob([enc.bytes() as BlobPart], { type: 'image/gif' }));
    return;
  }

  const bitrate = Math.round(Math.min(60e6, 12e6 * Math.pow((W * H) / (1920 * 1080), 0.85) * (fps / 30) ** 0.6));
  let codec: VideoCodec | undefined;
  for (const c of FILE_TYPES[o.type].codecs) if (await canEncodeVideo(c, { width: W, height: H, bitrate })) { codec = c; break; }
  if (!codec) throw new Error(`This browser cannot make ${FILE_TYPES[o.type].label} video at ${W}×${H}. Try another file type, a smaller size, or Chrome or Edge.`);
  for (let part = 0; part + 1 < at.length; part++) {
    const target = new BufferTarget();
    const output = new Output({ format: o.type === 'webm' ? new WebMOutputFormat() : o.type === 'mov' ? new MovOutputFormat() : new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
    const source = new CanvasSource(r.canvas, { codec, bitrate, keyFrameInterval: 2 });
    output.addVideoTrack(source, { frameRate: fps });
    await output.start();
    try {
      // Every part is a video of its own, so its time starts at 0 again.
      for (let i = at[part]; i < at[part + 1]; i++) { await draw(i); await source.add((i - at[part]) / fps, 1 / fps); }
      await output.finalize();
    } catch (err) {
      await output.cancel().catch(() => {});
      throw err;
    }
    finished(new Blob([target.buffer!], { type: await output.getMimeType().catch(() => `video/${o.type}`) }));
  }
}

/** Lets the page repaint. Unlike requestAnimationFrame this keeps running in a background tab. */
const breathe = () => new Promise<void>((done) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); done(); }; c.port2.postMessage(0); });
