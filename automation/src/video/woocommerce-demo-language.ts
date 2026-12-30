import type { Browser, Locator, Page } from 'playwright';
import { matchesWooDemoLanguage } from './woocommerce-demo-locale-profile.js';

const testStore = 'https://woo-test.modainteract.com';
const siteSetting = { path: '/wp-admin/options-general.php', select: '#WPLANG', submit: 'form[action="options.php"] #submit' };
const profileSetting = { path: '/wp-admin/profile.php', select: '#locale', submit: '#your-profile #submit' };
type Setting = typeof siteSetting;

async function openSetting(page: Page, origin: string, setting: Setting): Promise<Locator> {
	await page.goto(new URL(setting.path, origin).href, { waitUntil: 'domcontentloaded', timeout: 60_000 });
	const current = new URL(page.url());
	if (current.origin !== origin || current.pathname !== setting.path) {
		throw new Error(`WordPress did not open ${setting.path} on the demo store.`);
	}
	const select = page.locator(setting.select);
	await select.waitFor({ state: 'visible', timeout: 15_000 });
	return select;
}

async function saveSetting(page: Page, origin: string, setting: Setting, value: string) {
	const select = await openSetting(page, origin, setting);
	if (await select.inputValue() === value) return;
	if ((await select.selectOption({ value }, { timeout: 15_000 }))[0] !== value) {
		throw new Error(`WordPress did not select the requested language on ${setting.path}.`);
	}
	await Promise.all([
		page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 60_000 }),
		page.locator(setting.submit).click(),
	]);
	if (await (await openSetting(page, origin, setting)).inputValue() !== value) {
		throw new Error(`WordPress did not save the requested language on ${setting.path}.`);
	}
}

export function installedWooDemoLanguage(values: string[], expected: string): string {
	const preferred = expected.replaceAll('-', '_');
	if (values.includes(preferred)) return preferred;
	const matching = values.filter((value) => matchesWooDemoLanguage(value || 'en-US', expected));
	if (matching.length !== 1) {
		throw new Error(`Install exactly one matching WordPress language pack for ${expected} on the demo store.`);
	}
	return matching[0]!;
}

export async function selectWooDemoLanguage(
	browser: Browser, storageState: string, siteUrl: string, expected: string,
): Promise<() => Promise<void>> {
	const origin = new URL(siteUrl).origin;
	if (origin !== testStore) throw new Error('Automatic language selection is limited to the WooCommerce demo store.');
	const context = await browser.newContext({ storageState, serviceWorkers: 'block' });
	let restore: (() => Promise<void>) | undefined;
	try {
		const page = await context.newPage();
		const site = await openSetting(page, origin, siteSetting);
		const originalSite = await site.inputValue();
		const installed = await site.evaluate((element) =>
			Array.from(element.querySelectorAll<HTMLOptionElement>('optgroup:first-of-type option'), (option) => option.value));
		const target = installedWooDemoLanguage(installed, expected);
		const originalProfile = await (await openSetting(page, origin, profileSetting)).inputValue();
		let siteMayHaveChanged = false;
		let profileMayHaveChanged = false;
		restore = async () => {
			if (!siteMayHaveChanged && !profileMayHaveChanged) return;
			const cleanup = await browser.newContext({ storageState, serviceWorkers: 'block' });
			try {
				const restorePage = await cleanup.newPage();
				const errors: unknown[] = [];
				if (siteMayHaveChanged) {
					await saveSetting(restorePage, origin, siteSetting, originalSite).catch((error: unknown) => errors.push(error));
				}
				if (profileMayHaveChanged) {
					await saveSetting(restorePage, origin, profileSetting, originalProfile).catch((error: unknown) => errors.push(error));
				}
				if (errors.length) throw new AggregateError(errors, 'Could not restore the original WordPress languages.');
			} finally {
				await cleanup.close();
			}
		};
		if (originalSite !== target) {
			siteMayHaveChanged = true;
			await saveSetting(page, origin, siteSetting, target);
		}
		if (originalProfile !== 'site-default') {
			profileMayHaveChanged = true;
			await saveSetting(page, origin, profileSetting, 'site-default');
		}
		console.log(`WordPress language set to ${expected} for the demo; the recording administrator follows the site language.`);
		await context.close();
	} catch (error) {
		await context.close().catch(() => undefined);
		try {
			await restore?.();
		} catch (restoreError) {
			throw new AggregateError([error, restoreError], 'Language selection failed and WordPress could not be restored.');
		}
		throw error;
	}
	return restore;
}
