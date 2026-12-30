import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  VIDEO_FINAL_CRF,
  VIDEO_FINAL_PRESET,
  VIDEO_FINAL_TUNE,
  VIDEO_OUTPUT_FPS,
  VIDEO_OUTPUT_HEIGHT,
  VIDEO_OUTPUT_WIDTH,
} from './video-quality.js';

const execFileAsync = promisify(execFile);

export const VIDEO_MASTER_MAXRATE = '45M';
export const VIDEO_MASTER_BUFSIZE = '70M';

export const VIDEO_MASTER_ENCODE_ARGS = [
  '-c:v', 'libx264', '-preset', VIDEO_FINAL_PRESET, '-tune', VIDEO_FINAL_TUNE,
  '-crf', String(VIDEO_FINAL_CRF), '-maxrate', VIDEO_MASTER_MAXRATE, '-bufsize', VIDEO_MASTER_BUFSIZE,
  '-profile:v', 'high', '-level:v', '5.2', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart',
] as const;

type MasterVideoStream = {
  width?: number;
  height?: number;
  r_frame_rate?: string;
  codec_name?: string;
  bit_rate?: string;
};

type MasterProbe = {
  streams?: MasterVideoStream[];
  format?: { duration?: string; size?: string; bit_rate?: string };
};

export async function assembleVideoMaster(options: {
  scenePaths: readonly string[];
  captionsPath: string;
  masterPath: string;
  workDirectory: string;
  title: string;
  language: string;
  captionTitle: string;
}) {
  const concatPath = path.join(options.workDirectory, 'concat.txt');
  const joinedPath = path.join(options.workDirectory, 'joined.mp4');
  const concatList = options.scenePaths.map((filename) => `file '${filename.replaceAll("'", "'\\''")}'`);
  await fs.writeFile(concatPath, `${concatList.join('\n')}\n`, 'utf8');
  await execFileAsync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'concat', '-safe', '0', '-i', concatPath,
    '-c', 'copy', '-movflags', '+faststart', joinedPath,
  ]);
  await execFileAsync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', joinedPath, '-i', options.captionsPath,
    '-map', '0:v:0', '-map', '0:a:0', '-map', '1:0',
    '-c:v', 'copy', '-c:a', 'copy', '-c:s', 'mov_text',
    '-metadata', `title=${options.title}`,
    '-metadata:s:a:0', `language=${options.language}`,
    '-metadata:s:s:0', `language=${options.language}`,
    '-metadata:s:s:0', `title=${options.captionTitle}`,
    '-movflags', '+faststart', options.masterPath,
  ]);
  const { stdout } = await execFileAsync('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'format=duration,size,bit_rate:stream=width,height,r_frame_rate,codec_name,bit_rate',
    '-of', 'json', options.masterPath,
  ]);
  const probe = JSON.parse(stdout) as MasterProbe;
  const stream = probe.streams?.[0];
  if (stream?.width !== VIDEO_OUTPUT_WIDTH || stream.height !== VIDEO_OUTPUT_HEIGHT ||
      stream.r_frame_rate !== `${VIDEO_OUTPUT_FPS}/1` || stream.codec_name !== 'h264') {
    throw new Error(`Final video failed its 4K profile check: ${stdout}`);
  }
  await Promise.all([fs.rm(concatPath, { force: true }), fs.rm(joinedPath, { force: true })]);
  return { stream, format: probe.format };
}
