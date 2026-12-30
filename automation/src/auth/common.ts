import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { resolveRepositoryPath } from '../paths.js';

// Let the dedicated Chrome profile use its normal credential store and account services.
export const CHROME_PROFILE_AUTH_ARGS = [
  '--use-mock-keychain',
  '--password-store=basic',
  '--disable-sync',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-component-extensions-with-background-pages',
];

export async function firstVisible(page: Page, selectors: string[]) {
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if (await locator.isVisible().catch(() => false)) return locator;
  }
  return undefined;
}

export async function maybeFillCredential(
  page: Page,
  selectors: string[],
  value?: string,
): Promise<boolean> {
  if (!value) return false;
  const locator = await firstVisible(page, selectors);
  if (!locator) return false;
  await locator.fill(value);
  return true;
}

export async function maybeClick(page: Page, selectors: string[]): Promise<boolean> {
  const locator = await firstVisible(page, selectors);
  if (!locator) return false;
  await locator.click();
  return true;
}

export async function saveProfileStorageState(
  context: BrowserContext, statePath: string, storageHost?: (hostname: string) => boolean,
): Promise<void> {
  const state = await context.storageState();
  if (storageHost) {
    state.cookies = state.cookies.filter(({ domain }) => storageHost(domain.replace(/^\./, '')));
    state.origins = state.origins.filter(({ origin }) => storageHost(new URL(origin).hostname));
  }
  await fs.writeFile(statePath, JSON.stringify(state, null, 2), { mode: 0o600 });
  await fs.chmod(statePath, 0o600);
}

export async function saveInteractiveAuthState(options: {
  name: string;
  startUrl: string;
  storageStatePath: string;
  chromeProfilePath?: string;
  storageHost?: (hostname: string) => boolean;
  assist?: (page: Page) => Promise<void>;
  verify?: (page: Page) => Promise<void>;
}): Promise<void> {
  const statePath = resolveRepositoryPath(options.storageStatePath);
  await fs.mkdir(path.dirname(statePath), { recursive: true });

  const profilePath = options.chromeProfilePath
    ? resolveRepositoryPath(options.chromeProfilePath)
    : undefined;
  const viewport = { width: 1440, height: 1100 };
  const browser = profilePath ? undefined : await chromium.launch({
    headless: false,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--disable-features=WebAuthentication,WebAuthenticationCustomUI',
    ],
  });
  let context: BrowserContext | undefined;

  try {
    if (profilePath) {
      await fs.mkdir(profilePath, { recursive: true, mode: 0o700 });
      context = await chromium.launchPersistentContext(profilePath, {
        channel: 'chrome',
        headless: false,
        viewport,
        ignoreDefaultArgs: CHROME_PROFILE_AUTH_ARGS,
      });
    } else {
      context = await browser!.newContext({
        viewport,
        reducedMotion: 'reduce',
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
      });
    }
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(options.startUrl, { waitUntil: 'domcontentloaded' });
    await options.assist?.(page);

    output.write(`\n${options.name} authentication browser is open.\n`);
    output.write('Complete any legitimate MFA, CAPTCHA, passkey or consent challenge in the browser.\n');
    output.write('Do not copy cookies or tokens into the terminal.\n\n');

    const terminal = readline.createInterface({ input, output });
    try {
      await terminal.question('When the authenticated application/dashboard is visible, press ENTER to save the local browser state... ');
    } finally {
      terminal.close();
    }

    await options.verify?.(page);
    if (profilePath) {
      await saveProfileStorageState(context, statePath, options.storageHost);
    } else {
      await context.storageState({ path: statePath });
    }
    output.write(`Saved authenticated state to ${path.relative(process.cwd(), statePath)}\n`);
  } finally {
    try {
      await context?.close();
    } finally {
      await browser?.close();
    }
  }
}
