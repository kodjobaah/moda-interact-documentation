import path from 'node:path';
import type { Locator, Page } from 'playwright';
import { VIDEO_OUTPUT_FPS } from './video-quality.js';

export type StudioViewportFrame = { file: string; frames: number };

export function readingHoldFrames(text: string, language: string) {
  const words = [...new Intl.Segmenter(language, { granularity: 'word' }).segment(text)]
    .filter(({ isWordLike }) => isWordLike).length;
  return Math.ceil(Math.max(5, 1.2 + words * 60 / 145) * VIDEO_OUTPUT_FPS);
}

export function studioScrollOffsets(from: number[], to: number[]) {
  const distance = Math.max(...from.map((top, index) => Math.abs(top - to[index]!)), 0);
  if (distance < 2) return [];
  const steps = Math.ceil(Math.min(1, 0.48 + distance / 1600) * VIDEO_OUTPUT_FPS);
  return Array.from({ length: steps }, (_, index) => {
    const progress = (index + 1) / steps;
    const eased = progress * progress * (3 - 2 * progress);
    return from.map((top, axis) => Math.round(top + (to[axis]! - top) * eased));
  });
}

function anchorScroll(element: HTMLElement | SVGElement, offsets: number[] | null) {
  const containers: Element[] = [];
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent !== document.scrollingElement &&
        /^(auto|scroll)$/.test(getComputedStyle(parent).overflowY) &&
        parent.scrollHeight > parent.clientHeight) {
      containers.push(parent);
    }
  }
  if (document.scrollingElement) containers.push(document.scrollingElement);
  const from = containers.map((container) => container.scrollTop);
  if (offsets) {
    containers.forEach((container, index) => container.scrollTo({
      top: offsets[index] ?? container.scrollTop, behavior: 'instant',
    }));
    return { from, to: offsets };
  }
  element.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
  const to = containers.map((container) => container.scrollTop);
  containers.forEach((container, index) => container.scrollTo({ top: from[index]!, behavior: 'instant' }));
  return { from, to };
}

export function createStudioViewportRecorder(page: Page, workDirectory: string) {
  let index = 0;
  async function save(shots: StudioViewportFrame[], frames: number) {
    const file = path.join(workDirectory, `studio-view-${++index}.png`);
    await page.screenshot({ path: file, animations: 'disabled' });
    shots.push({ file, frames });
  }
  return async (shots: StudioViewportFrame[], target?: Locator, frames = 2 * VIDEO_OUTPUT_FPS) => {
    if (target) {
      await target.waitFor({ state: 'visible' });
      const geometry = await target.evaluate(anchorScroll, null);
      const offsets = studioScrollOffsets(geometry.from, geometry.to);
      for (const [step, position] of offsets.entries()) {
        await target.evaluate(anchorScroll, position);
        if (step < offsets.length - 1) await save(shots, 1);
      }
    }
    await save(shots, frames);
  };
}
