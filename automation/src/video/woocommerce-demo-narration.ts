import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const MAX_SPEECH_ATTEMPTS = 3;
const SPEECH_RATE = '160';
const SPEECH_TIMEOUT_MS = 120_000;

function missingFile(error: NodeJS.ErrnoException): undefined {
	if (error.code !== 'ENOENT') throw error;
	return undefined;
}

function narrationFailure(cause: unknown): string {
	if (!(cause instanceof Error)) return String(cause);
	if ('killed' in cause && cause.killed === true) {
		return `macOS speech synthesis timed out after ${SPEECH_TIMEOUT_MS / 1000} seconds.`;
	}
	if ('stderr' in cause && typeof cause.stderr === 'string' && cause.stderr.trim()) {
		return cause.stderr.trim();
	}
	return cause.message;
}

export async function probeNarrationDuration(filePath: string): Promise<number> {
	const { stdout } = await execFileAsync('ffprobe', [
		'-v', 'error',
		'-show_entries', 'format=duration',
		'-of', 'default=noprint_wrappers=1:nokey=1',
		filePath,
	]);
	const duration = Number(stdout.trim());
	if (!Number.isFinite(duration) || duration <= 0) {
		throw new Error(`ffprobe returned an invalid duration for ${filePath}.`);
	}
	return duration;
}

export async function prepareMacNarration(
	files: { text: string; voice: string },
	narration: string,
	voice: string,
): Promise<number> {
	const text = `${narration}\n`;
	const sourcePath = `${files.voice}.source`;
	const describeVoice = (audio: { size: number; mtimeMs: number }) =>
		JSON.stringify([voice, SPEECH_RATE, audio.size, audio.mtimeMs]);
	const previousText = await fs.readFile(files.text, 'utf8').catch(missingFile);
	if (previousText === text) {
		const [textFile, audioFile, source] = await Promise.all([
			fs.stat(files.text).catch(missingFile),
			fs.stat(files.voice).catch(missingFile),
			fs.readFile(sourcePath, 'utf8').catch(missingFile),
		]);
		if (textFile && audioFile?.isFile() && audioFile.mtimeMs >= textFile.mtimeMs &&
			(source === undefined || source === describeVoice(audioFile))) {
			const duration = await probeNarrationDuration(files.voice).catch(() => undefined);
			if (duration !== undefined) {
				// Older editions have the source text but no voice metadata.
				if (source === undefined) {
					await fs.writeFile(sourcePath, describeVoice(audioFile), { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
						if (error.code !== 'EEXIST') throw error;
					});
				}
				return duration;
			}
		}
	}

	const tempDir = await fs.mkdtemp(path.join(path.dirname(files.voice), '.narration-'));
	const tempText = path.join(tempDir, path.basename(files.text));
	const tempVoice = path.join(tempDir, path.basename(files.voice));
	const tempSource = path.join(tempDir, path.basename(sourcePath));
	try {
		await fs.writeFile(tempText, text, 'utf8');
		for (let attempt = 1; ; attempt += 1) {
			let duration: number;
			try {
				await execFileAsync('/usr/bin/say', [
					'-v', voice, '-r', SPEECH_RATE, '-f', tempText, '-o', tempVoice,
				], { timeout: SPEECH_TIMEOUT_MS });
				duration = await probeNarrationDuration(tempVoice);
			} catch (cause) {
				if (attempt === MAX_SPEECH_ATTEMPTS) {
					throw new Error(`Could not generate valid ${voice} narration for ${path.basename(files.voice)} after ${attempt} attempts. ${narrationFailure(cause)}`, { cause });
				}
				console.log(`Retrying narration for ${path.basename(files.voice)} (${attempt + 1}/${MAX_SPEECH_ATTEMPTS}).`);
				await fs.rm(tempVoice, { force: true });
				continue;
			}
			await fs.writeFile(tempSource, describeVoice(await fs.stat(tempVoice)), 'utf8');
			await fs.rename(tempText, files.text);
			await fs.rename(tempVoice, files.voice);
			await fs.rename(tempSource, sourcePath);
			return duration;
		}
	} finally {
		await fs.rm(tempDir, { recursive: true, force: true });
	}
}
