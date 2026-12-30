import { saveInteractiveAuthState } from './common.js';

export const SHOPIFY_CHROME_PROFILE_PATH = 'playwright/.auth/shopify-chrome-profile';

export function isShopifyConnectionError(error: unknown): boolean {
  return error instanceof Error &&
    /\bnet::ERR_(?:ADDRESS_UNREACHABLE|INTERNET_DISCONNECTED|NETWORK_CHANGED|CONNECTION_RESET|CONNECTION_TIMED_OUT|TIMED_OUT|NAME_NOT_RESOLVED)\b/.test(error.message);
}

export function isShopifyRecordingStorageHost(hostname: string): boolean {
  return ['shopify.com', 'myshopify.com', 'modainteract.com'].some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
  );
}

export async function authenticateShopify(
  startUrl = process.env.SHOPIFY_DEV_DASHBOARD_URL,
  storageStatePath = process.env.SHOPIFY_STORAGE_STATE_PATH ?? 'playwright/.auth/shopify.json',
): Promise<void> {
  if (!startUrl) throw new Error('SHOPIFY_DEV_DASHBOARD_URL is required.');

  const target = new URL(startUrl);
  const admin = /^https:\/\/(admin|dev)\.shopify\.com$/;
  if (!admin.test(target.origin)) {
    throw new Error('Shopify authentication requires a Shopify Admin or developer dashboard URL.');
  }
  await saveInteractiveAuthState({
    name: 'Shopify',
    startUrl: target.href,
    storageStatePath,
    chromeProfilePath: SHOPIFY_CHROME_PROFILE_PATH,
    storageHost: isShopifyRecordingStorageHost,
    verify: async (page) => {
      if (!admin.test(new URL(page.url()).origin)) {
        throw new Error('Shopify sign-in is still pending. Finish verification before saving the recording session.');
      }
    },
  });
}
