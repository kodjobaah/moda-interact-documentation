import { access, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions } from 'playwright';
import { CHROME_PROFILE_AUTH_ARGS } from '../auth/common.js';
import { isShopifyRecordingStorageHost, SHOPIFY_CHROME_PROFILE_PATH } from '../auth/shopify.js';
import { createEditorProfile, readVerifiedEditorProfile, selectVerifiedEditorProfile } from '../auth/shopify-editor-profile.js';
import type { DocumentationLocale } from '../locales.js';
import { resolveRepositoryPath } from '../paths.js';
import { ShopifyAccountPreferencesError, shopifyBrowserLocale } from './shopify-editor-language.js';
import { hasShopifyRecordingLogin, ShopifyAdminLoadingError } from './targeted-outreach-capture.js';
import type { OutreachPlan } from './targeted-outreach-config.js';

export const shopifyProfile = resolveRepositoryPath(SHOPIFY_CHROME_PROFILE_PATH);

const localeProfileRegistry = resolveRepositoryPath('playwright/.auth/targeted-outreach-shopify/shopify.json');

function shopifyStorageStatePath() {
  return resolveRepositoryPath(process.env.SHOPIFY_STORAGE_STATE_PATH ?? 'playwright/.auth/shopify.json');
}

type CaptureSurface = Pick<BrowserContextOptions, 'viewport' | 'deviceScaleFactor'>;

export type ShopifyRecordingSession = {
  context: BrowserContext;
  openCaptureContext: (locale: DocumentationLocale) => Promise<BrowserContext>;
  close: () => Promise<void>;
};

export type ShopifyRecordingAccountOpener = (
  plan: OutreachPlan, previousError?: Error,
) => Promise<ShopifyRecordingSession | undefined>;

export function createShopifyRecordingAccount(openers: ShopifyRecordingAccountOpener[]) {
  const remaining = [...openers];
  let session: ShopifyRecordingSession | undefined;
  let accountError: Error | undefined;

  async function close() {
    const previous = session;
    session = undefined;
    await previous?.close();
  }

  return {
    close,
    async run<T>(plan: OutreachPlan, capture: (current: ShopifyRecordingSession) => Promise<T>): Promise<T> {
      for (;;) {
        if (!session) {
          const open = remaining.shift();
          if (!open) throw accountError ?? new Error('Run --auth --platform shopify to check the shared recorder login.');
          try {
            session = await open(plan, accountError);
            if (!session) throw new ShopifyAccountPreferencesError('The saved Shopify session could not open the demo store. Run --auth --platform shopify.');
          } catch (error) {
            if (!(error instanceof ShopifyAccountPreferencesError || error instanceof ShopifyAdminLoadingError)) throw error;
            accountError = error;
            continue;
          }
        }
        try {
          return await capture(session);
        } catch (error) {
          if (!(error instanceof ShopifyAccountPreferencesError)) throw error;
          accountError = error;
          await close();
        }
      }
    },
  };
}

const chrome = {
  channel: 'chrome',
  handleSIGINT: false,
  ignoreDefaultArgs: CHROME_PROFILE_AUTH_ARGS,
};

export async function createShopifyLocaleProfile(locale: DocumentationLocale) {
  await mkdir(path.dirname(localeProfileRegistry), { recursive: true, mode: 0o700 });
  return createEditorProfile(localeProfileRegistry, locale);
}

export function saveShopifyLocaleProfile(locale: DocumentationLocale, profilePath: string) {
  return selectVerifiedEditorProfile(localeProfileRegistry, locale, profilePath);
}

export class ShopifyLocaleProfileBusyError extends Error {}

export async function openShopifyLocaleProfile(
  profilePath: string, locale: DocumentationLocale, surface: CaptureSurface, headless: boolean,
) {
  try {
    return await chromium.launchPersistentContext(profilePath, {
      ...chrome, ...surface, headless, locale: shopifyBrowserLocale(locale),
    });
  } catch (cause) {
    if (!(cause instanceof Error) || !/Opening in existing browser session|Failed to create a ProcessSingleton|The profile appears to be in use/i.test(cause.message)) {
      throw cause;
    }
    throw new ShopifyLocaleProfileBusyError(`Chrome is still using the Shopify recording profile for ${locale}.`, { cause });
  }
}

export async function savedShopifyLocaleProfilePath(locale: DocumentationLocale, scope: 'any' | 'targeted' = 'any') {
  const targeted = await readVerifiedEditorProfile(localeProfileRegistry, locale);
  if (scope === 'targeted') return targeted;
  const saved = targeted ?? await readVerifiedEditorProfile(shopifyStorageStatePath(), locale);
  const profilePath = saved ?? resolveRepositoryPath(`playwright/.auth/targeted-outreach-shopify-${locale}`);
  try {
    await access(profilePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  return profilePath;
}

export async function openSavedShopifyLocaleProfile(
  locale: DocumentationLocale, surface: CaptureSurface, headless: boolean, scope: 'any' | 'targeted' = 'any',
) {
  const profilePath = await savedShopifyLocaleProfilePath(locale, scope);
  if (!profilePath) return undefined;
  try {
    return await openShopifyLocaleProfile(profilePath, locale, surface, headless);
  } catch (error) {
    if (!(error instanceof ShopifyLocaleProfileBusyError)) throw error;
    console.log(`The saved Shopify profile for ${locale} is open. Checking the locale with the current Shopify session.`);
    return undefined;
  }
}

async function signedInSession(session: ShopifyRecordingSession, plan: OutreachPlan) {
  let signedIn = false;
  try {
    signedIn = await hasShopifyRecordingLogin(session.context, plan);
    return signedIn ? session : undefined;
  } finally {
    if (!signedIn) await session.close();
  }
}

async function openLocalizedContext(
  browser: Browser, source: BrowserContext, surface: CaptureSurface, locale: DocumentationLocale,
) {
  const state = await source.storageState();
  return browser.newContext({
    ...surface,
    locale: shopifyBrowserLocale(locale),
    storageState: {
      cookies: state.cookies.filter((cookie) => isShopifyRecordingStorageHost(cookie.domain.replace(/^\./, ''))),
      origins: state.origins.filter(({ origin }) => isShopifyRecordingStorageHost(new URL(origin).hostname)),
    },
  });
}

async function openSavedShopifyState(plan: OutreachPlan, surface: CaptureSurface, headless: boolean) {
  const storageState = shopifyStorageStatePath();
  try {
    await access(storageState);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }

  const browser = await chromium.launch({ ...chrome, headless });
  let context: BrowserContext;
  try {
    context = await browser.newContext({ ...surface, storageState });
  } catch {
    await browser.close();
    console.warn('The saved Shopify state could not be loaded. Checking the Shopify Chrome profile.');
    return undefined;
  }
  return signedInSession({
    context,
    openCaptureContext: (locale) => openLocalizedContext(browser, context, surface, locale),
    close: () => browser.close(),
  }, plan);
}

export async function openShopifyRecordingProfile(plan: OutreachPlan, surface: CaptureSurface, headless = false) {
  const context = await chromium.launchPersistentContext(shopifyProfile, { ...chrome, ...surface, headless });
  let captureBrowser: Promise<Browser> | undefined;
  return signedInSession({
    context,
    async openCaptureContext(locale) {
      captureBrowser ??= chromium.launch({ ...chrome, headless });
      return openLocalizedContext(await captureBrowser, context, surface, locale);
    },
    async close() {
      try {
        await (await captureBrowser?.catch(() => undefined))?.close();
      } finally {
        await context.close();
      }
    },
  }, plan);
}

export async function openShopifyRecordingSession(plan: OutreachPlan, surface: CaptureSurface, headless = false) {
  const saved = await openSavedShopifyState(plan, surface, headless).catch((error: unknown) => {
    if (!(error instanceof ShopifyAdminLoadingError)) throw error;
    console.warn('The saved Shopify session did not finish opening the demo store. Checking the dedicated Chrome profile.');
    return undefined;
  });
  if (saved) {
    console.log('Using the previously saved Shopify recorder login.');
    return saved;
  }
  return openShopifyRecordingProfile(plan, surface, headless);
}
