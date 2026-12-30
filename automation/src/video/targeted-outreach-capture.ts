import { readFileSync } from 'node:fs';
import { errors, type BrowserContext, type Locator, type Page } from 'playwright';
import type { DocumentationLocale } from '../locales.js';
import { resolveRepositoryPath } from '../paths.js';
import { openShopifyEditorPreferences, prepareShopifyEditorLanguage, ShopifyAccountPreferencesError, shopifyAccountLanguage, shopifyAccountMenu, ShopifyPreferenceRestoreError } from './shopify-editor-language.js';
import { installedWooDemoLanguage } from './woocommerce-demo-language.js';
import { matchesWooDemoLanguage } from './woocommerce-demo-locale-profile.js';
import { coupon, type loadWooCouponScene, type OutreachPlan } from './targeted-outreach-config.js';
import type { ShopifyRecordingSession } from './targeted-outreach-shopify-session.js';
import type { DemoProduct } from './woocommerce-demo-product.js';

const shopifyRecoveryLabels = JSON.parse(readFileSync(
  resolveRepositoryPath('videos/targeted-outreach/shopify-recovery-labels.json'), 'utf8',
)) as Record<DocumentationLocale, { title: string; fixedDiscount: string }>;
const code = new RegExp(coupon, 'i');
const navigation = { waitUntil: 'domcontentloaded', timeout: 60_000 } as const;
const wooOfferPath = '/moda-interact/v1/merchant/discount-offers';
const wooCataloguePath = '/moda-interact/v1/merchant/discount-catalogue';
const shopifyAppFrame = 'iframe[name="app-iframe"]';
const shopifyLocaleRetryDelays = [1_500, 3_000];
const shopifyAccountLocaleWaitMs = 180_000;
const shopifyAccountLocalePollMs = 5_000;
const shopifyAccountLocaleRetryDelays = Array<number>(shopifyAccountLocaleWaitMs / shopifyAccountLocalePollMs).fill(shopifyAccountLocalePollMs);

export class WooRecordingLoginError extends Error {}
export class ShopifyRecordingLocaleError extends Error {}
export class ShopifyAdminLoadingError extends Error {}
export class ShopifyRecoverySettingsError extends Error {}
export class StudioPreviewQuotaError extends Error {}

type ShopifyCaptureSessionError = ShopifyRecordingLocaleError | ShopifyAdminLoadingError | ShopifyRecoverySettingsError;

export function isShopifyCaptureSessionError(error: unknown): error is ShopifyCaptureSessionError {
  return error instanceof ShopifyRecordingLocaleError || error instanceof ShopifyAdminLoadingError ||
    error instanceof ShopifyRecoverySettingsError;
}

export function studioPreviewFailure(message: string, plan: OutreachPlan) {
  if (/\bHTTP\s+429\b.*\bQUOTA_EXCEEDED\b/i.test(message)) {
    return new StudioPreviewQuotaError(
      `Commerce Studio could not start another preview for ${plan.store.domain} (HTTP 429 · QUOTA_EXCEEDED). This shop’s remaining videos are deferred until you rerun with preview capacity available.`,
    );
  }
  return new Error(message);
}

function studioPage(plan: OutreachPlan, demoLocale?: DocumentationLocale) {
  const url = new URL('/preview', plan.store.studio);
  if (plan.store.shopId) url.searchParams.set('shopId', plan.store.shopId);
  if (demoLocale) url.searchParams.set('demoLocale', demoLocale);
  return url.href;
}

function adminPage(plan: OutreachPlan, path: string) {
  const url = new URL(path.startsWith('/wp-admin/') ? path : `${plan.store.admin}${path}`, plan.store.admin);
  if (plan.platform === 'shopify') url.searchParams.set('locale', shopifyAccountLanguage(plan.locale));
  return url.href;
}

export function shopifyRecoverySettingsUrl(plan: OutreachPlan) {
  return adminPage(plan, plan.store.recoveryPath);
}

async function assertLocale(page: Page, expected: string) {
  await page.locator('html[lang]').waitFor({ state: 'attached' });
  const actual = await page.locator('html').getAttribute('lang');
  if (!matchesWooDemoLanguage(actual, expected)) {
    throw new Error(`Admin rendered in ${actual ?? 'an unknown language'}, expected ${expected}.`);
  }
}

export async function screenshot(locator: Locator) {
  return locator.screenshot({ animations: 'disabled', timeout: 20_000 });
}

async function openWooProfile(page: Page, plan: OutreachPlan) {
  const target = adminPage(plan, '/wp-admin/profile.php');
  const response = await page.goto(target, navigation);
  if (response && !response.ok()) {
    throw new Error(`The WooCommerce demo account page returned HTTP ${response.status()}. Check that the demo tunnel is available.`);
  }
  const actual = new URL(page.url());
  const origin = new URL(target).origin;
  if (actual.origin === origin && actual.pathname === '/wp-login.php') {
    throw new WooRecordingLoginError('Sign in to the WooCommerce demo account with --auth --platform woocommerce.');
  }
  if (actual.origin !== origin || actual.pathname !== '/wp-admin/profile.php') {
    throw new Error(`The WooCommerce profile opened ${actual.origin} instead of the demo store’s Users → Profile page. Check the WordPress dashboard and tunnel URL.`);
  }
  const locale = page.locator('select#locale');
  await locale.waitFor({ state: 'visible' });
  return locale;
}

async function saveWooProfile(page: Page, plan: OutreachPlan, value: string) {
  const locale = await openWooProfile(page, plan);
  if (await locale.inputValue() === value) return;
  await locale.selectOption(value);
  await Promise.all([
    page.waitForNavigation(navigation),
    page.locator('#your-profile #submit').click(),
  ]);
  if (await (await openWooProfile(page, plan)).inputValue() !== value) {
    throw new Error('WordPress did not save the recording account’s language.');
  }
}

async function withWooRecordingLanguage<T>(page: Page, plan: OutreachPlan, capture: (language: string) => Promise<T>) {
  const locale = await openWooProfile(page, plan);
  const original = await locale.inputValue();
  const options = await locale.locator('option').evaluateAll((items) =>
    items.map((item) => (item as HTMLOptionElement).value).filter((value) => value !== 'site-default'));
  const requested = installedWooDemoLanguage(options, plan.wordPressLanguage);
  try {
    await saveWooProfile(page, plan, requested);
    return await capture(requested);
  } finally {
    await saveWooProfile(page, plan, original);
  }
}

type WooOffer = {
  recoveryOfferMode: 'NONE' | 'FIXED' | 'AI_BEST_APPLICABLE';
  selectedDiscountIds: string[];
};
type WooOfferSnapshot = { revision: string; merchant: WooOffer; overrideActive: boolean };

async function wooAdminFetch<T>(page: Page, path: string, data?: WooOffer) {
  return page.evaluate(async (options) => {
    const { wp } = window as Window & {
      wp?: { apiFetch?: (request: typeof options) => Promise<unknown> };
    };
    if (!wp?.apiFetch) throw new Error('The WooCommerce Recovery Settings API is unavailable.');
    try {
      return await wp.apiFetch(options);
    } catch (error) {
      const response = error as { code?: string; data?: { status?: number } };
      throw new Error(`WooCommerce Recovery Settings request failed (${response.code ?? response.data?.status ?? 'unknown error'}).`);
    }
  }, { path, method: data ? 'PUT' : 'GET', ...(data ? { data } : {}) }) as Promise<T>;
}

async function openWooRecoverySettings(page: Page, plan: OutreachPlan) {
  const target = adminPage(plan, plan.store.recoveryPath);
  await page.goto(target, navigation);
  if (new URL(page.url()).origin !== plan.store.admin) {
    throw new Error('Recovery Settings opened outside the WooCommerce demo store.');
  }
  await page.locator('#recovery-offer').waitFor({ state: 'visible', timeout: 20_000 });
}

export async function findSyncedWooCoupon(page: Page, couponCode: string) {
  const query = new URLSearchParams({ limit: '25', search: couponCode });
  const catalogue = await wooAdminFetch<{ items: { id: string; code: string | null }[] }>(page, `${wooCataloguePath}?${query}`);
  const matches = catalogue.items.filter(({ code }) => code?.toUpperCase() === couponCode);
  if (matches.length !== 1 || !/^[A-Za-z0-9_-]{1,128}$/.test(matches[0]!.id)) {
    throw new Error(`${couponCode} is not uniquely available in Moda Interact’s synced coupon catalogue.`);
  }
  return matches[0]!.id;
}

export async function verifyWooCouponCatalogue(context: BrowserContext, plans: OutreachPlan[]) {
  const page = await context.newPage();
  try {
    await openWooRecoverySettings(page, plans[0]!);
    const missing: string[] = [];
    for (const { couponCode } of plans) {
      try {
        await findSyncedWooCoupon(page, couponCode);
        console.log(`Found ${couponCode} in Moda Interact.`);
      } catch (error) {
        missing.push(`${couponCode}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (missing.length) throw new Error(`Could not verify ${missing.length} WooCommerce coupons.\n${missing.join('\n')}`);
  } finally {
    await page.close();
  }
}

function sameWooOffer(left: WooOffer, right: WooOffer) {
  return left.recoveryOfferMode === right.recoveryOfferMode &&
    JSON.stringify([...left.selectedDiscountIds].sort()) === JSON.stringify([...right.selectedDiscountIds].sort());
}

export async function withWooCouponOffer<T>(page: Page, couponId: string, record: () => Promise<T>) {
  const original = await wooAdminFetch<WooOfferSnapshot>(page, wooOfferPath);
  if (original.overrideActive) throw new Error('The demo store has an administrator offer override.');
  const draft: WooOffer = { recoveryOfferMode: 'FIXED', selectedDiscountIds: [couponId] };
  if (sameWooOffer(original.merchant, draft)) return record();

  let saved: WooOfferSnapshot | undefined;
  try {
    saved = await wooAdminFetch<WooOfferSnapshot>(page, wooOfferPath, draft);
    if (saved.overrideActive || !sameWooOffer(saved.merchant, draft)) {
      throw new Error('Moda Interact did not confirm the single demo coupon selection.');
    }
    return await record();
  } finally {
    const current = await wooAdminFetch<WooOfferSnapshot>(page, wooOfferPath);
    if (!sameWooOffer(current.merchant, original.merchant)) {
      if (!sameWooOffer(current.merchant, draft) || (saved && current.revision !== saved.revision)) {
        throw new Error('The demo store offer changed during recording. Check the current Recovery Settings before retrying.');
      }
      const restored = await wooAdminFetch<WooOfferSnapshot>(page, wooOfferPath, original.merchant);
      if (!sameWooOffer(restored.merchant, original.merchant)) {
        throw new Error('Moda Interact did not confirm restoration of the demo store’s offer settings.');
      }
    }
  }
}

async function makeWooCouponFormLocalized(page: Page, plan: OutreachPlan, language: string) {
  const englishAmount = page.locator('#woocommerce-coupon-data').getByText('Coupon amount', { exact: true });
  if (plan.locale === 'en' || !await englishAmount.isVisible()) return;
  const editorUrl = page.url();
  await page.goto(new URL('/wp-admin/update-core.php?force-check=1', plan.store.admin).href, navigation);
  const form = page.locator('form[name="upgrade-translations"]');
  const row = form.locator('#update-translations-table tbody tr')
    .filter({ has: page.locator('strong').filter({ hasText: /^WooCommerce$/ }) }).filter({ hasText: language });
  if (await row.count() === 1) {
    const translationId = await row.locator('input[name="checked[]"]').inputValue();
    const nonce = await form.locator('input[name="_wpnonce"]').inputValue();
    const response = await page.request.post(new URL('/wp-admin/update-core.php?action=do-translation-upgrade', plan.store.admin).href, {
      form: { 'translations[]': translationId, 'checked[]': translationId, _wpnonce: nonce },
      timeout: 60_000,
    });
    if (!response.ok()) throw new Error(`WordPress could not install the ${language} WooCommerce translation (HTTP ${response.status()}).`);
    await page.goto(editorUrl, navigation);
    await page.locator('#coupon_amount').waitFor({ state: 'visible' });
    await assertLocale(page, plan.wordPressLanguage);
    if (!await englishAmount.isVisible()) return;
  }
  throw new Error(`Install the WooCommerce translation for ${language} and rerun this locale.`);
}

export function selectWooCouponProduct(element: Element, product: DemoProduct) {
  const select = element as HTMLSelectElement;
  const value = String(product.id);
  if (!Array.from(select.options).some((option) => option.value === value)) {
    // SelectWoo uses the underlying options to render selected AJAX products.
    select.add(new Option(product.name, value));
  }
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

async function verifyWooCouponProduct(select: Locator, product: DemoProduct, couponCode: string) {
  const selected = await select.locator('option:checked').evaluateAll((options) =>
    options.map((option) => (option as HTMLOptionElement).value));
  if (selected.length !== 1 || selected[0] !== String(product.id)) {
    throw new Error(`WooCommerce coupon ${couponCode} must apply only to ${product.name} (#${product.id}).`);
  }
}

export function wooCouponAmount(value: string, decimalPoint: string) {
  const trimmed = value.trim().replace(/\s*%$/, '');
  const normalized = decimalPoint === ',' ? trimmed.replace(',', '.') : trimmed;
  return /^\d+(?:\.\d+)?$/.test(normalized) ? Number(normalized) : NaN;
}

async function verifyWooCouponTerms(page: Page, couponCode: string) {
  const [title, discount, amount] = await Promise.all([
    page.locator('#title').inputValue(),
    page.locator('#discount_type').inputValue(),
    page.locator('#coupon_amount').evaluate((element) => {
      const input = element as HTMLInputElement;
      const admin = (window as Window & {
        woocommerce_admin?: { decimal_point?: string; mon_decimal_point?: string };
      }).woocommerce_admin;
      const separator = input.classList.contains('wc_input_price') ? admin?.mon_decimal_point : admin?.decimal_point;
      return { raw: input.value, separator: separator ?? '.' };
    }),
  ]);
  if (title.trim().toUpperCase() !== couponCode || discount !== 'percent' || wooCouponAmount(amount.raw, amount.separator) !== 10) {
    throw new Error(`WooCommerce coupon ${couponCode} must have a 10% percentage discount. Read code ${JSON.stringify(title)}, type ${JSON.stringify(discount)}, amount ${JSON.stringify(amount.raw)}.`);
  }
}

export async function captureWooCouponScene(context: BrowserContext, plan: OutreachPlan, product: DemoProduct) {
  const page = await context.newPage();
  const couponCode = plan.couponCode;
  try {
    return await withWooRecordingLanguage(page, plan, async (language) => {
      const search = new URL(adminPage(plan, plan.store.couponPath));
      search.searchParams.set('s', couponCode);
      await page.goto(search.href, navigation);
      await assertLocale(page, plan.wordPressLanguage);
      const existing = page.locator('a.row-title').filter({ hasText: new RegExp(`^${couponCode}$`, 'i') });
      const count = await existing.count();
      if (count > 1) throw new Error(`WooCommerce has multiple coupons named ${couponCode}.`);
      const creating = count === 0;
      if (creating) {
        await page.locator('a.page-title-action[href*="post_type=shop_coupon"]').click();
      } else {
        await existing.click();
      }

      const editor = page.locator('#woocommerce-coupon-data');
      await editor.waitFor({ state: 'visible' });
      await assertLocale(page, plan.wordPressLanguage);
      await makeWooCouponFormLocalized(page, plan, language);

      const title = page.locator('#title');
      const discount = page.locator('#discount_type');
      const amount = page.locator('#coupon_amount');
      const status = page.locator('#original_post_status');
      const productSelect = page.locator('select[name="product_ids[]"]');
      const restrictionTab = page.locator('li.usage_restriction_options a');
      const originalStatus = await status.inputValue();
      const needsPublishing = ['auto-draft', 'draft', 'pending'].includes(originalStatus);
      if (!needsPublishing && originalStatus !== 'publish') {
        throw new Error(`WooCommerce coupon ${couponCode} has status ${JSON.stringify(originalStatus)}. Expected a draft or published coupon.`);
      }
      if (needsPublishing) {
        if (!creating) console.log(`Resuming the WooCommerce draft for ${couponCode}.`);
        await title.fill(couponCode);
        await restrictionTab.click();
        await productSelect.evaluate(selectWooCouponProduct, product);
        await page.locator('select[name="product_ids[]"] + .select2 .select2-selection__choice')
          .filter({ hasText: product.name }).waitFor({ state: 'visible', timeout: 10_000 });
        await page.locator('a[href="#general_coupon_data"]').click();
        await discount.selectOption('percent');
        await amount.fill('10');
        await amount.blur();
      }

      await verifyWooCouponTerms(page, couponCode);
      await verifyWooCouponProduct(productSelect, product, couponCode);
      const general = await screenshot(page.locator('#poststuff'));
      await restrictionTab.click();
      const restriction = await screenshot(editor);
      if (needsPublishing) {
        await Promise.all([
          page.waitForNavigation(navigation),
          page.locator('#publish').click(),
        ]);
      }
      const saved = new URL(page.url());
      const couponId = saved.searchParams.get('post');
      if (saved.origin !== plan.store.admin || saved.pathname !== '/wp-admin/post.php' ||
          !couponId || !/^\d+$/.test(couponId) || await status.inputValue() !== 'publish') {
        throw new Error(`WooCommerce did not confirm that ${couponCode} was published.`);
      }
      if (needsPublishing) {
        await verifyWooCouponTerms(page, couponCode);
        await verifyWooCouponProduct(productSelect, product, couponCode);
      }
      return { couponCode, couponId, general, restriction };
    });
  } finally {
    await page.close();
  }
}

async function validateSelection(offer: Locator) {
  const selected = offer.getByRole('checkbox', { checked: true });
  await selected.filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 25_000 }).catch(() => {
    throw new Error(`Select and save only ${coupon} in the demo store’s Recovery Settings before recording.`);
  });
  const chosen = offer.getByRole('checkbox', { name: code, checked: true });
  if (await selected.count() !== 1 || await chosen.count() !== 1) {
    throw new Error(`Select and save only ${coupon} in the demo store’s Recovery Settings before recording.`);
  }
  return chosen;
}

async function screenshotShopifyOffer(page: Page, offer: Locator, selected: Locator) {
  const couponCard = selected.locator('xpath=ancestor::label[1]');
  await offer.evaluate((element) => element.scrollIntoView({ block: 'start', behavior: 'instant' }));
  await couponCard.scrollIntoViewIfNeeded({ timeout: 20_000 });

  // Capture the visible portion of the panel in the top-level viewport. An
  // element screenshot of the full section can extend outside the embedded app.
  const [frame, panel, card] = await Promise.all([
    page.locator(shopifyAppFrame).boundingBox(),
    offer.boundingBox(),
    couponCard.boundingBox(),
  ]);
  const viewport = page.viewportSize();
  if (!frame || !panel || !card || !viewport) {
    throw new Error('Could not measure the Shopify recovery offer in the recording viewport.');
  }
  const x = Math.max(0, frame.x, panel.x);
  const y = Math.max(0, frame.y, panel.y);
  const right = Math.min(viewport.width, frame.x + frame.width, panel.x + panel.width);
  const bottom = Math.min(viewport.height, frame.y + frame.height, panel.y + panel.height);
  if (right <= x || bottom <= y || card.x < x || card.y < y ||
      card.x + card.width > right || card.y + card.height > bottom) {
    throw new Error(`The selected ${coupon} card did not fit in the visible Shopify recovery offer.`);
  }
  return page.screenshot({
    clip: { x, y, width: right - x, height: bottom - y },
    animations: 'disabled',
    timeout: 20_000,
  });
}

async function captureSelectedShopifyOffer(page: Page, offer: Locator) {
  for (let attempt = 1; ; attempt++) {
    const selected = await validateSelection(offer);
    try {
      return await screenshotShopifyOffer(page, offer, selected);
    } catch (error) {
      if (attempt === 3 || !(error instanceof Error) || !error.message.includes('Element is not attached to the DOM')) {
        throw error;
      }
      console.log('Shopify refreshed the recovery offer during capture. Checking the selected coupon again.');
    }
  }
}

async function openLocalizedShopifyAdmin(
  page: Page, plan: OutreachPlan, path: string, waitForAccountLocale = false,
) {
  const url = adminPage(plan, path);
  const authCommand = `--auth --platform shopify --locale ${plan.locale}`;
  const isRecoverySettings = path === plan.store.recoveryPath;
  const target = isRecoverySettings ? 'Recovery Settings' : 'Shopify Discounts';
  const ready = page.locator(isRecoverySettings ? shopifyAppFrame : '#AppFrameMain');
  const retryDelays = waitForAccountLocale ? shopifyAccountLocaleRetryDelays : shopifyLocaleRetryDelays;
  const localeDeadline = waitForAccountLocale ? performance.now() + shopifyAccountLocaleWaitMs : Infinity;
  let reportedWait = false;
  let actual: string | null = null;
  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    if (performance.now() >= localeDeadline) break;
    try {
      await page.goto(url, navigation);
      if (!isShopifyAdmin(page, plan)) {
        throw new ShopifyRecordingLocaleError(`The Shopify recording session left the demo store while opening ${target}. Run ${authCommand} to check it.`);
      }
      await ready.waitFor({ state: 'visible', timeout: 30_000 });
    } catch (cause) {
      if (!(cause instanceof errors.TimeoutError)) throw cause;
      if (attempt === 0) {
        console.warn(`Shopify did not finish opening ${target}. Retrying the page once.`);
        continue;
      }
      const location = new URL(page.url());
      const lastPage = isShopifyAdmin(page, plan) ? location.pathname : location.origin;
      throw new ShopifyAdminLoadingError(`Shopify did not finish opening ${target}. Last page was ${lastPage}. Retry the recording in visible Chrome.`, { cause });
    }
    actual = await page.locator('html').getAttribute('lang');
    if (matchesWooDemoLanguage(actual, plan.locale)) return;
    const delay = retryDelays[attempt];
    const remaining = localeDeadline - performance.now();
    if (delay === undefined || remaining <= 0) break;
    if (waitForAccountLocale && !reportedWait) {
      console.log(`Waiting for Shopify Admin to render ${plan.locale}. ${target} is still in ${actual ?? 'an unknown language'}.`);
      reportedWait = true;
    }
    await page.waitForTimeout(Math.min(delay, remaining));
  }
  throw new ShopifyRecordingLocaleError(`Shopify Admin rendered in ${actual ?? 'an unknown language'}, expected ${plan.locale}, while opening ${target}.`);
}

export async function verifyShopifyRecordingLocale(context: BrowserContext, plan: OutreachPlan) {
  const page = await context.newPage();
  try {
    await openLocalizedShopifyAdmin(page, plan, plan.store.couponPath);
    await verifyShopifyDiscountProduct(page, plan);
    await openShopifyRecoveryOffer(page, plan);
  } finally {
    await page.close();
  }
}

async function openShopifyRecoveryOffer(page: Page, plan: OutreachPlan, waitForAccountLocale = false): Promise<Locator> {
  await openLocalizedShopifyAdmin(page, plan, plan.store.recoveryPath, waitForAccountLocale);
  const merchant = page.frameLocator(shopifyAppFrame);
  const labels = shopifyRecoveryLabels[plan.locale];
  const heading = merchant.getByRole('heading', { name: labels.title, exact: true });
  const offer = heading.locator('xpath=ancestor::section[1]');
  // The app document declares English for every locale. Check the translated content in the capture.
  try {
    await heading.waitFor({ state: 'visible', timeout: 45_000 });
    await offer.getByText(labels.fixedDiscount, { exact: true }).waitFor({ state: 'visible', timeout: 10_000 });
  } catch (cause) {
    if (!(cause instanceof errors.TimeoutError)) throw cause;
    throw new ShopifyRecoverySettingsError(
      `The embedded Shopify Recovery Settings did not show both “${labels.title}” and “${labels.fixedDiscount}” for ${plan.locale}. ` +
      `Run --auth --platform shopify --locale ${plan.locale} to verify the localized app.`,
      { cause },
    );
  }
  return offer;
}

export async function captureShopifyScreens(
  context: BrowserContext, plan: OutreachPlan, { waitForAccountLocale = false } = {},
) {
  const page = await context.newPage();
  try {
    await openLocalizedShopifyAdmin(page, plan, plan.store.couponPath, waitForAccountLocale);
    await verifyShopifyDiscountProduct(page, plan);
    const creation = [await screenshot(page.locator('#AppFrameMain'))];

    const offer = await openShopifyRecoveryOffer(page, plan, waitForAccountLocale);
    return { creation, settings: await captureSelectedShopifyOffer(page, offer) };
  } finally {
    await page.close();
  }
}

async function openShopifyAccount(session: ShopifyRecordingSession, plan: OutreachPlan) {
  const originalPages = new Set(session.context.pages());
  const close = async () => {
    await Promise.all(session.context.pages().filter((page) => !originalPages.has(page)).map((page) => page.close()));
  };
  try {
    const account = await session.context.newPage();
    const signedIn = await openShopifyDemoAccount(account, plan).catch((error: unknown) => {
      if (!(error instanceof ShopifyAdminLoadingError)) throw error;
      throw new ShopifyAccountPreferencesError(error.message, { cause: error });
    });
    if (!signedIn) {
      throw new ShopifyAccountPreferencesError('The Shopify session did not open the demo store. Run --auth --platform shopify to check it.');
    }
    return { account, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function withShopifyAccount<T>(
  session: ShopifyRecordingSession, plan: OutreachPlan, operation: (page: Page) => Promise<T>,
) {
  const { account, close } = await openShopifyAccount(session, plan);
  try {
    return await operation(account);
  } finally {
    await close();
  }
}

export async function openShopifyRecordingWindow(session: ShopifyRecordingSession, plan: OutreachPlan) {
  const { account, close } = await openShopifyAccount(session, plan);
  try {
    const preferences = await openShopifyEditorPreferences(account);
    return {
      async capture(next: OutreachPlan) {
        await preferences.apply(next.locale);
        return captureShopifyScreens(session.context, next, { waitForAccountLocale: true });
      },
      async close() {
        try {
          await preferences.restore();
        } finally {
          await close();
        }
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function withShopifyRecordingLanguage<T>(
  session: ShopifyRecordingSession, plan: OutreachPlan, operation: () => Promise<T>,
  onRestoreFailure?: (error: ShopifyPreferenceRestoreError) => void,
) {
  return withShopifyAccount(session, plan, async (account) => {
    const language = await prepareShopifyEditorLanguage(account, plan.locale);
    try {
      await language?.apply();
      return await operation();
    } finally {
      try {
        await language?.restore();
      } catch (error) {
        if (!onRestoreFailure || !(error instanceof ShopifyPreferenceRestoreError)) throw error;
        onRestoreFailure(error);
      }
    }
  });
}

export async function captureShopifyMerchant(
  session: ShopifyRecordingSession, plan: OutreachPlan,
  options: {
    captureVerifiedProfile?: () => Promise<Awaited<ReturnType<typeof captureShopifyScreens>> | undefined>;
    refreshAndCapture?: ((error: ShopifyCaptureSessionError) => ReturnType<typeof captureShopifyScreens>) | undefined;
    onRestoreFailure?: (error: ShopifyPreferenceRestoreError) => void;
  } = {},
) {
  try {
    return await captureShopifyScreens(session.context, plan);
  } catch (error) {
    if (!isShopifyCaptureSessionError(error)) throw error;
  }
  return withShopifyRecordingLanguage(session, plan, async () => {
    const savedCapture = await options.captureVerifiedProfile?.();
    if (savedCapture) return savedCapture;
    const localized = await session.openCaptureContext(plan.locale);
    const refreshAndCapture = options.refreshAndCapture;
    let sessionError: ShopifyCaptureSessionError;
    try {
      return await captureShopifyScreens(localized, plan);
    } catch (error) {
      if (!refreshAndCapture || !isShopifyCaptureSessionError(error)) throw error;
      sessionError = error;
    } finally {
      await localized.close();
    }
    if (sessionError instanceof ShopifyRecordingLocaleError) {
      // Accounts may have refreshed Admin in the signed-in browser after its state was copied.
      console.log('Rechecking the signed-in Shopify session after saving the requested language.');
      try {
        return await captureShopifyScreens(session.context, plan);
      } catch (error) {
        if (!isShopifyCaptureSessionError(error)) throw error;
        sessionError = error;
      }
    }
    return await refreshAndCapture(sessionError);
  }, options.onRestoreFailure);
}

export async function restoreShopifyRecordingLanguage(session: ShopifyRecordingSession, plan: OutreachPlan) {
  await withShopifyAccount(session, plan, async (account) => {
    const language = await prepareShopifyEditorLanguage(account, plan.locale);
    try {
      await language?.apply();
    } catch (error) {
      await language?.restore();
      throw error;
    }
  });
}

export async function captureWooMerchant<T>(
  context: BrowserContext, plan: OutreachPlan, scene: Awaited<ReturnType<typeof loadWooCouponScene>>,
  preview: () => Promise<T>,
) {
  const page = await context.newPage();
  try {
    return await withWooRecordingLanguage(page, plan, async () => {
      await page.goto(adminPage(plan, `/wp-admin/post.php?post=${scene.couponId}&action=edit`), navigation);
      await page.locator('#coupon_amount').waitFor({ state: 'visible' });
      await verifyWooCouponTerms(page, plan.couponCode);
      await page.locator('li.usage_restriction_options a').click();
      await verifyWooCouponProduct(page.locator('select[name="product_ids[]"]'), scene.product, plan.couponCode);
      if (await page.locator('#original_post_status').inputValue() !== 'publish') {
        throw new Error(`WooCommerce coupon ${plan.couponCode} is no longer published.`);
      }

      await openWooRecoverySettings(page, plan);
      const id = await findSyncedWooCoupon(page, plan.couponCode);
      return withWooCouponOffer(page, id, async () => {
        await openWooRecoverySettings(page, plan);
        await assertLocale(page, plan.wordPressLanguage);
        const offer = page.locator('#recovery-offer');
        const filter = offer.locator('form.moda-coupon-preview__filters');
        await filter.locator('input[type="search"]').fill(plan.couponCode);
        await filter.locator('button[type="submit"]').click();
        const chosen = offer.locator(`.moda-coupon-preview__results input[value="${id}"]:checked`);
        await chosen.waitFor({ state: 'visible', timeout: 20_000 });
        const settings = await screenshot(offer);
        const studio = await preview();
        return { merchant: { creation: scene.creation, settings }, studio };
      });
    });
  } finally {
    await page.close();
  }
}

export async function verifyWooRecordingLogin(context: BrowserContext, plan: OutreachPlan) {
  const page = await context.newPage();
  try {
    await openWooProfile(page, plan);
  } finally {
    await page.close();
  }
}

function isShopifyAdmin(page: Page, plan: OutreachPlan) {
  const expected = new URL(plan.store.admin);
  const actual = new URL(page.url());
  return actual.origin === expected.origin &&
    (actual.pathname === expected.pathname || actual.pathname.startsWith(`${expected.pathname}/`));
}

export async function openRecordingLogin(
  context: BrowserContext,
  plans: OutreachPlan[],
  targets: { studio: boolean; woocommerce: boolean },
) {
  const logins: { name: string; page: Page; ready: () => Promise<boolean> }[] = [];
  if (targets.studio) {
    const studio = await context.newPage();
    await studio.goto(studioPage(plans[0]!), navigation);
    logins.push({
      name: 'Commerce Studio Test',
      page: studio,
      ready: () => studio.getByRole('combobox', { name: 'Authoring shop' })
        .or(studio.getByRole('link', { name: 'Test Conversations', exact: true })).first().isVisible(),
    });
  }
  const wooPlan = targets.woocommerce ? plans.find(({ platform }) => platform === 'woocommerce') : undefined;
  if (wooPlan) {
    const page = await context.newPage();
    await page.goto(adminPage(wooPlan, '/wp-admin/profile.php'), navigation);
    logins.push({
      name: 'WooCommerce',
      page,
      ready: async () => {
        const current = new URL(page.url());
        if (current.origin !== wooPlan.store.admin || !current.pathname.startsWith('/wp-admin/')) return false;
        if (current.pathname !== '/wp-admin/profile.php') await openWooProfile(page, wooPlan);
        return page.locator('select#locale').isVisible();
      },
    });
  }
  return logins;
}

export async function hasShopifyRecordingLogin(context: BrowserContext, plan: OutreachPlan) {
  const page = await context.newPage();
  try {
    return await openShopifyDemoAccount(page, plan);
  } finally {
    await page.close();
  }
}

async function verifyShopifyDiscountProduct(page: Page, plan: OutreachPlan) {
  const product = page.locator('#AppFrameMain').getByText(plan.store.product, { exact: true }).first();
  try {
    await product.waitFor({ state: 'visible', timeout: 35_000 });
  } catch (cause) {
    if (!(cause instanceof errors.TimeoutError)) throw cause;
    throw new ShopifyAdminLoadingError(`The Shopify demo discount editor did not show ${plan.store.product}.`, { cause });
  }
}

async function openShopifyDemoAccount(page: Page, plan: OutreachPlan) {
  try {
    await page.goto(`${plan.store.admin}/discounts`, navigation);
    if (!isShopifyAdmin(page, plan)) return false;
    await shopifyAccountMenu(page).waitFor({ state: 'visible', timeout: 20_000 });
  } catch (cause) {
    if (!(cause instanceof errors.TimeoutError)) throw cause;
    if (page.frames().some((frame) => frame.url().startsWith('https://accounts.shopify.com/'))) return false;
    throw new ShopifyAdminLoadingError('The Shopify demo store did not show its account menu.', { cause });
  }
  return isShopifyAdmin(page, plan);
}

export function studioShopLabelMatches(label: string | null, domain: string) {
  const address = label?.split(' · ')[0]?.trim().replace(/^https?:\/\//i, '').replace(/\/$/, '');
  return address === domain;
}

export async function openStudioShop(page: Page, plan: OutreachPlan, demoLocale?: DocumentationLocale) {
  await page.goto(studioPage(plan, demoLocale), navigation);
  const shop = page.locator('#studio-selected-shop');
  await shop.waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {
    throw new Error(`Commerce Studio is unavailable or signed out. Run --auth --studio --platform ${plan.platform}.`);
  });
  const equivalent = (label: string | null) => studioShopLabelMatches(label, plan.store.domain);
  if (!equivalent(await shop.locator('option:checked').textContent())) {
    const options = await shop.locator('option').evaluateAll((rows) => rows.map((row) => ({
      label: row.textContent, id: (row as HTMLOptionElement).value,
    })));
    const matching = options.filter(({ label, id }) => id && equivalent(label));
    if (matching.length !== 1) throw new Error(`Commerce Studio does not list the demo shop ${plan.store.domain}.`);
    const target = new URL(studioPage(plan, demoLocale));
    target.searchParams.set('shopId', matching[0]!.id);
    await page.goto(target.href, navigation);
    if (!equivalent(await shop.locator('option:checked').textContent())) {
      throw new Error(`Commerce Studio did not select ${plan.store.domain}.`);
    }
  }
}

export async function verifyStudioRecordingShop(context: BrowserContext, plan: OutreachPlan) {
  const page = await context.newPage();
  try {
    await openStudioShop(page, plan);
  } finally {
    await page.close();
  }
}

export async function captureStudio(context: BrowserContext, plan: OutreachPlan) {
  const page = await context.newPage();
  try {
    await openStudioShop(page, plan);
    await page.getByRole('button', { name: 'Test checkout recovery', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Initial reminder preview' });
    await panel.getByText(/uses the fake WhatsApp transport/).waitFor({ state: 'visible' });
    await panel.getByRole('combobox', { name: 'Product selection' }).selectOption({ label: 'Enter product IDs' });
    const basket = panel.getByRole('group', { name: 'Preview basket' });
    const productIds = basket.getByRole('textbox', { name: 'Product ID', exact: true });
    await productIds.first().focus();
    const basketSetup = [await screenshot(basket)];
    for (const [index, { productId, quantity }] of plan.store.basket.entries()) {
      if (index > 0) await basket.getByRole('button', { name: 'Add product', exact: true }).click();
      await productIds.nth(index).fill(productId);
      await basket.getByRole('spinbutton', { name: 'Quantity', exact: true }).nth(index).fill(String(quantity));
      basketSetup.push(await screenshot(basket));
    }
    const shopper = panel.getByRole('group', { name: 'Test shopper' });
    await shopper.getByRole('textbox', { name: 'First name' }).fill('Camille');
    await shopper.getByRole('textbox', { name: 'Last name' }).fill('Martin');
    const country = shopper.getByRole('combobox', { name: 'Shopper country' });
    await country.focus();
    const beforeCountry = await screenshot(shopper);
    await country.selectOption(plan.country);
    const phone = shopper.getByRole('textbox', { name: 'Generated test phone number' });
    if (await country.inputValue() !== plan.country || !/^\+\d{7,15}$/.test(await phone.inputValue())) {
      throw new Error(`Commerce Studio did not generate a test shopper number for ${plan.country}.`);
    }
    await phone.focus();
    const shopperSetup = [beforeCountry, await screenshot(shopper)];
    await panel.getByText('Execution settings', { exact: true }).click();
    await panel.getByRole('spinbutton', { name: 'Basket read timeout (ms)' }).fill('30000');
    await panel.getByRole('button', { name: 'Preview initial reminder', exact: true }).click();

    // Begin capturing again when the generated reminder is visible.
    const reminder = panel.getByRole('region', { name: 'WhatsApp reminder preview' });
    const failure = panel.getByRole('alert').filter({ hasText: /HTTP|DEADLINE|UNAVAILABLE|Template:|NO_|COMPLETE:/ });
    await reminder.or(failure).first().waitFor({ state: 'visible', timeout: 140_000 });
    if (!await reminder.isVisible()) throw studioPreviewFailure(await failure.first().innerText(), plan);
    const localeLine = await panel.getByText(/^Initial outreach language:/).textContent();
    const rendered = localeLine?.match(/language:\s*([^\s(]+)\s*\(Shopper phone\)/)?.[1];
    if (!matchesWooDemoLanguage(rendered ?? null, plan.shopperLocale)) {
      throw new Error(`Preview language mismatch for ${plan.country}: ${localeLine ?? 'no language shown'}.`);
    }
    const body = await reminder.innerText();
    const codes: string[] = body.toUpperCase().match(/[A-Z0-9-]+/g) ?? [];
    const products = panel.getByRole('table');
    if (!codes.includes(plan.couponCode) || !await products.getByText(plan.store.product, { exact: true }).isVisible()) {
      throw new Error(`The WhatsApp preview did not show ${plan.couponCode} for a basket containing ${plan.store.product}.`);
    }
    const total = await panel.getByText(/^Preview basket total:/).textContent();
    const merchandise = await panel.getByText(/^(?:Current merchandise|Verified items) subtotal/).textContent();
    const amount = total?.match(/^Preview basket total:\s*(\d+(?:\.\d+)?)\s*$/)?.[1];
    const currency = merchandise?.match(/\b([A-Z]{3})\./)?.[1];
    if (!amount || !currency) throw new Error('Commerce Studio did not show the preview basket value and currency.');
    const basketTotal = new Intl.NumberFormat(plan.locale, { style: 'currency', currency }).format(Number(amount));
    return { basketSetup, shopperSetup, basketTotal, products: await screenshot(products), reminder: await screenshot(reminder) };
  } finally {
    await page.close();
  }
}
