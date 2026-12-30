import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { chromium, errors, type BrowserContext, type Page } from 'playwright';
import { CHROME_PROFILE_AUTH_ARGS, saveProfileStorageState } from '../auth/common.js';
import { DOCUMENTATION_LOCALES, parseLocale } from '../locales.js';
import { resolveRepositoryPath } from '../paths.js';
import {
  captureShopifyMerchant, captureShopifyScreens, captureStudio, captureWooCouponScene, captureWooMerchant,
  isShopifyCaptureSessionError, openRecordingLogin, openShopifyRecordingWindow, restoreShopifyRecordingLanguage, StudioPreviewQuotaError,
  ShopifyAdminLoadingError, ShopifyRecordingLocaleError, ShopifyRecoverySettingsError, shopifyRecoverySettingsUrl,
  verifyShopifyRecordingLocale, verifyStudioRecordingShop,
  verifyWooCouponCatalogue, verifyWooRecordingLogin,
  withShopifyRecordingLanguage, WooRecordingLoginError,
} from './targeted-outreach-capture.js';
import { demoStores, loadWooCouponScene, targetedOutreachPlan, wooCouponSceneDirectory, type DemoPlatform, type OutreachPlan } from './targeted-outreach-config.js';
import { captureStudioConversation, conversationRecordingPlan, hasConversationScript } from './targeted-outreach-conversation.js';
import type { StudioViewportFrame } from './targeted-outreach-viewport.js';
import { ShopifyAccountPreferencesError, shopifyBrowserLocale, ShopifyPreferenceRestoreError } from './shopify-editor-language.js';
import {
  createShopifyLocaleProfile, createShopifyRecordingAccount, openSavedShopifyLocaleProfile, openShopifyLocaleProfile, openShopifyRecordingProfile, openShopifyRecordingSession,
  savedShopifyLocaleProfilePath, saveShopifyLocaleProfile, shopifyProfile, type ShopifyRecordingAccountOpener, type ShopifyRecordingSession,
} from './targeted-outreach-shopify-session.js';
import { prepareMacNarration } from './woocommerce-demo-narration.js';
import { resolveWooDemoProduct, type DemoProduct } from './woocommerce-demo-product.js';
import { assembleVideoMaster } from './video-master.js';
import {
  VIDEO_CAPTURE_CSS_HEIGHT, VIDEO_CAPTURE_CSS_WIDTH, VIDEO_CAPTURE_DEVICE_SCALE_FACTOR,
  VIDEO_OUTPUT_FPS, assertVideoQualityProfile,
} from './video-quality.js';

const run = promisify(execFile);
const output = resolveRepositoryPath('artifacts/videos/targeted-outreach');
const profile = resolveRepositoryPath('playwright/.auth/targeted-outreach-chrome');
const wooStatePath = resolveRepositoryPath('playwright/.auth/targeted-outreach-woocommerce.json');
const wooDemoStatePath = resolveRepositoryPath(process.env.WOO_STORAGE_STATE_PATH?.trim() || 'playwright/.auth/woocommerce.json');
const captureSurface = {
  viewport: { width: VIDEO_CAPTURE_CSS_WIDTH, height: VIDEO_CAPTURE_CSS_HEIGHT },
  deviceScaleFactor: VIDEO_CAPTURE_DEVICE_SCALE_FACTOR,
};

function options() {
  const { values } = parseArgs({ options: {
    all: { type: 'boolean' }, plan: { type: 'boolean' }, auth: { type: 'boolean' },
    studio: { type: 'boolean' },
    headless: { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    'refresh-shopify-profiles': { type: 'boolean', default: false },
    'reuse-shopify-window': { type: 'boolean', default: false },
    locale: { type: 'string' }, platform: { type: 'string' },
    'coupon-scenes': { type: 'boolean' },
    'verify-coupons': { type: 'boolean' },
    conversation: { type: 'boolean' }, 'studio-environment': { type: 'string' },
    'restore-shopify-locale': { type: 'string' },
  } });
  const restoreLocale = values['restore-shopify-locale'];
  const shopifyWindowFlag = values['reuse-shopify-window'] ? '--reuse-shopify-window'
    : values['refresh-shopify-profiles'] ? '--refresh-shopify-profiles' : undefined;
  if (values['studio-environment'] !== undefined && !values.conversation) {
    throw new Error('Use --studio-environment with --conversation.');
  }
  if (values.conversation && (shopifyWindowFlag || values.auth || values.studio ||
      values['coupon-scenes'] || values['verify-coupons'] || restoreLocale !== undefined)) {
    throw new Error('Use --conversation to record through Commerce Studio. Authenticate separately with --auth --studio.');
  }
  if (shopifyWindowFlag && (values.auth || values.plan || values.platform === 'woocommerce' ||
      values['coupon-scenes'] || values['verify-coupons'] || restoreLocale !== undefined)) {
    throw new Error(`Use ${shopifyWindowFlag} with a Shopify recording command.`);
  }
  if (shopifyWindowFlag === '--refresh-shopify-profiles' && !process.stdin.isTTY) {
    throw new Error(`Run ${shopifyWindowFlag} in an interactive terminal so you can sign in if Chrome opens.`);
  }
  if (values.force && (values.auth || values.plan || values['coupon-scenes'] || values['verify-coupons'] || restoreLocale !== undefined)) {
    throw new Error('Use --force with a demo recording command.');
  }
  if (restoreLocale !== undefined) {
    if (values.all || values.plan || values.auth || values.locale || values.platform || values.studio || values['coupon-scenes'] || values['verify-coupons']) {
      throw new Error('Run --restore-shopify-locale on its own, for example --restore-shopify-locale en.');
    }
    return { values, plans: [targetedOutreachPlan('shopify', parseLocale(restoreLocale))] };
  }
  if (values.all && values.locale) throw new Error('Use either --all or --locale, for example --locale de.');
  if (values.auth && (values.all || values.plan)) throw new Error('Run --auth separately.');
  if (values.auth && values.headless) throw new Error('Run --auth in Chrome before starting a headless recording.');
  if (values.studio && !values.auth) throw new Error('Use --auth --studio to check only Commerce Studio.');
  const platforms = Object.keys(demoStores) as DemoPlatform[];
  const platform = values.platform as DemoPlatform | undefined;
  if (platform && !platforms.includes(platform)) throw new Error('Use --platform shopify or --platform woocommerce.');
  if (values['coupon-scenes'] && (platform !== 'woocommerce' || values.auth || values.studio)) {
    throw new Error('Run --coupon-scenes with --platform woocommerce, separately from sign-in.');
  }
  if (values['verify-coupons'] && (platform !== 'woocommerce' || values.auth || values.plan || values['coupon-scenes'])) {
    throw new Error('Run --verify-coupons with --platform woocommerce, separately from sign-in and recording.');
  }
  const locales = values.all ? DOCUMENTATION_LOCALES : [parseLocale(values.locale ?? 'de')];
  return { values, plans: locales.flatMap((locale) =>
    (platform ? [platform] : platforms).map((item) => targetedOutreachPlan(item, locale))) };
}

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

async function frame(page: Page, plan: OutreachPlan, title: string, images: Buffer[], target: string, basketTotal?: string) {
  const accent = images.length ? '' : `<p class="market">${escapeHtml(plan.market)}</p>`;
  const pictures = images.map((buffer) => `<img src="data:image/png;base64,${buffer.toString('base64')}" alt="">`).join('');
  await page.setContent(`<!doctype html><html lang="${plan.locale}"><head><meta charset="utf-8">
    <style>
      *{box-sizing:border-box} body{margin:0;height:900px;padding:46px 68px;display:grid;grid-template-rows:auto auto minmax(0,1fr) auto;background:#eef5ee;color:#10392d;font:32px system-ui,sans-serif}
      body.intro{display:block;background:#10392d;color:#f5faef;padding:100px 95px}
      header{display:flex;justify-content:space-between;align-items:center;font-size:26px;font-weight:700}
      .basket-total{font-size:38px}
      h1{font-size:54px;line-height:1.1;margin:25px 0 28px;overflow-wrap:anywhere} .intro h1{font-size:76px;margin-top:110px}
      .market{color:#c3f27e;font-size:54px} .screens{min-height:0;display:flex;gap:27px;align-items:center;justify-content:center;
      padding:24px;background:#fff;border-radius:22px} img{max-width:100%;max-height:100%;object-fit:contain;min-width:0}
      .screens.pair img{max-width:calc(50% - 14px)}
      footer{font-size:20px;margin-top:23px}
    </style></head><body class="${images.length ? '' : 'intro'}">
    <header>Moda Interact · ${plan.store.platform}${basketTotal ? `<span class="basket-total">${escapeHtml(basketTotal)}</span>` : ''}</header><h1>${escapeHtml(title)}</h1>
    ${accent}${pictures ? `<div class="screens ${images.length === 2 ? 'pair' : ''}">${pictures}</div>` : ''}
    <footer>Commerce Studio</footer></body></html>`);
  await page.locator('img').evaluateAll((nodes) => Promise.all(nodes.map((node) => (node as HTMLImageElement).decode())));
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.screenshot({ path: target, animations: 'disabled', scale: 'device' });
}

function srtTime(value: number) {
  const ms = Math.round(value * 1000);
  const stamp = new Date(ms).toISOString().slice(11, 23);
  return stamp.replace('.', ',');
}

function sceneCaptions(locale: string, text: string, from: number, duration: number, count: number) {
  const sentences = [...new Intl.Segmenter(locale, { granularity: 'sentence' }).segment(text)]
    .map(({ segment }) => segment.trim()).filter(Boolean);
  const weight = sentences.reduce((total, sentence) => total + sentence.length, 0);
  return sentences.map((sentence, index) => {
    const end = from + duration * sentence.length / weight;
    const cue = `${count + index + 1}\n${srtTime(from)} --> ${srtTime(end)}\n${sentence}`;
    from = end;
    return cue;
  });
}

async function captureWithRetry(page: Parameters<typeof captureStudio>[0], plan: OutreachPlan) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await captureStudio(page, plan);
    } catch (error) {
      const transient = error instanceof errors.TimeoutError || /HTTP (502|503|504)|DEADLINE|UNAVAILABLE/.test(String(error));
      if (attempt === 3 || !transient) throw error;
      console.log(`Retrying ${plan.platform} ${plan.locale} after a temporary preview error.`);
      await delay(attempt * 4000);
    }
  }
}

type SceneFrame = { images: Buffer[]; basketTotal?: string } | StudioViewportFrame;
type OutreachCapture = {
  merchant: Awaited<ReturnType<typeof captureShopifyMerchant>>;
  studio: Awaited<ReturnType<typeof captureStudio>>;
};

function outreachSceneFrames({ merchant, studio }: OutreachCapture): SceneFrame[][] {
  return [
    [{ images: [] }],
    [
      ...studio.basketSetup.map((image) => ({ images: [image] })),
      { images: [studio.products], basketTotal: studio.basketTotal },
    ],
    studio.shopperSetup.map((image) => ({ images: [image] })),
    [{ images: merchant.creation }],
    [{ images: [merchant.settings] }],
    [{ images: [studio.reminder] }],
  ];
}
const setupStepFrames = Math.ceil(1.4 * VIDEO_OUTPUT_FPS);

async function renderSceneFrames(
  page: Page, plan: OutreachPlan, title: string, shots: SceneFrame[], base: string, minimums: number[], frameCount: number,
) {
  const pictures: string[] = [];
  for (const [index, shot] of shots.entries()) {
    const picture = 'file' in shot ? shot.file : `${base}-${index + 1}.png`;
    if ('images' in shot) await frame(page, plan, title, shot.images, picture, shot.basketTotal);
    pictures.push(path.basename(picture));
  }
  const last = pictures.at(-1)!;
  const extraFrames = frameCount - minimums.reduce((sum, length) => sum + length, 0);
  const entries = pictures.flatMap((picture, index) => {
    const length = minimums[index]! + (index === pictures.length - 1 ? extraFrames : 0);
    return [`file '${picture}'`, `duration ${length / VIDEO_OUTPUT_FPS}`];
  });
  // Repeat the last image so FFmpeg gives it the declared hold time.
  const timeline = `${base}.ffconcat`;
  await fs.writeFile(timeline, ['ffconcat version 1.0', ...entries, `file '${last}'`, ''].join('\n'));
  return timeline;
}

async function hasCurrentOutreachCaptions(filename: string, plan: OutreachPlan) {
  const captions = await fs.readFile(filename, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const spokenText = captions.split(/\r?\n\r?\n/)
    .map((cue) => cue.split(/\r?\n/).slice(2).join(''))
    .join('').replace(/\s+/g, '');
  return spokenText === plan.scenes.map(({ text }) => text).join('').replace(/\s+/g, '');
}

async function generate(
  context: BrowserContext, plan: OutreachPlan,
  blockedReason: string | undefined,
  force: boolean,
  mode: 'outreach' | 'conversation',
  capture: (workDirectory: string) => Promise<SceneFrame[][]>,
) {
  const directory = path.join(output, plan.platform, plan.locale,
    mode === 'outreach' ? 'studio-walkthrough' : 'studio-conversation');
  const stem = mode === 'outreach'
    ? `moda-interact-targeted-outreach-${plan.platform}.${plan.locale}`
    : `moda-interact-studio-conversation-${plan.platform}.${plan.locale}`;
  const video = path.join(directory, `${stem}.mp4`);
  const subtitles = path.join(directory, `${stem}.srt`);
  if (!force && await fs.stat(video).catch(() => null) && await hasCurrentOutreachCaptions(subtitles, plan)) {
    console.log(`Already generated ${plan.platform} ${plan.locale}`);
    return;
  }
  if (blockedReason) throw new Error(blockedReason);
  await fs.mkdir(directory, { recursive: true });
  const work = await fs.mkdtemp(path.join(directory, '.render-'));
  try {
    const narratedScenes = [];
    for (const [index, scene] of plan.scenes.entries()) {
      const base = path.join(work, `scene-${index + 1}`);
      const audio = `${base}.aiff`;
      const speech = await prepareMacNarration({ text: `${base}.txt`, voice: audio }, scene.text, plan.voice);
      narratedScenes.push({ ...scene, base, audio, speech });
    }
    const visuals = await capture(work);
    if (visuals.length !== narratedScenes.length) throw new Error('Each narrated scene needs a set of captured frames.');
    const canvas = await context.newPage();
    const scenes: string[] = [];
    const captions: string[] = [];
    let elapsed = 0;
    try {
      for (const [index, { title, text, base, audio, speech }] of narratedScenes.entries()) {
        const clip = `${base}.mp4`;
        const shots = visuals[index]!;
        const minimums = shots.map((shot, i) => 'file' in shot
          ? shot.frames
          : i === shots.length - 1 ? 2 * VIDEO_OUTPUT_FPS : setupStepFrames);
        const frameCount = Math.max(
          Math.ceil((speech + 0.7) * VIDEO_OUTPUT_FPS),
          minimums.reduce((sum, length) => sum + length, 0),
        );
        const timeline = await renderSceneFrames(canvas, plan, title, shots, base, minimums, frameCount);
        captions.push(...sceneCaptions(plan.locale, text, elapsed + 0.25, speech, captions.length));
        await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
          '-f', 'concat', '-i', timeline, '-i', audio, '-vf', `fps=${VIDEO_OUTPUT_FPS}`,
          '-af', 'adelay=250,apad', '-frames:v', String(frameCount), '-t', String(frameCount / VIDEO_OUTPUT_FPS),
          '-c:v', 'libx264', '-threads', '3', '-preset', 'veryfast', '-tune', 'stillimage', '-crf', '17',
          '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', clip]);
        elapsed += frameCount / VIDEO_OUTPUT_FPS;
        scenes.push(clip);
      }
    } finally {
      await canvas.close();
    }
    const temporaryCaptions = path.join(work, 'captions.srt');
    const temporaryVideo = path.join(work, 'master.mp4');
    await fs.writeFile(temporaryCaptions, `${captions.join('\n\n')}\n`);
    await assembleVideoMaster({
      scenePaths: scenes, captionsPath: temporaryCaptions, masterPath: temporaryVideo, workDirectory: work,
      title: `Moda Interact · ${plan.store.platform} · ${plan.scenes[0]!.title}`,
      language: plan.metadataLanguage, captionTitle: plan.locale,
    });
    await fs.rename(temporaryCaptions, subtitles);
    await fs.rename(temporaryVideo, video);
    console.log(video);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

async function openNativeChrome(profilePath: string, url: string, wait?: { signal: AbortSignal; locale: string }) {
  await run('/usr/bin/open', ['-n', ...(wait ? ['-W'] : []), '-a', 'Google Chrome', '--args', `--user-data-dir=${profilePath}`,
    '--no-first-run', '--no-default-browser-check', ...(wait ? [`--lang=${wait.locale}`] : []), url], { signal: wait?.signal });
}

async function verifyAndCloseShopifyProfile(context: BrowserContext, plan: OutreachPlan) {
  try {
    await verifyShopifyRecordingLocale(context, plan);
  } finally {
    await context.close();
  }
}

class ShopifySignInCancelledError extends Error {}

async function withShopifySignInCancellation<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  terminal?: ReturnType<typeof createInterface>,
) {
  const cancellation = new AbortController();
  const cancel = () => cancellation.abort(new ShopifySignInCancelledError('Shopify recording sign-in cancelled.'));
  process.once('SIGINT', cancel);
  terminal?.once('SIGINT', cancel);
  try {
    return await operation(cancellation.signal);
  } catch (error) {
    cancellation.signal.throwIfAborted();
    throw error;
  } finally {
    process.off('SIGINT', cancel);
    terminal?.off('SIGINT', cancel);
  }
}

async function withFreshShopifyLocaleProfile<T>(
  plan: OutreachPlan, signal: AbortSignal, operation: (context: BrowserContext) => Promise<T>,
) {
  signal.throwIfAborted();
  const profilePath = await createShopifyLocaleProfile(plan.locale);
  const language = new Intl.DisplayNames(['en'], { type: 'language' }).of(plan.locale) ?? plan.locale;
  console.log(`In the new Chrome window, sign in with the same Shopify account if prompted. Once the Shopify sidebar and Moda Interact’s Recovery Settings are in ${language}, press Command-Q in that Chrome instance. The recorder continues when it exits.`);
  await openNativeChrome(profilePath, shopifyRecoverySettingsUrl(plan), { signal, locale: shopifyBrowserLocale(plan.locale) });
  signal.throwIfAborted();
  const context = await openShopifyLocaleProfile(profilePath, plan.locale, captureSurface, false);
  let result: T;
  try {
    result = await operation(context);
  } finally {
    await context.close();
  }
  await saveShopifyLocaleProfile(plan.locale, profilePath);
  return result;
}

async function authenticateShopifyRecording(
  plan: OutreachPlan,
  terminal: ReturnType<typeof createInterface>,
  verifyLocale: boolean,
) {
  if (verifyLocale) {
    const saved = await openSavedShopifyLocaleProfile(plan.locale, captureSurface, false);
    if (saved) {
      try {
        await verifyAndCloseShopifyProfile(saved, plan);
      } catch (error) {
        if (error instanceof ShopifyRecoverySettingsError || error instanceof ShopifyAdminLoadingError) {
          const profilePath = await savedShopifyLocaleProfilePath(plan.locale);
          if (!profilePath) throw error;
          await openNativeChrome(profilePath, shopifyRecoverySettingsUrl(plan));
          await terminal.question(`Open Moda Interact’s Recovery Settings in the recorder’s Chrome window. Once the page and its Recovery offer section appear in ${plan.locale}, quit that Chrome instance with Command-Q and press Return here. `);
          const refreshed = await openShopifyLocaleProfile(profilePath, plan.locale, captureSurface, false);
          await verifyAndCloseShopifyProfile(refreshed, plan);
        } else if (error instanceof ShopifyRecordingLocaleError) {
          return authenticateShopifyAccount(plan, terminal, verifyLocale);
        } else {
          throw error;
        }
      }
      console.log(`Verified Shopify Admin and Recovery Settings render in ${plan.locale} in the saved recording profile.`);
      return;
    }
  }
  return authenticateShopifyAccount(plan, terminal, verifyLocale);
}

async function authenticateShopifyAccount(
  plan: OutreachPlan,
  terminal: ReturnType<typeof createInterface>,
  verifyLocale: boolean,
) {
  const signInWithChrome = () => signInToShopifyRecordingProfile(plan, terminal, {
    openPreferences: verifyLocale, headless: verifyLocale,
  });

  // Keep the account and locale checks in the background while the manual sign-in window is open.
  const existing = await openShopifyRecordingSession(plan, captureSurface, verifyLocale).catch((error: unknown) => {
    if (!(error instanceof ShopifyAdminLoadingError) || !verifyLocale) throw error;
    console.log(`${error.message} Checking the recorder session in a visible Chrome window.`);
    return openShopifyRecordingSession(plan, captureSurface, false);
  });
  const session = existing ?? await signInWithChrome();
  if (!verifyLocale) {
    await session.close();
    return;
  }

  try {
    await authenticateShopifyLocale(session, plan, terminal);
  } catch (error) {
    if (!existing || !(error instanceof ShopifyAccountPreferencesError)) throw error;
    console.log('Shopify Accounts needs a refreshed sign-in. Opening the dedicated Chrome profile.');
    await authenticateShopifyLocale(await signInWithChrome(), plan, terminal);
  }
}

async function signInToShopifyRecordingProfile(
  plan: OutreachPlan,
  terminal: ReturnType<typeof createInterface>,
  { openPreferences, headless, signal }: { openPreferences: boolean; headless: boolean; signal?: AbortSignal },
) {
  signal?.throwIfAborted();
  await openNativeChrome(shopifyProfile, `${plan.store.admin}/discounts`);
  const prompt = openPreferences
    ? 'Sign in to the demo store in Chrome, then open your profile from the Shopify account menu. Once Account and security opens, quit that Chrome instance with Command-Q and press Return here. '
    : 'Sign in to the demo store in Chrome. Once the demo store opens, quit that Chrome instance with Command-Q and press Return here. ';
  await terminal.question(prompt, signal ? { signal } : {});
  const refreshed = await openShopifyRecordingProfile(plan, captureSurface, headless);
  if (!refreshed) {
    throw new ShopifyAccountPreferencesError('The dedicated Chrome profile did not open the signed-in demo store. Complete Shopify sign-in in that window before quitting it.');
  }
  return refreshed;
}

async function authenticateShopifyLocale(
  session: ShopifyRecordingSession,
  plan: OutreachPlan,
  terminal: ReturnType<typeof createInterface>,
) {
  let verified = false;
  try {
    await withShopifySignInCancellation(async (signal) => {
      await withShopifyRecordingLanguage(session, plan, async () => {
        signal.throwIfAborted();
        const context = await session.openCaptureContext(plan.locale);
        try {
          await verifyAndCloseShopifyProfile(context, plan);
        } catch (error) {
          if (!isShopifyCaptureSessionError(error)) throw error;
          await withFreshShopifyLocaleProfile(plan, signal, (fresh) => verifyShopifyRecordingLocale(fresh, plan));
        }
        verified = true;
      });
    }, terminal);
  } finally {
    if (verified) console.log(`Verified Shopify Admin and Recovery Settings render in ${plan.locale} for recording.`);
    await session.close();
  }
}

async function authenticateStudioRecording(
  openProfile: () => Promise<BrowserContext>,
  plans: OutreachPlan[],
  terminal: ReturnType<typeof createInterface>,
) {
  async function signedIn() {
    const context = await openProfile();
    try {
      const [studio] = await openRecordingLogin(context, plans, { studio: true, woocommerce: false });
      return await studio!.ready();
    } finally {
      await context.close();
    }
  }

  if (await signedIn()) return;
  const studio = plans[0]!.store.studio;
  await openNativeChrome(profile, `${studio}/preview`);
  await terminal.question(`Sign in to ${studio} in the new Chrome window. Once Studio opens, quit that Chrome instance with Command-Q and press Return here. `);
  if (!await signedIn()) {
    throw new Error(`Commerce Studio at ${studio} is still signed out. Wait for Studio to open before quitting Chrome.`);
  }
}

async function verifySavedWooSession(context: BrowserContext, plan: OutreachPlan) {
  try {
    await verifyWooRecordingLogin(context, plan);
  } catch (error) {
    if (!(error instanceof WooRecordingLoginError)) throw error;
    for (const statePath of new Set([wooStatePath, wooDemoStatePath])) {
      const saved = await fs.readFile(statePath, 'utf8').catch((cause: NodeJS.ErrnoException) => {
        if (cause.code !== 'ENOENT') throw cause;
        return undefined;
      });
      if (!saved) continue;
      const { cookies } = JSON.parse(saved) as Awaited<ReturnType<BrowserContext['storageState']>>;
      const now = Date.now() / 1000;
      const storeCookies = cookies.filter(({ domain, expires }) =>
        domain.replace(/^\./, '') === plan.store.domain && (expires === -1 || expires > now));
      if (!storeCookies.length) continue;
      await context.addCookies(storeCookies);
      try {
        await verifyWooRecordingLogin(context, plan);
        return;
      } catch (cause) {
        if (!(cause instanceof WooRecordingLoginError)) throw cause;
      }
    }
    throw error;
  }
}

async function wooCouponProduct(context: BrowserContext, directory: string): Promise<DemoProduct> {
  const checkpoint = path.join(directory, 'basket-product.json');
  const storeUrl = demoStores.woocommerce.admin;
  let pinned: DemoProduct | undefined;
  try {
    pinned = JSON.parse(await fs.readFile(checkpoint, 'utf8')) as DemoProduct;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (pinned) {
    if (!Number.isSafeInteger(pinned.id) || pinned.id < 1 || typeof pinned.name !== 'string' || !pinned.name.trim()) {
      throw new Error(`Invalid WooCommerce basket product in ${checkpoint}.`);
    }
    const product = await resolveWooDemoProduct(context.request, { storeUrl, productUrl: `${storeUrl}/?p=${pinned.id}` });
    if (product.id !== pinned.id) throw new Error(`WooCommerce returned a different product than the saved basket item (#${pinned.id}).`);
    return product;
  }
  const configured = process.env.WOO_DEMO_PRODUCT_URL?.trim();
  const product = await resolveWooDemoProduct(context.request, {
    storeUrl, productUrl: configured ? new URL(configured, storeUrl).href : undefined,
  });
  await fs.writeFile(checkpoint, `${JSON.stringify(product, null, 2)}\n`, { flag: 'wx' });
  return product;
}

async function recordWooCouponScenes(context: BrowserContext, plans: OutreachPlan[]) {
  const directory = wooCouponSceneDirectory;
  const notices: { locale: string; coupon: string; couponId: string }[] = [];
  const failed: string[] = [];
  let product: DemoProduct | undefined;
  await fs.mkdir(directory, { recursive: true });
  for (const plan of plans) {
    const checkpoint = path.join(directory, plan.locale);
    const coupon = plan.couponCode;
    try {
      const saved = await fs.readFile(path.join(checkpoint, 'coupon.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
      if (saved) {
        const previous = JSON.parse(saved) as { coupon: string; couponId: string };
        const images = await Promise.all(['general.png', 'usage-restriction.png'].map((name) => fs.stat(path.join(checkpoint, name))));
        if (previous.coupon !== coupon || !/^\d+$/.test(previous.couponId) || images.some((item) => !item.isFile() || item.size === 0)) {
          throw new Error(`The saved coupon scene in ${checkpoint} is incomplete.`);
        }
        console.log(`Already captured ${plan.locale} · ${coupon}`);
        notices.push({ locale: plan.locale, coupon, couponId: previous.couponId });
        continue;
      }
      if (!product) {
        await verifySavedWooSession(context, plan);
        product = await wooCouponProduct(context, directory);
      }
      const scene = await captureWooCouponScene(context, plan, product);
      const temporary = await fs.mkdtemp(path.join(directory, `.${plan.locale}-`));
      try {
        await Promise.all([
          fs.writeFile(path.join(temporary, 'general.png'), scene.general),
          fs.writeFile(path.join(temporary, 'usage-restriction.png'), scene.restriction),
          fs.writeFile(path.join(temporary, 'coupon.json'), `${JSON.stringify({
            locale: plan.locale, coupon, couponId: scene.couponId, productId: String(product.id),
          }, null, 2)}\n`),
        ]);
        await fs.rename(temporary, checkpoint);
      } finally {
        await fs.rm(temporary, { recursive: true, force: true });
      }
      console.log(`Recorded and published ${plan.locale} · ${coupon}`);
      notices.push({ locale: plan.locale, coupon, couponId: scene.couponId });
    } catch (error) {
      if (!product || error instanceof WooRecordingLoginError) throw error;
      failed.push(plan.locale);
      console.error(`${plan.locale} ${coupon}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  console.table(notices);
  console.log(`Coupon scenes saved in ${directory}.`);
  if (failed.length) throw new Error(`Incomplete coupon scenes (${failed.join(', ')}). Rerun to capture the remaining locales.`);
  console.log('Coupon stage complete. Verify the listed coupons in Moda Interact before recording the remaining scenes.');
}

async function main() {
  const { plans, values } = options();
  const pendingLocales = values.conversation && values.all
    ? DOCUMENTATION_LOCALES.filter((locale) => !hasConversationScript(locale))
    : [];
  if (pendingLocales.length) {
    console.log(`Conversation scripts pending for: ${pendingLocales.join(', ')}`);
  }
  const conversationPlans = values.conversation
    ? plans.filter(({ locale }) => !pendingLocales.includes(locale))
      .map((plan) => conversationRecordingPlan(plan, values['studio-environment']))
    : null;
  if (values['restore-shopify-locale'] !== undefined) {
    const plan = plans[0]!;
    const session = await openShopifyRecordingSession(plan, captureSurface, values.headless);
    if (!session) throw new Error('The saved Shopify sessions are signed out. Run --auth --platform shopify before restoring the account language.');
    try {
      await restoreShopifyRecordingLanguage(session, plan);
    } finally {
      await session.close();
    }
    return;
  }
  if (values.plan) {
    console.table((conversationPlans ?? plans).map(({ platform, locale, market, shopperLocale, voice, couponCode, store }) => ({
      platform, locale, market, shopperLocale, voice,
      ...(conversationPlans ? { studio: store.studio } : { coupon: couponCode }),
    })));
    return;
  }
  assertVideoQualityProfile();
  const openOutreachProfile = () => chromium.launchPersistentContext(profile, {
    channel: 'chrome', headless: values.headless, ignoreDefaultArgs: CHROME_PROFILE_AUTH_ARGS, ...captureSurface,
  });
  if (values.auth) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const shopifyPlan = values.studio ? undefined : plans.find(({ platform }) => platform === 'shopify');
      if (shopifyPlan) await authenticateShopifyRecording(shopifyPlan, terminal, values.locale !== undefined);
      if (values.platform === 'shopify' && !values.studio) {
        console.log('The Shopify recording session is signed in.');
        return;
      }
      if (values.studio || values.platform !== 'woocommerce') {
        await authenticateStudioRecording(openOutreachProfile, plans, terminal);
        console.log(`The Commerce Studio recording session for ${plans[0]!.store.studio} is signed in.`);
      }
      if (values.studio) return;
      const outreach = await openOutreachProfile();
      try {
        const wooPlan = plans.find(({ platform }) => platform === 'woocommerce')!;
        try {
          await verifySavedWooSession(outreach, wooPlan);
        } catch (error) {
          if (!(error instanceof WooRecordingLoginError)) throw error;
          const [wordpress] = await openRecordingLogin(outreach, plans, { studio: false, woocommerce: true });
          while (!await wordpress!.ready().catch(() => false)) {
            await wordpress!.page.bringToFront();
            await terminal.question('Sign in to WordPress in the recorder’s Chrome window. Once Users → Profile is visible, press Return here. ');
          }
        }
        await saveProfileStorageState(outreach, wooStatePath, (host) => host === demoStores.woocommerce.domain);
        console.log('The WooCommerce recording session is signed in and saved.');
      } finally {
        await outreach.close();
      }
    } finally {
      terminal.close();
    }
    return;
  }

  const context = await openOutreachProfile();
  if (values['coupon-scenes'] || values['verify-coupons']) {
    try {
      if (values['coupon-scenes']) {
        await recordWooCouponScenes(context, plans);
      } else {
        await Promise.all(plans.map(({ locale }) => loadWooCouponScene(locale)));
        await verifySavedWooSession(context, plans[0]!);
        await verifyWooCouponCatalogue(context, plans);
      }
    } finally {
      await context.close();
    }
    return;
  }
  const reuseShopifyWindow = values['reuse-shopify-window'];
  const canRefreshInteractively = process.stdin.isTTY && (
    reuseShopifyWindow || values['refresh-shopify-profiles'] || (!values.all && !values.headless)
  );
  const accountOpeners: ShopifyRecordingAccountOpener[] = [
    (plan) => reuseShopifyWindow
      ? openShopifyRecordingProfile(plan, captureSurface, false)
      : openShopifyRecordingSession(plan, captureSurface, values.headless),
  ];
  if (!reuseShopifyWindow && canRefreshInteractively && values.headless) {
    accountOpeners.push((plan, error) => {
      console.log(`${error?.message} Checking the dedicated Shopify profile in visible Chrome.`);
      return openShopifyRecordingProfile(plan, captureSurface, false);
    });
  }
  if (canRefreshInteractively) {
    accountOpeners.push(async (plan) => {
      console.log('Refreshing the shared Shopify Accounts sign-in for this batch.');
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await withShopifySignInCancellation(
          (signal) => signInToShopifyRecordingProfile(plan, terminal, { openPreferences: true, headless: false, signal }),
          terminal,
        );
      } finally {
        terminal.close();
      }
    });
  }
  const shopifyAccount = createShopifyRecordingAccount(accountOpeners);
  let recordingWindow: Awaited<ReturnType<typeof openShopifyRecordingWindow>> | undefined;
  let shopifyRestoreFailure: ShopifyPreferenceRestoreError | undefined;
  const batchCancellation = new AbortController();
  const cancelBatch = () => batchCancellation.abort(new ShopifySignInCancelledError('Shopify recording cancelled.'));
  let wooLogin: Promise<void> | undefined;
  const blocked = new Map<DemoPlatform, string>();
  const verifiedStudio = new Set<DemoPlatform>();
  async function recordSavedShopifyLocale(plan: OutreachPlan, scope: 'any' | 'targeted' = 'any') {
    const saved = await openSavedShopifyLocaleProfile(plan.locale, captureSurface, values.headless, scope);
    if (!saved) return undefined;
    try {
      if (scope === 'targeted') console.log(`Checking the verified ${plan.locale} outreach profile with the Shopify account language set.`);
      return await captureShopifyScreens(saved, plan);
    } catch (error) {
      if (!isShopifyCaptureSessionError(error)) throw error;
      console.log(`The saved Shopify profile for ${plan.locale} could not open the localized demo pages. ${error.message}`);
      return undefined;
    } finally {
      await saved.close();
    }
  }

  async function recordScenes(plan: OutreachPlan) {
    if (!verifiedStudio.has(plan.platform)) {
      try {
        await verifyStudioRecordingShop(context, plan);
        verifiedStudio.add(plan.platform);
      } catch (error) {
        blocked.set(plan.platform, error instanceof Error ? error.message : String(error));
        throw error;
      }
    }
    if (plan.platform === 'woocommerce') {
      const scene = await loadWooCouponScene(plan.locale);
      const planned = targetedOutreachPlan('woocommerce', plan.locale, scene.product);
      wooLogin ??= verifySavedWooSession(context, plan).catch((error: unknown) => {
        blocked.set(plan.platform, error instanceof Error ? error.message : String(error));
        throw error;
      });
      await wooLogin;
      return captureWooMerchant(context, planned, scene, () => captureWithRetry(context, planned));
    }

    if (reuseShopifyWindow) {
      batchCancellation.signal.throwIfAborted();
      recordingWindow ??= await shopifyAccount.run(plan, (session) => openShopifyRecordingWindow(session, plan));
      const merchant = await recordingWindow.capture(plan);
      batchCancellation.signal.throwIfAborted();
      return { merchant, studio: await captureWithRetry(context, plan) };
    }

    const savedMerchant = await recordSavedShopifyLocale(plan);
    if (savedMerchant) {
      return { merchant: savedMerchant, studio: await captureWithRetry(context, plan) };
    }
    if (shopifyRestoreFailure) {
      throw new Error('The shared Shopify account language needs to be restored before recording more locales without saved profiles. Use --restore-shopify-locale or authenticate the affected locale separately.', { cause: shopifyRestoreFailure });
    }
    const merchant = await shopifyAccount.run(plan, (session) => captureShopifyMerchant(session, plan, {
      captureVerifiedProfile: () => recordSavedShopifyLocale(plan, 'targeted'),
      refreshAndCapture: canRefreshInteractively ? (error) => {
        console.log(`${error.message} Opening a fresh Chrome profile to finish this recording.`);
        return withShopifySignInCancellation((signal) =>
          withFreshShopifyLocaleProfile(plan, signal, (fresh) => captureShopifyScreens(fresh, plan)),
        );
      } : undefined,
      onRestoreFailure(error) {
        shopifyRestoreFailure = error;
        console.warn(error.message);
      },
    }));
    const studio = await captureWithRetry(context, plan);
    return { merchant, studio };
  }
  const failed = new Map<string, string[]>();
  const jobs = conversationPlans
    ? conversationPlans.map((plan) => ({ mode: 'conversation' as const, plan }))
    : plans.map((plan) => ({ mode: 'outreach' as const, plan }));
  if (reuseShopifyWindow) process.on('SIGINT', cancelBatch);
  try {
    for (const job of jobs) {
      const { plan } = job;
      batchCancellation.signal.throwIfAborted();
      try {
        if (job.mode === 'conversation') {
          await generate(context, plan, blocked.get(plan.platform), values.force, 'conversation', (workDirectory) =>
            captureStudioConversation(context, job.plan, workDirectory));
        } else {
          await generate(context, plan, blocked.get(plan.platform), values.force, 'outreach', async () =>
            outreachSceneFrames(await recordScenes(plan)));
        }
      } catch (error) {
        if (error instanceof ShopifySignInCancelledError) throw error;
        const job = `${plan.platform} ${plan.locale}`;
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof StudioPreviewQuotaError) blocked.set(plan.platform, message);
        const existing = failed.get(message);
        if (existing) {
          existing.push(job);
        } else {
          failed.set(message, [job]);
          console.error(`${job}: ${message}`);
        }
      }
    }
    batchCancellation.signal.throwIfAborted();
  } finally {
    try {
      await recordingWindow?.close();
    } catch (error) {
      if (!(error instanceof ShopifyPreferenceRestoreError)) throw error;
      shopifyRestoreFailure = error;
      console.warn(error.message);
    } finally {
      try {
        await Promise.all([shopifyAccount.close(), context.close()]);
      } finally {
        if (reuseShopifyWindow) process.off('SIGINT', cancelBatch);
      }
    }
  }
  if (failed.size) {
    const summary = [...failed].map(([message, jobs]) =>
      `- ${jobs.length} incomplete (${jobs.join(', ')}): ${message.split('\n', 1)[0]}`);
    throw new Error(`Recording finished with incomplete videos. Rerun after resolving these errors.\n${summary.join('\n')}`);
  }
  if (shopifyRestoreFailure) throw shopifyRestoreFailure;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
