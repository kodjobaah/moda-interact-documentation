import { expect, it, vi } from 'vitest';
import { ShopifyRecordingLocaleError } from '../src/video/targeted-outreach-capture.js';

const mocks = vi.hoisted(() => ({
  open: vi.fn<(_file: string, _args: string[], _options: unknown, callback: (error: null) => void) => void>(),
  terminal: { question: vi.fn(), once: vi.fn(), off: vi.fn(), close: vi.fn() },
  openSession: vi.fn(),
  openSavedLocale: vi.fn(),
  savedLocalePath: vi.fn(),
  openLocale: vi.fn(),
  createLocale: vi.fn(),
  saveLocale: vi.fn(),
  verifyLocale: vi.fn(),
}));

vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(),
  execFile: mocks.open,
}));
vi.mock('node:readline/promises', () => ({ createInterface: () => mocks.terminal }));
vi.mock('../src/video/targeted-outreach-capture.js', async (original) => ({
  ...await original<typeof import('../src/video/targeted-outreach-capture.js')>(),
  withShopifyRecordingLanguage: vi.fn((_session, _plan, operation: () => Promise<unknown>) => operation()),
  verifyShopifyRecordingLocale: mocks.verifyLocale,
}));
vi.mock('../src/video/targeted-outreach-shopify-session.js', async (original) => ({
  ...await original<typeof import('../src/video/targeted-outreach-shopify-session.js')>(),
  openShopifyRecordingSession: mocks.openSession,
  openSavedShopifyLocaleProfile: mocks.openSavedLocale,
  savedShopifyLocaleProfilePath: mocks.savedLocalePath,
  openShopifyLocaleProfile: mocks.openLocale,
  createShopifyLocaleProfile: mocks.createLocale,
  saveShopifyLocaleProfile: mocks.saveLocale,
}));

it('keeps localized Shopify checks in the background and opens one manual sign-in window', async () => {
  const initialContext = { close: vi.fn() };
  const localeContext = { close: vi.fn() };
  const session = { openCaptureContext: vi.fn(async () => initialContext), close: vi.fn() };
  const profilePath = '/tmp/shopify-editor-de-fresh';
  mocks.openSession.mockResolvedValue(session);
  mocks.openLocale.mockResolvedValue(localeContext);
  mocks.createLocale.mockResolvedValue(profilePath);
  mocks.verifyLocale.mockRejectedValueOnce(new ShopifyRecordingLocaleError('Admin is still in English'));
  const completed = new Promise<void>((resolve) => mocks.terminal.close.mockImplementation(resolve));
  const args = process.argv;

  try {
    process.argv = [args[0]!, 'targeted-outreach-demo.ts', '--auth', '--platform', 'shopify', '--locale', 'de'];
    await import('../src/video/targeted-outreach-demo.js');
    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledOnce());
    expect(mocks.openLocale).not.toHaveBeenCalled();
    mocks.open.mock.calls[0]![3](null);
    await completed;
  } finally {
    process.argv = args;
  }

  expect(mocks.openSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ platform: 'shopify' }), expect.any(Object), true);
  expect(mocks.open).toHaveBeenCalledExactlyOnceWith('/usr/bin/open', expect.arrayContaining([
    '-W', '--no-first-run', `--user-data-dir=${profilePath}`, 'https://admin.shopify.com/store/demo-store-free-non-plus/apps/moda-interact/app/recovery-settings?locale=de',
  ]), expect.objectContaining({ signal: expect.any(AbortSignal) }), expect.any(Function));
  expect(mocks.terminal.question).not.toHaveBeenCalled();
  expect(mocks.openLocale).toHaveBeenCalledExactlyOnceWith(profilePath, 'de', expect.any(Object), false);
  expect(mocks.verifyLocale).toHaveBeenLastCalledWith(localeContext, expect.objectContaining({ locale: 'de' }));
  expect(mocks.saveLocale).toHaveBeenCalledExactlyOnceWith('de', profilePath);
  expect(localeContext.close.mock.invocationCallOrder[0]).toBeLessThan(mocks.saveLocale.mock.invocationCallOrder[0]!);
  expect(initialContext.close).toHaveBeenCalledOnce();
  expect(localeContext.close).toHaveBeenCalledOnce();
  expect(session.close).toHaveBeenCalledOnce();
});

it('uses an already localized Shopify recording profile without changing account preferences', async () => {
  vi.resetModules();
  vi.clearAllMocks();
  const saved = { close: vi.fn() };
  mocks.openSavedLocale.mockResolvedValueOnce(saved);
  const completed = new Promise<void>((resolve) => mocks.terminal.close.mockImplementation(resolve));
  const args = process.argv;

  try {
    process.argv = [args[0]!, 'targeted-outreach-demo.ts', '--auth', '--platform', 'shopify', '--locale', 'en'];
    await import('../src/video/targeted-outreach-demo.js');
    await completed;
  } finally {
    process.argv = args;
  }

  expect(mocks.verifyLocale).toHaveBeenCalledExactlyOnceWith(saved, expect.objectContaining({ locale: 'en' }));
  expect(mocks.openSavedLocale).toHaveBeenCalledExactlyOnceWith('en', expect.any(Object), false);
  expect(mocks.openSession).not.toHaveBeenCalled();
  expect(mocks.open).not.toHaveBeenCalled();
  expect(saved.close).toHaveBeenCalledOnce();
});

it('reopens the same saved Shopify profile on Recovery Settings when the app is unavailable', async () => {
  vi.resetModules();
  vi.clearAllMocks();
  const { ShopifyRecoverySettingsError } = await import('../src/video/targeted-outreach-capture.js');
  const saved = { close: vi.fn() };
  const refreshed = { close: vi.fn() };
  const profilePath = '/tmp/shopify-editor-en-saved';
  mocks.openSavedLocale.mockResolvedValueOnce(saved);
  mocks.savedLocalePath.mockResolvedValueOnce(profilePath);
  mocks.openLocale.mockResolvedValueOnce(refreshed);
  mocks.verifyLocale.mockRejectedValueOnce(new ShopifyRecoverySettingsError('Recovery Settings is not ready'));
  const completed = new Promise<void>((resolve) => mocks.terminal.close.mockImplementation(resolve));
  const args = process.argv;

  try {
    process.argv = [args[0]!, 'targeted-outreach-demo.ts', '--auth', '--platform', 'shopify', '--locale', 'en'];
    await import('../src/video/targeted-outreach-demo.js');
    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledOnce());
    mocks.open.mock.calls[0]![3](null);
    await completed;
  } finally {
    process.argv = args;
  }

  expect(saved.close.mock.invocationCallOrder[0]).toBeLessThan(mocks.open.mock.invocationCallOrder[0]!);
  expect(mocks.open).toHaveBeenCalledWith('/usr/bin/open', expect.arrayContaining([
    `--user-data-dir=${profilePath}`, 'https://admin.shopify.com/store/demo-store-free-non-plus/apps/moda-interact/app/recovery-settings?locale=en',
  ]), expect.any(Object), expect.any(Function));
  expect(mocks.openLocale).toHaveBeenCalledWith(profilePath, 'en', expect.any(Object), false);
  expect(mocks.verifyLocale).toHaveBeenLastCalledWith(refreshed, expect.objectContaining({ locale: 'en' }));
  expect(mocks.openSession).not.toHaveBeenCalled();
  expect(mocks.createLocale).not.toHaveBeenCalled();
  expect(refreshed.close).toHaveBeenCalledOnce();
});
