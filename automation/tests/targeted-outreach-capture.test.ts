import { errors, type BrowserContext, type Page } from 'playwright';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DOCUMENTATION_LOCALES, type DocumentationLocale } from '../src/locales.js';
import { ShopifyAccountPreferencesError, ShopifyPreferenceRestoreError } from '../src/video/shopify-editor-language.js';
import {
  captureShopifyMerchant, captureShopifyScreens, captureWooCouponScene, hasShopifyRecordingLogin, openShopifyRecordingWindow, selectWooCouponProduct, ShopifyAdminLoadingError, verifyShopifyRecordingLocale, verifyWooRecordingLogin, WooRecordingLoginError,
  findSyncedWooCoupon, studioPreviewFailure, StudioPreviewQuotaError, studioShopLabelMatches, withWooCouponOffer, wooCouponAmount,
} from '../src/video/targeted-outreach-capture.js';
import { targetedOutreachPlan } from '../src/video/targeted-outreach-config.js';
import { conversationRecordingPlan } from '../src/video/targeted-outreach-conversation.js';
import { readingHoldFrames, studioScrollOffsets } from '../src/video/targeted-outreach-viewport.js';
import { VIDEO_OUTPUT_FPS } from '../src/video/video-quality.js';

const language = vi.hoisted(() => ({ apply: vi.fn(), restore: vi.fn() }));
const windowPreferences = vi.hoisted(() => ({ apply: vi.fn(), restore: vi.fn() }));
vi.mock('../src/video/shopify-editor-language.js', async (original) => ({
  ...await original<typeof import('../src/video/shopify-editor-language.js')>(),
  prepareShopifyEditorLanguage: vi.fn(async () => language),
  openShopifyEditorPreferences: vi.fn(async () => windowPreferences),
}));

it('uses a different shopper language from the merchant’s admin and narration across all locales', () => {
  for (const locale of DOCUMENTATION_LOCALES) {
    for (const platform of ['shopify', 'woocommerce'] as const) {
      const plan = targetedOutreachPlan(platform, locale);
      expect(new Intl.Locale(plan.shopperLocale).language).not.toBe(new Intl.Locale(locale).language);
      expect(plan.scenes[2]?.text).toContain(plan.market);
    }
  }
});

it('reuses the German–Finnish market on Studio Test and Production without changing the outreach plan', () => {
  const shopify = targetedOutreachPlan('shopify', 'de');
  const woo = targetedOutreachPlan('woocommerce', 'de');
  const pilot = conversationRecordingPlan(shopify, 'test');
  const production = conversationRecordingPlan(woo, 'production');
  expect(pilot).toMatchObject({
    locale: 'de', country: 'FI', shopperLocale: 'fi',
    store: { studio: 'https://commerce-test.modainteract.com', basket: shopify.store.basket },
  });
  expect(production.store).toMatchObject({
    studio: 'https://commerce.modainteract.com', basket: [{ productId: '72', quantity: 1 }],
  });
  expect(woo.store.basket).toEqual([]);
  expect(pilot.scenes).toHaveLength(8);
  expect(pilot.scenes).not.toEqual(shopify.scenes);
});

it('holds short chat messages for five seconds and gives longer translations extra time', () => {
  expect(readingHoldFrames('Kiitos!', 'fi')).toBe(5 * VIDEO_OUTPUT_FPS);
  expect(readingHoldFrames('Das ist eine etwas längere Nachricht. '.repeat(6), 'de')).toBeGreaterThan(15 * VIDEO_OUTPUT_FPS);
});

it('eases nested scroll areas to their exact destinations in either direction', () => {
  const offsets = studioScrollOffsets([28, 580], [410, 70]);
  expect(offsets.at(-1)).toEqual([410, 70]);
  expect(offsets[0]![0]! - 28).toBeLessThan(382 / offsets.length);
  for (const [index, [transcript, page]] of offsets.slice(1).entries()) {
    expect(transcript).toBeGreaterThanOrEqual(offsets[index]![0]!);
    expect(page).toBeLessThanOrEqual(offsets[index]![1]!);
  }
  expect(studioScrollOffsets([28, 580], [28, 580])).toEqual([]);
});

function testSession(adminLocale: string, locale: DocumentationLocale = 'de') {
  const plan = targetedOutreachPlan('shopify', locale);
  const pixel = Buffer.from('screenshot');
  const element = {
    waitFor: vi.fn(async () => undefined),
    getAttribute: vi.fn(async () => adminLocale),
    screenshot: vi.fn(async () => pixel),
    scrollIntoViewIfNeeded: vi.fn(async () => undefined),
    evaluate: vi.fn(async () => undefined),
    boundingBox: vi.fn(async () => ({ x: 350, y: 75, width: 950, height: 550 })),
    first: vi.fn(() => element),
    locator: vi.fn(() => element),
    filter: vi.fn(() => element),
    getByRole: vi.fn(() => element),
    getByText: vi.fn(() => element),
    count: vi.fn(async () => 1),
  };
  const accountPage = {
    goto: vi.fn((_url: string) => undefined),
    url: vi.fn(() => `${plan.store.admin}/discounts`),
    locator: vi.fn(() => element),
    frames: () => [],
    close: vi.fn(),
  };
  const accountPages: typeof accountPage[] = [];
  const context = {
    pages: () => accountPages,
    newPage: vi.fn(async () => {
      accountPages.push(accountPage);
      return accountPage;
    }),
  } as unknown as BrowserContext;
  const capturePage = {
    close: vi.fn(),
    goto: vi.fn(),
    url: () => plan.store.admin,
    waitForTimeout: vi.fn(),
    locator: vi.fn(() => element),
    getByText: () => element,
    frameLocator: () => element,
    screenshot: vi.fn(async () => pixel),
    viewportSize: () => ({ width: 1600, height: 900 }),
  };
  const localized = {
    newPage: vi.fn(async () => capturePage),
    close: vi.fn(),
  };
  const openCaptureContext = vi.fn(async () => localized as unknown as BrowserContext);
  return { plan, pixel, accountPage, capturePage, element, localized, session: { context, openCaptureContext, close: vi.fn() } };
}

describe('Shopify targeted outreach recording', () => {
  beforeEach(() => vi.clearAllMocks());

  it('captures more than one locale through the same signed-in Chrome window', async () => {
    const { plan, accountPage, pixel, capturePage, session } = testSession('de-DE');
    const stale = testSession('en-GB', 'fi');
    const french = testSession('fr-FR', 'fr');
    const recording = await openShopifyRecordingWindow(session, plan);
    vi.mocked(session.context.newPage)
      .mockResolvedValueOnce(capturePage as unknown as Page)
      .mockResolvedValueOnce(stale.capturePage as unknown as Page)
      .mockResolvedValueOnce(french.capturePage as unknown as Page);

    await expect(recording.capture(plan)).resolves.toEqual({ creation: [pixel], settings: pixel });
    await expect(recording.capture(stale.plan)).rejects.toThrow('Shopify Admin rendered in en-GB, expected fi');
    await expect(recording.capture(french.plan)).resolves.toEqual({ creation: [pixel], settings: pixel });
    expect(accountPage.goto).toHaveBeenCalledOnce();
    expect(windowPreferences.apply.mock.calls).toEqual([['de'], ['fi'], ['fr']]);
    expect(windowPreferences.restore).not.toHaveBeenCalled();
    expect(session.openCaptureContext).not.toHaveBeenCalled();

    await recording.close();
    expect(windowPreferences.restore).toHaveBeenCalledOnce();
    expect(accountPage.close).toHaveBeenCalledOnce();
  });

  it('allows the reused Shopify Admin window to adopt a locale after 90 seconds', async () => {
    const { plan, capturePage, element, pixel, session } = testSession('nb-NO', 'nb');
    const recording = await openShopifyRecordingWindow(session, plan);
    vi.mocked(session.context.newPage).mockResolvedValueOnce(capturePage as unknown as Page);
    let elapsed = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    capturePage.waitForTimeout.mockImplementation(async (delay: number) => { elapsed += delay; });
    element.getAttribute.mockImplementation(async () => elapsed < 90_000 ? 'ko-KR' : 'nb-NO');

    try {
      await expect(recording.capture(plan)).resolves.toEqual({ creation: [pixel], settings: pixel });
      expect(elapsed).toBe(90_000);
      expect(capturePage.waitForTimeout.mock.calls).toEqual(Array.from({ length: 18 }, () => [5_000]));
      expect(windowPreferences.apply).toHaveBeenCalledExactlyOnceWith('nb');
    } finally {
      clock.mockRestore();
      await recording.close();
    }
  });

  it('verifies sign-in using the account menu on the Discounts list', async () => {
    const { plan, accountPage, element, session } = testSession('en-GB');

    await expect(hasShopifyRecordingLogin(session.context, plan)).resolves.toBe(true);
    expect(accountPage.goto).toHaveBeenCalledExactlyOnceWith(`${plan.store.admin}/discounts`, expect.any(Object));
    expect(accountPage.locator).toHaveBeenCalledExactlyOnceWith('button[aria-controls][commandfor]:has(s-avatar):visible');
    expect(element.getByText).not.toHaveBeenCalled();
    expect(accountPage.close).toHaveBeenCalledOnce();
  });

  it('reports a stalled account menu separately from a sign-in redirect', async () => {
    const { plan, accountPage, element, session } = testSession('en-GB');
    element.waitFor.mockRejectedValueOnce(new errors.TimeoutError('Still loading'));

    await expect(hasShopifyRecordingLogin(session.context, plan)).rejects.toBeInstanceOf(ShopifyAdminLoadingError);
    accountPage.url.mockReturnValue('https://accounts.shopify.com/');
    await expect(hasShopifyRecordingLogin(session.context, plan)).resolves.toBe(false);
    expect(element.waitFor).toHaveBeenCalledOnce();
    expect(accountPage.close).toHaveBeenCalledTimes(2);
  });

  it('signals shared account recovery when the account menu stalls before preferences are edited', async () => {
    const { plan, element, accountPage, session } = testSession('en-GB');
    const currentCapture = testSession('en-GB');
    vi.mocked(session.context.newPage).mockResolvedValueOnce(currentCapture.capturePage as unknown as Page);
    element.waitFor.mockRejectedValueOnce(new errors.TimeoutError('The account menu did not open'));

    await expect(captureShopifyMerchant(session, plan)).rejects.toBeInstanceOf(ShopifyAccountPreferencesError);
    expect(language.apply).not.toHaveBeenCalled();
    expect(accountPage.close).toHaveBeenCalledOnce();
  });

  it('captures matching Shopify pages in the current session without opening personal settings', async () => {
    const { plan, pixel, capturePage, session } = testSession('de-DE');
    vi.mocked(session.context.newPage).mockResolvedValueOnce(capturePage as unknown as Page);

    await expect(captureShopifyMerchant(session, plan)).resolves.toEqual({ creation: [pixel], settings: pixel });
    expect(session.openCaptureContext).not.toHaveBeenCalled();
    expect(language.apply).not.toHaveBeenCalled();
    expect(capturePage.close).toHaveBeenCalledOnce();
  });

  it('clips the offer to the embedded viewport and keeps the selected coupon card in the capture', async () => {
    const { plan, pixel, capturePage, element, localized } = testSession('fi-FI', 'fi');
    element.boundingBox
      .mockResolvedValueOnce({ x: 310, y: 75, width: 1080, height: 800 })
      .mockResolvedValueOnce({ x: 350, y: -15, width: 950, height: 900 })
      .mockResolvedValueOnce({ x: 360, y: 400, width: 350, height: 180 });

    await expect(captureShopifyScreens(localized as unknown as BrowserContext, plan))
      .resolves.toEqual({ creation: [pixel], settings: pixel });

    expect(element.scrollIntoViewIfNeeded).toHaveBeenCalledOnce();
    expect(capturePage.screenshot).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      clip: { x: 350, y: 75, width: 950, height: 800 },
    }));
  });

  it('rejects a screenshot when the selected Shopify coupon card is cut off', async () => {
    const { plan, capturePage, element, localized } = testSession('fi-FI', 'fi');
    element.boundingBox
      .mockResolvedValueOnce({ x: 310, y: 75, width: 1080, height: 800 })
      .mockResolvedValueOnce({ x: 350, y: 75, width: 950, height: 950 })
      .mockResolvedValueOnce({ x: 360, y: 780, width: 350, height: 180 });

    await expect(captureShopifyScreens(localized as unknown as BrowserContext, plan))
      .rejects.toThrow('The selected BONJOUR10 card did not fit');
    expect(capturePage.screenshot).not.toHaveBeenCalled();
  });

  it('rechecks the selected coupon when Shopify replaces its card during capture', async () => {
    const { plan, pixel, capturePage, element, localized } = testSession('ko-KR', 'ko');
    element.scrollIntoViewIfNeeded.mockRejectedValueOnce(new Error('Element is not attached to the DOM'));

    await expect(captureShopifyScreens(localized as unknown as BrowserContext, plan))
      .resolves.toEqual({ creation: [pixel], settings: pixel });

    expect(element.scrollIntoViewIfNeeded).toHaveBeenCalledTimes(2);
    expect(element.count).toHaveBeenCalledTimes(4);
    expect(capturePage.screenshot).toHaveBeenCalledOnce();
  });

  it('opens a localized context after setting the account language and restores the account afterwards', async () => {
    const { plan, pixel, capturePage, element, localized, session } = testSession('de-DE');
    vi.mocked(session.context.newPage).mockResolvedValueOnce(capturePage as unknown as Page);
    element.getAttribute.mockResolvedValueOnce('en-GB').mockResolvedValueOnce('en-GB').mockResolvedValueOnce('en-GB');

    await expect(captureShopifyMerchant(session, plan)).resolves.toEqual({ creation: [pixel], settings: pixel });
    expect(session.openCaptureContext).toHaveBeenCalledExactlyOnceWith('de');
    expect(language.apply.mock.invocationCallOrder[0]).toBeLessThan(session.openCaptureContext.mock.invocationCallOrder[0]!);
    expect(localized.close.mock.invocationCallOrder[0]).toBeLessThan(language.restore.mock.invocationCallOrder[0]!);
  });

  it('retries a stale admin language and restores the account when it cannot record the requested language', async () => {
    const { plan, capturePage, localized, session } = testSession('en-GB');
    vi.mocked(session.context.newPage).mockResolvedValueOnce(capturePage as unknown as Page);

    await expect(captureShopifyMerchant(session, plan)).rejects.toThrow('Shopify Admin rendered in en-GB, expected de');
    expect(capturePage.goto).toHaveBeenCalledTimes(6);
    expect(localized.close).toHaveBeenCalledOnce();
    expect(language.restore).toHaveBeenCalledOnce();
  });

  it('reuses the verified Finnish profile while the Shopify account language is set to Finnish', async () => {
    const { plan, capturePage, pixel, session } = testSession('en-GB', 'fi');
    const verified = testSession('fi-FI', 'fi');
    vi.mocked(session.context.newPage).mockResolvedValueOnce(capturePage as unknown as Page);
    const captureVerifiedProfile = vi.fn(() => captureShopifyScreens(
      verified.localized as unknown as BrowserContext, plan,
    ));

    await expect(captureShopifyMerchant(session, plan, { captureVerifiedProfile }))
      .resolves.toEqual({ creation: [pixel], settings: pixel });

    const captureOrder = captureVerifiedProfile.mock.invocationCallOrder[0]!;
    expect(language.apply.mock.invocationCallOrder[0]).toBeLessThan(captureOrder);
    expect(verified.capturePage.close.mock.invocationCallOrder[0]).toBeLessThan(language.restore.mock.invocationCallOrder[0]!);
    expect(session.openCaptureContext).not.toHaveBeenCalled();
  });

  it('refreshes and captures in the same run before restoring English', async () => {
    const { plan, accountPage, capturePage, pixel, localized, session } = testSession('en-GB', 'fi');
    const refreshed = testSession('fi-FI', 'fi');
    vi.mocked(session.context.newPage)
      .mockResolvedValueOnce(capturePage as unknown as Page)
      .mockResolvedValueOnce(accountPage as unknown as Page)
      .mockResolvedValueOnce(capturePage as unknown as Page);
    const refreshAndCapture = vi.fn(() => captureShopifyScreens(
      refreshed.localized as unknown as BrowserContext, plan,
    ));

    await expect(captureShopifyMerchant(session, plan, {
      captureVerifiedProfile: async () => undefined,
      refreshAndCapture,
    })).resolves.toEqual({ creation: [pixel], settings: pixel });

    expect(refreshAndCapture).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      message: expect.stringContaining('Shopify Admin rendered in en-GB, expected fi'),
    }));
    const refreshOrder = refreshAndCapture.mock.invocationCallOrder[0]!;
    expect(language.apply.mock.invocationCallOrder[0]).toBeLessThan(refreshOrder);
    expect(localized.close.mock.invocationCallOrder[0]).toBeLessThan(refreshOrder);
    expect(refreshed.capturePage.close.mock.invocationCallOrder[0]).toBeLessThan(language.restore.mock.invocationCallOrder[0]!);
  });

  it('captures the requested language from the signed-in session when the copied browser is stale', async () => {
    const { plan, accountPage, capturePage, pixel, localized, session } = testSession('en-GB', 'zh-Hans');
    const signedIn = testSession('zh-CN', 'zh-Hans');
    vi.mocked(session.context.newPage)
      .mockResolvedValueOnce(capturePage as unknown as Page)
      .mockResolvedValueOnce(accountPage as unknown as Page)
      .mockResolvedValueOnce(signedIn.capturePage as unknown as Page);
    const refreshAndCapture = vi.fn();

    await expect(captureShopifyMerchant(session, plan, { refreshAndCapture }))
      .resolves.toEqual({ creation: [pixel], settings: pixel });

    expect(refreshAndCapture).not.toHaveBeenCalled();
    const captureOrder = signedIn.capturePage.goto.mock.invocationCallOrder[0]!;
    expect(language.apply.mock.invocationCallOrder[0]).toBeLessThan(captureOrder);
    expect(localized.close.mock.invocationCallOrder[0]).toBeLessThan(captureOrder);
    expect(signedIn.capturePage.close.mock.invocationCallOrder[0]).toBeLessThan(language.restore.mock.invocationCallOrder[0]!);
  });

  it('refreshes the locale profile when the headless discount page stalls', async () => {
    const { plan, capturePage, pixel, session } = testSession('en-GB', 'fi');
    const stalled = testSession('en-GB', 'fi');
    const refreshed = testSession('fi-FI', 'fi');
    vi.mocked(session.context.newPage).mockResolvedValueOnce(capturePage as unknown as Page);
    session.openCaptureContext.mockResolvedValue(stalled.localized as unknown as BrowserContext);
    stalled.element.waitFor.mockRejectedValue(new errors.TimeoutError('Shopify Discounts did not load'));
    const refreshAndCapture = vi.fn(() => captureShopifyScreens(
      refreshed.localized as unknown as BrowserContext, plan,
    ));

    await expect(captureShopifyMerchant(session, plan, { refreshAndCapture }))
      .resolves.toEqual({ creation: [pixel], settings: pixel });

    expect(refreshAndCapture).toHaveBeenCalledExactlyOnceWith(expect.any(ShopifyAdminLoadingError));
    expect(stalled.capturePage.goto).toHaveBeenCalledTimes(2);
    expect(stalled.localized.close.mock.invocationCallOrder[0]).toBeLessThan(refreshAndCapture.mock.invocationCallOrder[0]!);
    expect(refreshed.capturePage.close.mock.invocationCallOrder[0]).toBeLessThan(language.restore.mock.invocationCallOrder[0]!);
  });

  it('refreshes the locale profile when the discount editor omits the target product', async () => {
    const { plan, capturePage, pixel, session } = testSession('en-GB', 'fi');
    const stalled = testSession('fi-FI', 'fi');
    const refreshed = testSession('fi-FI', 'fi');
    vi.mocked(session.context.newPage).mockResolvedValueOnce(capturePage as unknown as Page);
    session.openCaptureContext.mockResolvedValue(stalled.localized as unknown as BrowserContext);
    stalled.element.waitFor.mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new errors.TimeoutError('Discount product did not load'));
    const refreshAndCapture = vi.fn(() => captureShopifyScreens(
      refreshed.localized as unknown as BrowserContext, plan,
    ));

    await expect(captureShopifyMerchant(session, plan, { refreshAndCapture }))
      .resolves.toEqual({ creation: [pixel], settings: pixel });

    expect(refreshAndCapture).toHaveBeenCalledExactlyOnceWith(expect.any(ShopifyAdminLoadingError));
    expect(refreshAndCapture).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining(plan.store.product),
    }));
  });

  it('restores the account language if the interactive refresh fails', async () => {
    const { plan, accountPage, capturePage, session } = testSession('en-GB', 'fi');
    vi.mocked(session.context.newPage)
      .mockResolvedValueOnce(capturePage as unknown as Page)
      .mockResolvedValueOnce(accountPage as unknown as Page)
      .mockResolvedValueOnce(capturePage as unknown as Page);
    const refreshAndCapture = vi.fn().mockRejectedValue(new Error('Shopify recording sign-in cancelled.'));

    await expect(captureShopifyMerchant(session, plan, { refreshAndCapture }))
      .rejects.toThrow('Shopify recording sign-in cancelled.');
    expect(language.restore).toHaveBeenCalledOnce();
  });

  it('preserves validated Shopify screenshots when restoring the account language fails', async () => {
    const { plan, pixel, capturePage, element, session } = testSession('de-DE');
    vi.mocked(session.context.newPage).mockResolvedValueOnce(capturePage as unknown as Page);
    element.getAttribute.mockResolvedValueOnce('en-GB').mockResolvedValueOnce('en-GB').mockResolvedValueOnce('en-GB');
    const error = new ShopifyPreferenceRestoreError('Could not restore the original preferences');
    language.restore.mockRejectedValueOnce(error);
    const onRestoreFailure = vi.fn();

    await expect(captureShopifyMerchant(session, plan, { onRestoreFailure }))
      .resolves.toEqual({ creation: [pixel], settings: pixel });
    expect(onRestoreFailure).toHaveBeenCalledExactlyOnceWith(error);
  });

  it('checks the discount editor and embedded Recovery Settings before accepting a localized sign-in', async () => {
    const { plan, capturePage, localized } = testSession('de-DE');

    await verifyShopifyRecordingLocale(localized as unknown as BrowserContext, plan);

    expect(capturePage.goto).toHaveBeenNthCalledWith(1,
      `${plan.store.admin}${plan.store.couponPath}?locale=de`, expect.any(Object),
    );
    expect(capturePage.goto).toHaveBeenNthCalledWith(2,
      `${plan.store.admin}${plan.store.recoveryPath}?locale=de`, expect.any(Object),
    );
    expect(capturePage.locator).toHaveBeenCalledWith('iframe[name="app-iframe"]');
    expect(capturePage.close).toHaveBeenCalledOnce();
  });

  it('retries a slow Shopify app iframe before checking the embedded heading', async () => {
    const { plan, element, capturePage, localized } = testSession('de-DE');
    element.waitFor.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new errors.TimeoutError('App iframe is still mounting'));

    await verifyShopifyRecordingLocale(localized as unknown as BrowserContext, plan);

    expect(capturePage.goto).toHaveBeenCalledTimes(3);
    expect(capturePage.goto).toHaveBeenLastCalledWith(
      `${plan.store.admin}${plan.store.recoveryPath}?locale=de`, expect.any(Object),
    );
  });

  it('accepts Finnish Recovery Settings content when the embedded document still declares English', async () => {
    const { plan, element, localized } = testSession('en', 'fi');
    element.getAttribute.mockResolvedValueOnce('fi-FI').mockResolvedValueOnce('fi-FI');

    await expect(verifyShopifyRecordingLocale(localized as unknown as BrowserContext, plan)).resolves.toBeUndefined();

    expect(element.getByRole).toHaveBeenCalledWith('heading', { name: 'Palautustarjous', exact: true });
    expect(element.getByText).toHaveBeenCalledWith('Käytä aina tiettyä Shopify-alennusta', { exact: true });
    expect(element.getAttribute).toHaveBeenCalledTimes(2);
  });

  it('rejects a partially localized offer when the Finnish discount label is absent', async () => {
    const { plan, element, localized } = testSession('fi-FI', 'fi');
    const missingLabel = { ...element, waitFor: vi.fn().mockRejectedValue(new errors.TimeoutError('English discount label')) };
    element.getByText.mockReturnValueOnce(element).mockReturnValueOnce(missingLabel);

    await expect(verifyShopifyRecordingLocale(localized as unknown as BrowserContext, plan))
      .rejects.toThrow('did not show both “Palautustarjous” and “Käytä aina tiettyä Shopify-alennusta” for fi');
  });
});

describe('WooCommerce targeted outreach sign-in', () => {
  it.each([
    ['/wp-admin/profile.php', undefined],
    ['/wp-login.php', WooRecordingLoginError],
    ['/maintenance', Error],
  ] as const)('checks the Users → Profile page after navigation to %s', async (pathname, failure) => {
    const plan = targetedOutreachPlan('woocommerce', 'de');
    const page = {
      goto: vi.fn(async () => ({ ok: () => true })),
      url: () => `${plan.store.admin}${pathname}`,
      locator: vi.fn(() => ({ waitFor: vi.fn() })),
      close: vi.fn(),
    };
    const context = { newPage: vi.fn(async () => page) } as unknown as BrowserContext;

    const verification = verifyWooRecordingLogin(context, plan);
    if (failure) await expect(verification).rejects.toBeInstanceOf(failure);
    else {
      await expect(verification).resolves.toBeUndefined();
      expect(page.locator).toHaveBeenCalledExactlyOnceWith('select#locale');
    }
    expect(page.goto).toHaveBeenCalledExactlyOnceWith(`${plan.store.admin}/wp-admin/profile.php`, expect.any(Object));
    expect(page.close).toHaveBeenCalledOnce();
  });
});

describe('WooCommerce staged recording', () => {
  it('distinguishes a Studio quota rejection from other preview errors', () => {
    const plan = targetedOutreachPlan('woocommerce', 'de');
    const quota = studioPreviewFailure('Preview request failed (HTTP 429 · QUOTA_EXCEEDED). Please retry.', plan);
    expect(quota).toBeInstanceOf(StudioPreviewQuotaError);
    expect(quota.message).toContain(plan.store.domain);
    expect(studioPreviewFailure('Preview request failed (HTTP 503 · UNAVAILABLE). Please retry.', plan))
      .not.toBeInstanceOf(StudioPreviewQuotaError);
  });

  it('recognises the production Studio label and rejects partial shop matches', () => {
    const domain = 'woo-test.modainteract.com';
    expect(studioShopLabelMatches('https://woo-test.modainteract.com · Free', domain)).toBe(true);
    expect(studioShopLabelMatches('woo-test.modainteract.com · Free', domain)).toBe(true);
    expect(studioShopLabelMatches('https://woo-test.modainteract.com.example · Free', domain)).toBe(false);
  });

  it('uses the saved basket and matching locale coupon for the Finnish shopper', () => {
    const plan = targetedOutreachPlan('woocommerce', 'de', { id: 72, name: 'Beanie with Logo' });
    expect(plan.store.basket).toEqual([{ productId: '72', quantity: 12 }]);
    expect(plan.couponCode).toBe('BONJOUR10-DE');
    expect(plan.scenes[1]?.text).toContain('Stückzahl');
    expect(plan.scenes[2]?.text).toContain('Finnland');
    expect(plan.scenes[2]?.text).toContain('Testtelefonnummer');
    expect(plan.scenes[3]?.text).toContain('zehn Prozent Rabatt');
    expect(plan.country).toBe('FI');
    expect(plan.shopperLocale).toBe('fi');
  });

  it('looks up the exact synced coupon and returns Moda Interact’s catalogue ID', async () => {
    const evaluate = vi.fn(async () => ({ items: [
      { id: 'other_id', code: 'bonjour10-de-extra' }, { id: 'selected_id', code: 'bonjour10-de' },
    ] }));
    const page = { evaluate } as unknown as Page;
    await expect(findSyncedWooCoupon(page, 'BONJOUR10-DE')).resolves.toBe('selected_id');
    await expect(findSyncedWooCoupon(page, 'BONJOUR10-EN')).rejects.toThrow('not uniquely available');
    expect(evaluate).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      method: 'GET', path: expect.stringContaining('search=BONJOUR10-DE'),
    }));
  });

  it.each([false, true])('restores the saved offer after recording, including preview failure (%s)', async (fail) => {
    const previous = { recoveryOfferMode: 'FIXED', selectedDiscountIds: ['existing'] };
    const selected = { recoveryOfferMode: 'FIXED', selectedDiscountIds: ['demo'] };
    let current = { merchant: previous, revision: 'before', overrideActive: false };
    const update = vi.fn();
    const page = { evaluate: async (_callback: unknown, options: { method: string; data?: typeof previous }) => {
      if (options.method === 'PUT') {
        update(options.data);
        current = { ...current, merchant: options.data!, revision: String(update.mock.calls.length) };
      }
      return current;
    } } as unknown as Page;
    const result = withWooCouponOffer(page, 'demo', async () => {
      expect(current.merchant).toEqual(selected);
      if (fail) throw new Error('Preview failed');
      return 'recorded';
    });
    if (fail) await expect(result).rejects.toThrow('Preview failed');
    else await expect(result).resolves.toBe('recorded');
    expect(update.mock.calls).toEqual([[selected], [previous]]);
  });
});

it('selects the pinned WooCommerce product by ID without a search result', () => {
  class Option {
    constructor(readonly text: string, readonly value: string) {}
  }
  vi.stubGlobal('Option', Option);
  try {
    const options = [new Option('Beanie with Logo', '19')];
    const select = {
      options,
      add: vi.fn((option: Option) => options.push(option)),
      value: '19',
      dispatchEvent: vi.fn(),
    };
    const product = { id: 72, name: 'Beanie with Logo' };

    selectWooCouponProduct(select as unknown as Element, product);
    selectWooCouponProduct(select as unknown as Element, product);

    expect(select.add).toHaveBeenCalledExactlyOnceWith(new Option('Beanie with Logo', '72'));
    expect(select.value).toBe('72');
    expect(select.dispatchEvent).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'change', bubbles: true }));
  } finally {
    vi.unstubAllGlobals();
  }
});

it('reads coupon amounts using the WooCommerce editor’s decimal separator', () => {
  expect(wooCouponAmount('10,00 %', ',')).toBe(10);
  expect(wooCouponAmount('10.0', '.')).toBe(10);
  expect(wooCouponAmount('10,00', '.')).toBeNaN();
  expect(wooCouponAmount('10,50', ',')).toBe(10.5);
});

it.each(['draft', 'publish'])('handles an existing WooCommerce %s coupon with default terms', async (initialStatus) => {
  const plan = targetedOutreachPlan('woocommerce', 'th');
  const coupon = { title: 'BONJOUR10-TH', status: initialStatus, type: 'fixed_cart', amount: '0', products: [] as string[] };
  const language = plan.wordPressLanguage.replaceAll('-', '_');
  const image = Buffer.from('coupon scene');
  let current = plan.store.admin as string;
  const available = { waitFor: vi.fn(), click: vi.fn() };
  const publish = vi.fn(async () => { coupon.status = 'publish'; });
  const controls: Record<string, object> = {
    'select#locale': {
      ...available, inputValue: async () => language, locator: () => ({ evaluateAll: async () => [language] }),
    },
    html: { getAttribute: async () => plan.wordPressLanguage },
    'a.row-title': { filter: () => ({ count: async () => 1, click: async () => {
      current = `${plan.store.admin}/wp-admin/post.php?post=174&action=edit`;
    } }) },
    '#woocommerce-coupon-data': { ...available, getByText: () => ({ isVisible: async () => false }), screenshot: async () => image },
    '#title': { inputValue: async () => coupon.title, fill: vi.fn(async (value: string) => { coupon.title = value; }) },
    '#discount_type': { inputValue: async () => coupon.type, selectOption: vi.fn(async (value: string) => { coupon.type = value; }) },
    '#coupon_amount': {
      evaluate: async () => ({ raw: coupon.amount, separator: '.' }),
      fill: vi.fn(async (value: string) => { coupon.amount = value; }), blur: vi.fn(),
    },
    '#original_post_status': { inputValue: async () => coupon.status },
    'select[name="product_ids[]"]': {
      evaluate: vi.fn(async (_callback, product: { id: number }) => { coupon.products = [String(product.id)]; }),
      locator: () => ({ evaluateAll: async () => coupon.products }),
    },
    'select[name="product_ids[]"] + .select2 .select2-selection__choice': { filter: () => available },
    '#poststuff': { screenshot: async () => image },
    '#publish': { click: publish },
  };
  const page = {
    goto: vi.fn(async (url: string) => { current = url; }),
    url: () => current,
    locator: (selector: string) => controls[selector] ?? available,
    waitForNavigation: vi.fn(),
    close: vi.fn(),
  };
  const context = { newPage: vi.fn(async () => page) } as unknown as BrowserContext;

  const capture = captureWooCouponScene(context, plan, { id: 72, name: 'Beanie with Logo' });

  if (initialStatus === 'draft') {
    await expect(capture).resolves.toEqual({ couponCode: 'BONJOUR10-TH', couponId: '174', general: image, restriction: image });
    expect(coupon).toMatchObject({ status: 'publish', type: 'percent', amount: '10', products: ['72'] });
    expect(publish).toHaveBeenCalledOnce();
    expect(page.waitForNavigation).toHaveBeenCalledOnce();
  } else {
    await expect(capture).rejects.toThrow('type "fixed_cart", amount "0"');
    expect(coupon).toMatchObject({ status: 'publish', type: 'fixed_cart', amount: '0' });
    expect(publish).not.toHaveBeenCalled();
  }
  expect(page.close).toHaveBeenCalledOnce();
});
