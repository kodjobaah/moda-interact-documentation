import { errors, type Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { openShopifyEditorPreferences, prepareShopifyEditorLanguage, ShopifyAccountPreferencesError } from '../src/video/shopify-editor-language.js';

const account = 'https://accounts.shopify.com/accounts/test-account';

function shopifyAccountPopup(initialUrl: string, redirectTarget?: string) {
  let url = initialUrl;
  const control = {
    getAttribute: vi.fn(async () => 'de-DE'),
    inputValue: vi.fn(async () => 'de'),
    waitFor: vi.fn(),
    locator: vi.fn(() => control),
    selectOption: vi.fn(async (_value: string) => undefined),
  };
  const popup = {
    url: () => url,
    goto: vi.fn(async (target: string) => { url = redirectTarget ?? target; }),
    waitForURL: vi.fn(async (matches: (current: URL) => boolean) => {
      if (!matches(new URL(url))) throw new errors.TimeoutError('The popup stayed where it opened');
    }),
    locator: vi.fn(() => control),
    reload: vi.fn(async () => undefined),
    waitForFunction: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
  };
  const page = {
    locator: vi.fn(() => ({ click: vi.fn(), getAttribute: vi.fn(async () => 'account-menu') })),
    waitForEvent: vi.fn(async () => popup),
  } as unknown as Page;
  return { page, popup, control };
}

describe('Shopify Accounts handoff', () => {
  it('accepts the personal settings page without reopening it', async () => {
    const { page, popup } = shopifyAccountPopup(`${account}/personal`);
    await expect(prepareShopifyEditorLanguage(page, 'de')).resolves.toBeUndefined();
    expect(popup.goto).not.toHaveBeenCalled();
    expect(popup.close).toHaveBeenCalledOnce();
  });

  it('opens personal settings for the same account after a stalled redirect', async () => {
    const { page, popup } = shopifyAccountPopup(`${account}/redirect`);
    await expect(prepareShopifyEditorLanguage(page, 'de')).resolves.toBeUndefined();
    expect(popup.goto).toHaveBeenCalledExactlyOnceWith(`${account}/personal`, expect.any(Object));
    expect(popup.close).toHaveBeenCalledOnce();
  });

  it('reports a required sign-in if Shopify redirects away from personal settings', async () => {
    const { page, popup } = shopifyAccountPopup(`${account}/redirect`, 'https://accounts.shopify.com/login');
    await expect(prepareShopifyEditorLanguage(page, 'de')).rejects.toBeInstanceOf(ShopifyAccountPreferencesError);
    expect(popup.locator).not.toHaveBeenCalled();
    expect(popup.close).toHaveBeenCalledOnce();
  });

  it('reopens the original personal settings URL when verifying restoration', async () => {
    const { page, popup } = shopifyAccountPopup(`${account}/personal`);
    const language = await prepareShopifyEditorLanguage(page, 'en');
    expect(language).toBeDefined();

    await language!.restore();

    expect(popup.goto).toHaveBeenCalledExactlyOnceWith(`${account}/personal`, expect.any(Object));
  });

  it('retries the preferred language once when Shopify returns a stale value', async () => {
    const { page, popup, control } = shopifyAccountPopup(`${account}/personal`);
    control.inputValue.mockResolvedValueOnce('en').mockResolvedValueOnce('en')
      .mockResolvedValueOnce('en').mockResolvedValueOnce('pt-PT');
    control.getAttribute.mockResolvedValueOnce('en-GB').mockResolvedValue('pt-PT');

    const language = await prepareShopifyEditorLanguage(page, 'pt-PT');
    await expect(language!.apply()).resolves.toBeUndefined();

    expect(control.selectOption).toHaveBeenCalledTimes(2);
    expect(popup.reload).toHaveBeenCalledTimes(2);
  });

  it('reports the persisted variant when Shopify still returns a different language', async () => {
    const { page, control } = shopifyAccountPopup(`${account}/personal`);
    control.inputValue.mockResolvedValueOnce('en').mockResolvedValue('pt-BR');

    const language = await prepareShopifyEditorLanguage(page, 'pt-PT');
    await expect(language!.apply()).rejects.toThrow('Shopify returned preferred language pt-BR after two attempts to save pt-PT');
    expect(control.selectOption).toHaveBeenCalledTimes(2);
  });

  it('applies successive locales in one preferences tab and restores the original locale at close', async () => {
    const { page, popup, control } = shopifyAccountPopup(`${account}/personal`);
    let preferred = 'en';
    let format = 'en-GB';
    const formats: Record<string, string> = { en: 'en-GB', fi: 'fi-FI', fr: 'fr-FR' };
    control.inputValue.mockImplementation(async () => preferred);
    control.getAttribute.mockImplementation(async () => format);
    control.selectOption.mockImplementation(async (value) => {
      preferred = value;
      format = formats[value] ?? '';
    });

    const preferences = await openShopifyEditorPreferences(page);
    await preferences.apply('fi');
    await preferences.apply('fr');

    expect(control.selectOption.mock.calls.map(([locale]) => locale)).toEqual(['fi', 'fr']);
    expect(page.waitForEvent).toHaveBeenCalledOnce();
    expect(popup.goto).not.toHaveBeenCalled();

    await preferences.restore();
    expect(control.selectOption.mock.calls.map(([locale]) => locale)).toEqual(['fi', 'fr', 'en']);
    expect(format).toBe('en-GB');
    expect(popup.goto).toHaveBeenCalledExactlyOnceWith(`${account}/personal`, expect.any(Object));
  });
});
