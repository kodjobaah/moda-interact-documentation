import { beforeEach, describe, expect, it, vi } from 'vitest';
import { targetedOutreachPlan } from '../src/video/targeted-outreach-config.js';
import { ShopifyAccountPreferencesError } from '../src/video/shopify-editor-language.js';
import { ShopifyAdminLoadingError } from '../src/video/targeted-outreach-capture.js';
import {
  createShopifyRecordingAccount, openShopifyLocaleProfile, openShopifyRecordingSession,
  savedShopifyLocaleProfilePath, ShopifyLocaleProfileBusyError, type ShopifyRecordingSession,
} from '../src/video/targeted-outreach-shopify-session.js';

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  launch: vi.fn(),
  launchPersistentContext: vi.fn(),
  checkLogin: vi.fn(),
  readVerifiedProfile: vi.fn(),
}));
vi.mock('node:fs/promises', () => ({ access: mocks.access }));
vi.mock('../src/auth/shopify-editor-profile.js', () => ({
  readVerifiedEditorProfile: mocks.readVerifiedProfile,
}));
vi.mock('playwright', () => ({
  chromium: { launch: mocks.launch, launchPersistentContext: mocks.launchPersistentContext },
}));
vi.mock('../src/video/targeted-outreach-capture.js', () => ({
  hasShopifyRecordingLogin: mocks.checkLogin,
  ShopifyAdminLoadingError: class ShopifyAdminLoadingError extends Error {},
}));

const plan = targetedOutreachPlan('shopify', 'de');

function testRecordingAccount(): ShopifyRecordingSession {
  return {
    context: {} as ShopifyRecordingSession['context'],
    openCaptureContext: vi.fn(),
    close: vi.fn(async () => undefined),
  };
}

describe('Shopify recording sign-in', () => {
  beforeEach(() => vi.resetAllMocks());

  it('closes a stalled saved session and checks the dedicated Chrome profile', async () => {
    const savedContext = {};
    const savedBrowser = { close: vi.fn(), newContext: vi.fn(async () => savedContext) };
    const profile = { close: vi.fn() };
    mocks.launch.mockResolvedValue(savedBrowser);
    mocks.launchPersistentContext.mockResolvedValue(profile);
    mocks.checkLogin.mockRejectedValueOnce(new ShopifyAdminLoadingError('Admin did not finish opening'))
      .mockResolvedValueOnce(true);

    const session = await openShopifyRecordingSession(plan, {});

    expect(savedBrowser.close).toHaveBeenCalledOnce();
    expect(mocks.checkLogin).toHaveBeenNthCalledWith(2, profile, plan);
    expect(session?.context).toBe(profile);
    await session?.close();
    expect(profile.close).toHaveBeenCalledOnce();
  });

  it('keeps the dedicated profile’s loading error separate from an expired login', async () => {
    mocks.access.mockRejectedValueOnce(Object.assign(new Error('Missing saved state'), { code: 'ENOENT' }));
    const profile = { close: vi.fn() };
    const loading = new ShopifyAdminLoadingError('The demo store did not show its account menu');
    mocks.launchPersistentContext.mockResolvedValue(profile);
    mocks.checkLogin.mockRejectedValueOnce(loading);

    await expect(openShopifyRecordingSession(plan, {}, true)).rejects.toBe(loading);
    expect(profile.close).toHaveBeenCalledOnce();
  });

  it('uses the visible account when the headless account menu stalls', async () => {
    const loading = new ShopifyAdminLoadingError('Account menu still loading');
    const visible = testRecordingAccount();
    const didNotLoad = vi.fn().mockRejectedValue(loading);
    const openVisible = vi.fn().mockResolvedValue(visible);
    const account = createShopifyRecordingAccount([didNotLoad, openVisible]);

    await expect(account.run(plan, async (current) => current)).resolves.toBe(visible);
    expect(openVisible).toHaveBeenCalledExactlyOnceWith(plan, loading);
    await account.close();
  });

  it('refreshes personal settings access and reuses the refreshed sign-in for the next locale', async () => {
    const headless = testRecordingAccount();
    const visible = testRecordingAccount();
    const refreshed = testRecordingAccount();
    const needsSignIn = new ShopifyAccountPreferencesError('Could not open personal settings');
    const signIn = vi.fn().mockResolvedValue(refreshed);
    const account = createShopifyRecordingAccount([async () => headless, async () => visible, signIn]);
    const capture = vi.fn().mockRejectedValueOnce(needsSignIn).mockRejectedValueOnce(needsSignIn)
      .mockResolvedValue(true);

    await expect(account.run(plan, capture)).resolves.toBe(true);
    const nextLocale = targetedOutreachPlan('shopify', 'ja');
    await expect(account.run(nextLocale, capture)).resolves.toBe(true);

    expect(signIn).toHaveBeenCalledExactlyOnceWith(plan, needsSignIn);
    expect(headless.close).toHaveBeenCalledOnce();
    expect(visible.close).toHaveBeenCalledOnce();
    expect(capture.mock.calls.slice(2)).toEqual([[refreshed], [refreshed]]);
    await account.close();
    expect(refreshed.close).toHaveBeenCalledOnce();
  });

  it('keeps the shared account when a localized discount capture fails', async () => {
    const signedIn = testRecordingAccount();
    const unexpectedSignIn = vi.fn();
    const account = createShopifyRecordingAccount([async () => signedIn, unexpectedSignIn]);
    const stalledDiscount = new ShopifyAdminLoadingError('The product did not load in the localized capture');

    await expect(account.run(plan, async () => { throw stalledDiscount; })).rejects.toBe(stalledDiscount);
    await expect(account.run(plan, async (current) => current)).resolves.toBe(signedIn);
    expect(unexpectedSignIn).not.toHaveBeenCalled();
    expect(signedIn.close).not.toHaveBeenCalled();
    await account.close();
  });

  it('uses the current login for a localized capture without reopening a rejected locale profile', async () => {
    const state = { cookies: [], origins: [] };
    const current = { storageState: vi.fn(async () => state) };
    const localized = { close: vi.fn() };
    const newContext = vi.fn().mockResolvedValueOnce(current).mockResolvedValueOnce(localized);
    mocks.launch.mockResolvedValue({ close: vi.fn(), newContext });
    mocks.checkLogin.mockResolvedValue(true);
    mocks.readVerifiedProfile.mockResolvedValue('/tmp/verified-german-profile');

    const session = await openShopifyRecordingSession(plan, {}, true);

    await expect(session?.openCaptureContext('de')).resolves.toBe(localized);
    expect(mocks.readVerifiedProfile).not.toHaveBeenCalled();
    expect(mocks.launchPersistentContext).not.toHaveBeenCalled();
    expect(newContext).toHaveBeenNthCalledWith(2, expect.objectContaining({ locale: 'de-DE', storageState: state }));
    await session?.close();
  });

  it('uses the dedicated Shopify login to create a fresh Finnish capture context', async () => {
    const state = { cookies: [], origins: [] };
    const current = { storageState: vi.fn(async () => state), close: vi.fn() };
    const localized = { close: vi.fn() };
    const browser = { close: vi.fn(), newContext: vi.fn(async () => localized) };
    mocks.access.mockRejectedValueOnce(Object.assign(new Error('Missing saved state'), { code: 'ENOENT' }));
    mocks.launchPersistentContext.mockResolvedValueOnce(current);
    mocks.launch.mockResolvedValue(browser);
    mocks.checkLogin.mockResolvedValue(true);
    mocks.readVerifiedProfile.mockResolvedValue('/tmp/old-finnish-profile');

    const session = await openShopifyRecordingSession(targetedOutreachPlan('shopify', 'fi'), {});

    await expect(session?.openCaptureContext('fi')).resolves.toBe(localized);
    expect(mocks.readVerifiedProfile).not.toHaveBeenCalled();
    expect(mocks.launchPersistentContext).toHaveBeenCalledOnce();
    expect(browser.newContext).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ locale: 'fi-FI', storageState: state }));
    await session?.close();
    expect(browser.close).toHaveBeenCalledOnce();
    expect(current.close).toHaveBeenCalledOnce();
  });

  it('finds a verified locale profile from the other Shopify recording workflows', async () => {
    mocks.readVerifiedProfile.mockResolvedValueOnce(undefined).mockResolvedValueOnce('/tmp/shopify-editor-fi-saved');

    await expect(savedShopifyLocaleProfilePath('fi')).resolves.toBe('/tmp/shopify-editor-fi-saved');
    expect(mocks.readVerifiedProfile).toHaveBeenNthCalledWith(1, expect.stringContaining('/targeted-outreach-shopify/'), 'fi');
    expect(mocks.readVerifiedProfile).toHaveBeenNthCalledWith(2, expect.stringMatching(/\/shopify\.json$/), 'fi');
  });

  it('limits the post-localization retry to a verified targeted outreach profile', async () => {
    mocks.readVerifiedProfile.mockResolvedValueOnce(undefined).mockResolvedValueOnce('/tmp/other-finnish-profile');

    await expect(savedShopifyLocaleProfilePath('fi', 'targeted')).resolves.toBeUndefined();
    expect(mocks.readVerifiedProfile).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/targeted-outreach-shopify/'), 'fi');
    expect(mocks.access).not.toHaveBeenCalled();
  });

  it('reports the locked profile immediately during unattended recording', async () => {
    mocks.launchPersistentContext.mockRejectedValueOnce(new Error('Opening in existing browser session.'));

    await expect(openShopifyLocaleProfile('/tmp/german-profile', 'de', {}, true)).rejects.toBeInstanceOf(ShopifyLocaleProfileBusyError);
    expect(mocks.launchPersistentContext).toHaveBeenCalledOnce();
  });
});
