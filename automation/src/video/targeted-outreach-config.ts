import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { DocumentationLocale } from '../locales.js';
import { resolveRepositoryPath } from '../paths.js';
import { loadWooDemoLocaleProfile } from './woocommerce-demo-locale-profile.js';
import type { DemoProduct } from './woocommerce-demo-product.js';

export const studioOrigin = 'https://commerce-test.modainteract.com';
export const coupon = 'BONJOUR10';
const wooDemoOrigin = 'https://woo-test.modainteract.com';

export function wooOutreachCoupon(locale: DocumentationLocale) {
  return `${coupon}-${locale.toUpperCase()}`;
}

export const demoStores = {
  shopify: {
    platform: 'Shopify',
    studio: studioOrigin,
    shopId: 'cmx56lran0005po0x5b7fqz8y',
    domain: 'demo-store-free-non-plus.myshopify.com',
    admin: 'https://admin.shopify.com/store/demo-store-free-non-plus',
    couponPath: '/discounts/1625024299315',
    recoveryPath: '/apps/moda-interact/app/recovery-settings',
    basket: [
      { productId: '15520038191411', quantity: 1 },
      { productId: '15520037830963', quantity: 1 },
    ],
    product: 'The Collection Snowboard: Oxygen',
  },
  woocommerce: {
    platform: 'WooCommerce',
    studio: 'https://commerce.modainteract.com',
    shopId: null,
    domain: new URL(wooDemoOrigin).hostname,
    admin: wooDemoOrigin,
    couponPath: '/wp-admin/edit.php?post_type=shop_coupon',
    recoveryPath: '/wp-admin/admin.php?page=moda-interact-recovery-settings',
    basket: [],
    product: '',
  },
} as const;

export type DemoPlatform = keyof typeof demoStores;
export type DemoStore = Omit<(typeof demoStores)[DemoPlatform], 'basket' | 'product'> & {
  basket: readonly { productId: string; quantity: number }[];
  product: string;
};

export const wooCouponSceneDirectory = resolveRepositoryPath(
  `artifacts/videos/targeted-outreach/woocommerce/coupon-scenes/${demoStores.woocommerce.domain}`,
);

export async function loadWooCouponScene(locale: DocumentationLocale, directory = wooCouponSceneDirectory) {
  const checkpoint = path.join(directory, locale);
  try {
    const [productJson, couponJson, general, restriction] = await Promise.all([
      readFile(path.join(directory, 'basket-product.json'), 'utf8'),
      readFile(path.join(checkpoint, 'coupon.json'), 'utf8'),
      readFile(path.join(checkpoint, 'general.png')),
      readFile(path.join(checkpoint, 'usage-restriction.png')),
    ]);
    const product = JSON.parse(productJson) as DemoProduct;
    const saved = JSON.parse(couponJson) as { locale: string; coupon: string; couponId: string; productId: string };
    if (!Number.isSafeInteger(product.id) || product.id < 1 || typeof product.name !== 'string' || !product.name.trim() ||
        saved.locale !== locale || saved.coupon !== wooOutreachCoupon(locale) ||
        !/^\d+$/.test(saved.couponId) || saved.productId !== String(product.id) || !general.length || !restriction.length) {
      throw new Error(`The saved WooCommerce coupon scene for ${locale} does not match the demo basket.`);
    }
    return { product, couponId: saved.couponId, creation: [general, restriction] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`Missing WooCommerce coupon scene for ${locale}. Run --platform woocommerce --locale ${locale} --coupon-scenes first.`);
    }
    throw error;
  }
}

// The shopper market is independent of the merchant narration and admin language.
const shopperMarkets = {
  cs: ['DE', 'de'], da: ['DE', 'de'], de: ['FI', 'fi'], en: ['FR', 'fr'],
  es: ['PT', 'pt-PT'], fi: ['SE', 'sv'], fr: ['DE', 'de'], it: ['FR', 'fr'],
  ja: ['KR', 'ko'], ko: ['JP', 'ja'], nb: ['SE', 'sv'], nl: ['DE', 'de'],
  pl: ['DE', 'de'], 'pt-BR': ['ES', 'es'], 'pt-PT': ['ES', 'es'],
  sv: ['DK', 'da'], th: ['CN', 'zh-Hans'], tr: ['DE', 'de'],
  'zh-Hans': ['KR', 'ko'], 'zh-Hant': ['JP', 'ja'],
} as const satisfies Record<DocumentationLocale, readonly [string, DocumentationLocale]>;

type Narration = Record<DocumentationLocale, Array<[title: string, text: string]>>;
const narration = JSON.parse(readFileSync(
  resolveRepositoryPath('videos/targeted-outreach/narration.json'), 'utf8',
)) as Narration;

export function targetedOutreachPlan(platform: DemoPlatform, locale: DocumentationLocale, product?: DemoProduct) {
  const base = demoStores[platform];
  const store: DemoStore = platform === 'woocommerce' && product
    ? { ...base, basket: [{ productId: String(product.id), quantity: 12 }], product: product.name }
    : base;
  const couponCode = platform === 'woocommerce' ? wooOutreachCoupon(locale) : coupon;
  const [country, shopperLocale] = shopperMarkets[locale];
  const market = new Intl.DisplayNames([locale], { type: 'region' }).of(country) ?? country;
  const profile = loadWooDemoLocaleProfile(locale);
  const scenes = narration[locale];
  if (scenes?.length !== 6 || scenes.some(([title, text]) => !title || !text)) {
    throw new Error(`Expected six targeted-outreach scenes for ${locale}.`);
  }
  return {
    platform, locale, store, country, market, shopperLocale, couponCode,
    voice: profile.voice,
    metadataLanguage: profile.metadataLanguage,
    wordPressLanguage: profile.wordPressLanguage,
    scenes: scenes.map(([title, text]) => ({
      title, text: text.replaceAll('{platform}', store.platform).replaceAll('{country}', market).replaceAll('{coupon}', couponCode),
    })),
  };
}

export type OutreachPlan = ReturnType<typeof targetedOutreachPlan>;
