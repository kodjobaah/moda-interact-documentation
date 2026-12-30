import { errors, type Page } from 'playwright';
import { isShopifyConnectionError } from '../auth/shopify.js';
import type { DocumentationLocale } from '../locales.js';

const ACCOUNT_ORIGIN = 'https://accounts.shopify.com';
const LANGUAGE_SELECT = 'select[name="account[language]"]';
const PREFERENCES_FORM = '#account-settings-preferences-form';
const FORMAT_ATTRIBUTE = 'data-account-settings-locale';
const REGION_MODAL = '#user-locale-modal';
const FORMAT_LABEL = '#region_section span';
const TIMEOUT = 20_000;

export function shopifyAccountLanguage(locale: DocumentationLocale): string {
  if (locale === 'zh-Hans') return 'zh-CN';
  if (locale === 'zh-Hant') return 'zh-TW';
  return locale;
}

function regionalFormat(locale: string) {
  const regionalLocale = new Intl.Locale(locale).maximize();
  return `${regionalLocale.language}-${regionalLocale.region}`;
}

export function shopifyBrowserLocale(locale: DocumentationLocale): string {
  return locale === 'en' ? 'en-GB' : regionalFormat(shopifyAccountLanguage(locale));
}

export class ShopifyPreferenceRestoreError extends Error {}
export class ShopifyAccountPreferencesError extends Error {}

async function readRegionalFormat(profile: Page): Promise<string> {
  const format = await profile.locator(PREFERENCES_FORM).getAttribute(FORMAT_ATTRIBUTE, { timeout: TIMEOUT });
  if (!format) throw new Error('Shopify did not expose the saved regional format.');
  return format;
}

async function saveRegionalFormat(profile: Page, value: string) {
  const label = await profile.locator(FORMAT_LABEL).textContent({ timeout: TIMEOUT });
  const changeFormat = profile.locator('s-link[data-bind-event-click="userLocale.openRegionModal()"]').getByRole('button');
  await changeFormat.click({ timeout: TIMEOUT });
  const modal = profile.locator(REGION_MODAL);
  await modal.locator('s-select select#select').selectOption(value, { timeout: TIMEOUT });
  await modal.locator('s-button[slot="primary-action"]').getByRole('button').click({ timeout: TIMEOUT });
  // Shopify updates the displayed region when the save finishes, and the form value on reload.
  try {
    await profile.waitForFunction(({ selector, previous }) => {
      const current = document.querySelector(selector)?.textContent;
      return Boolean(current && current !== previous);
    }, { selector: FORMAT_LABEL, previous: label }, { timeout: TIMEOUT });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    // The form can save even if its visible confirmation never updates.
  }
  await profile.reload({ waitUntil: 'domcontentloaded', timeout: TIMEOUT });
  if (await readRegionalFormat(profile) !== value) {
    throw new Error(`Shopify did not retain the regional format ${value}.`);
  }
}

async function savePreferredLanguage(profile: Page, value: string): Promise<void> {
  const select = profile.locator(LANGUAGE_SELECT);
  let saved: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    await select.selectOption(value, { timeout: TIMEOUT });
    // A selected option changes immediately. Reload to verify the stored preference.
    try {
      await profile.waitForFunction((language) => {
        const target = new Intl.Locale(language);
        const current = new Intl.Locale(document.documentElement.lang || 'und');
        return current.language === target.language &&
          (target.language === 'zh'
            ? current.maximize().script === target.maximize().script
            : !target.region || current.region === target.region);
      }, value, { timeout: TIMEOUT });
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) throw error;
      // The account page can retain its old document language until it reloads.
    }
    await profile.reload({ waitUntil: 'domcontentloaded', timeout: TIMEOUT });
    saved = await select.inputValue({ timeout: TIMEOUT });
    if (saved === value) return;
  }
  throw new Error(`Shopify returned preferred language ${saved || 'unknown'} after two attempts to save ${value}.`);
}

export function shopifyAccountMenu(page: Page) {
  return page.locator('button[aria-controls][commandfor]:has(s-avatar):visible');
}

const isAccountPreferences = (url: URL) =>
  url.origin === ACCOUNT_ORIGIN && /^\/accounts\/[^/]+\/personal\/?$/.test(url.pathname);

function preferencesFromRedirect(url: URL) {
  const account = url.origin === ACCOUNT_ORIGIN && /^\/accounts\/([^/]+)\/redirect\/?$/.exec(url.pathname);
  return account ? new URL(`/accounts/${account[1]}/personal`, ACCOUNT_ORIGIN) : undefined;
}

async function openAccountPreferences(page: Page) {
  const navigation = { waitUntil: 'domcontentloaded', timeout: TIMEOUT } as const;
  let profile: Page | undefined;
  try {
    const accountMenu = shopifyAccountMenu(page);
    const menuId = await accountMenu.getAttribute('aria-controls', { timeout: TIMEOUT });
    if (!menuId) throw new ShopifyAccountPreferencesError('Shopify’s account button did not identify its menu.');
    await accountMenu.click({ timeout: TIMEOUT });
    const profileAction = page.locator(`s-popover[id=${JSON.stringify(menuId)}] button:has(s-avatar):visible`);
    [profile] = await Promise.all([
      page.waitForEvent('popup', { timeout: TIMEOUT }),
      profileAction.click({ timeout: TIMEOUT }),
    ]);
    await profile.waitForURL((url) => isAccountPreferences(url) || !!preferencesFromRedirect(url), navigation);
    if (preferencesFromRedirect(new URL(profile.url()))) {
      try {
        await profile.waitForURL(isAccountPreferences, { ...navigation, timeout: 3_000 });
      } catch (error) {
        const preferences = preferencesFromRedirect(new URL(profile.url()));
        if (!(error instanceof errors.TimeoutError) || !preferences) throw error;
        // Use the personal settings page for the account Shopify opened in the popup.
        await profile.goto(preferences.href, navigation);
      }
    }
    if (!isAccountPreferences(new URL(profile.url()))) {
      throw new ShopifyAccountPreferencesError('Shopify Accounts did not open the signed-in personal settings page.');
    }
    await profile.locator(PREFERENCES_FORM).waitFor({ state: 'attached', timeout: TIMEOUT });
    return profile;
  } catch (cause) {
    await profile?.close().catch(() => undefined);
    if (!(cause instanceof errors.TimeoutError || cause instanceof ShopifyAccountPreferencesError || isShopifyConnectionError(cause))) throw cause;
    throw new ShopifyAccountPreferencesError('The recorder could not open Shopify’s personal settings. Open your account from the demo store in the recorder’s Chrome window to complete sign-in.', { cause });
  }
}

export async function openShopifyEditorPreferences(page: Page) {
  const profile = await openAccountPreferences(page);
  const personalUrl = new URL(profile.url());
  const select = profile.locator(LANGUAGE_SELECT);
  const originalLanguage = await select.inputValue({ timeout: TIMEOUT });
  const originalFormat = await readRegionalFormat(profile);

  return {
    originalLanguage,
    originalFormat,
    close: () => profile.close(),
    async apply(locale: DocumentationLocale) {
      const requested = shopifyAccountLanguage(locale);
      const requestedFormat = shopifyBrowserLocale(locale);
      await select.locator(`option[value=${JSON.stringify(requested)}]`).waitFor({ state: 'attached', timeout: TIMEOUT });
      if (requested !== await select.inputValue({ timeout: TIMEOUT })) await savePreferredLanguage(profile, requested);
      const currentFormat = await readRegionalFormat(profile);
      if (regionalFormat(currentFormat) !== requestedFormat) await saveRegionalFormat(profile, requestedFormat);
      console.log(`Verified Shopify’s preferred language is ${requested} with regional format ${await readRegionalFormat(profile)}.`);
    },
    async restore() {
      for (let attempt = 1; ; attempt++) {
        try {
          // A save can succeed even if its confirmation times out. Read the saved values before retrying.
          const navigation = { waitUntil: 'domcontentloaded', timeout: TIMEOUT } as const;
          await profile.goto(personalUrl.href, navigation);
          await profile.waitForURL((url) => isAccountPreferences(url) && url.pathname === personalUrl.pathname, navigation);
          if (await select.inputValue({ timeout: TIMEOUT }) !== originalLanguage) {
            await savePreferredLanguage(profile, originalLanguage);
          }
          if (await readRegionalFormat(profile) !== originalFormat) await saveRegionalFormat(profile, originalFormat);
          console.log(`Restored Shopify’s preferred language to ${originalLanguage} with regional format ${originalFormat}.`);
          return;
        } catch (cause) {
          if (attempt === 3 || !(cause instanceof errors.TimeoutError || isShopifyConnectionError(cause))) {
            throw new ShopifyPreferenceRestoreError(`Could not verify restoration of Shopify’s preferred language ${originalLanguage} and regional format ${originalFormat}.`, { cause });
          }
          console.warn('Shopify did not confirm the original account preferences. Checking again…');
          await profile.waitForTimeout(2_000 * attempt);
        }
      }
    },
  };
}

export async function prepareShopifyEditorLanguage(page: Page, locale: DocumentationLocale) {
  const preferences = await openShopifyEditorPreferences(page);
  const { originalLanguage, originalFormat } = preferences;
  if (shopifyAccountLanguage(locale) === originalLanguage && shopifyBrowserLocale(locale) === regionalFormat(originalFormat)) {
    console.log(`Verified Shopify’s preferred language is ${originalLanguage} with regional format ${originalFormat}.`);
    await preferences.close();
    return;
  }
  return {
    apply: () => preferences.apply(locale),
    restore: preferences.restore,
  };
}
