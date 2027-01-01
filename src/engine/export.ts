import { BufferTarget, CanvasSource, MovOutputFormat, Mp4OutputFormat, Output, WebMOutputFormat, canEncodeVideo, type VideoCodec } from 'mediabunny';
import type { Look } from '../types';
import { frameSize, type TripRenderer } from './renderer';

export type FileType = 'mp4' | 'mov' | 'webm' | 'gif';
export interface ExportOptions { type: FileType; short: number; fps: number }
export const FILE_TYPES: Record<FileType, { label: string; note: string; codecs: VideoCodec[] }> = {
  mp4: { label: 'MP4', note: 'Plays everywhere', codecs: ['avc', 'hevc'] },
  mov: { label: 'MOV', note: 'For Final Cut, iMovie', codecs: ['avc', 'hevc'] },
  webm: { label: 'WebM', note: 'For websites', codecs: ['vp9', 'av1', 'vp8'] },
  gif: { label: 'GIF', note: 'Silent loop, 480p', codecs: [] },
};

/** Renders every frame in order, waiting for map imagery, so no frame is ever blurry or dropped. */
export async function exportTrip(r: TripRenderer, look: Look, o: ExportOptions, progress: (done: number) => void, signal: AbortSignal): Promise<Blob> {
  const duration = r.scene?.timeline.duration ?? 0;
  if (!duration) throw new Error('Add at least one place first.');
  const gif = o.type === 'gif', fps = gif ? 15 : o.fps;
  const [W, H] = frameSize(look.aspect, gif ? 480 : o.short), frames = Math.ceil(duration * fps);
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
    return new Blob([enc.bytes() as BlobPart], { type: 'image/gif' });
  }

  const bitrate = Math.round(Math.min(60e6, 12e6 * Math.pow((W * H) / (1920 * 1080), 0.85) * (fps / 30) ** 0.6));
  let codec: VideoCodec | undefined;
  for (const c of FILE_TYPES[o.type].codecs) if (await canEncodeVideo(c, { width: W, height: H, bitrate })) { codec = c; break; }
  if (!codec) throw new Error(`This browser cannot make ${FILE_TYPES[o.type].label} video at ${W}×${H}. Try another file type, a smaller size, or Chrome or Edge.`);
  const target = new BufferTarget();
  const output = new Output({ format: o.type === 'webm' ? new WebMOutputFormat() : o.type === 'mov' ? new MovOutputFormat() : new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  const source = new CanvasSource(r.canvas, { codec, bitrate, keyFrameInterval: 2 });
  output.addVideoTrack(source, { frameRate: fps });
  await output.start();
  try {
    for (let i = 0; i < frames; i++) { await draw(i); await source.add(i / fps, 1 / fps); }
    await output.finalize();
  } catch (err) {
    await output.cancel().catch(() => {});
    throw err;
  }
  return new Blob([target.buffer!], { type: await output.getMimeType().catch(() => `video/${o.type}`) });
}

/** Lets the page repaint. Unlike requestAnimationFrame this keeps running in a background tab. */
const breathe = () => new Promise<void>((done) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); done(); }; c.port2.postMessage(0); });
