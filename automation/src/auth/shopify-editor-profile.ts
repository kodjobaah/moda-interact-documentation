import fs from 'node:fs/promises';
import path from 'node:path';
import type { DocumentationLocale } from '../locales.js';

function profilePrefix(locale: DocumentationLocale): string {
  return `shopify-editor-${locale}-`;
}

function profileSelection(storageState: string, locale: DocumentationLocale): string {
  return path.join(path.dirname(storageState), `shopify-editor-${locale}.profile`);
}

export async function readVerifiedEditorProfile(
  storageState: string, locale: DocumentationLocale,
): Promise<string | undefined> {
  let name: string;
  try {
    name = (await fs.readFile(profileSelection(storageState, locale), 'utf8')).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  if (!name.startsWith(profilePrefix(locale)) || !/^[a-zA-Z0-9-]+$/.test(name)) {
    throw new Error(`The saved Shopify editor profile for ${locale} is invalid.`);
  }
  const directory = path.join(path.dirname(storageState), name);
  if (!(await fs.lstat(directory)).isDirectory()) {
    throw new Error(`The saved Shopify editor profile for ${locale} is not a Chrome profile directory.`);
  }
  return directory;
}

export function createEditorProfile(storageState: string, locale: DocumentationLocale): Promise<string> {
  return fs.mkdtemp(path.join(path.dirname(storageState), profilePrefix(locale)));
}

export async function selectVerifiedEditorProfile(
  storageState: string, locale: DocumentationLocale, directory: string,
): Promise<void> {
  const selection = path.join(directory, 'verified-profile');
  await fs.writeFile(selection, `${path.basename(directory)}\n`, { mode: 0o600 });
  await fs.rename(selection, profileSelection(storageState, locale));
}
