import { readFileSync } from 'node:fs';
import type { DocumentationLocale } from '../locales.js';
import { resolveRepositoryPath } from '../paths.js';

type WooDemoLocaleProfile = {
  wordPressLanguage: string;
  metadataLanguage: string;
  voice: string;
};

function read<T>(filename: string): T {
  return JSON.parse(readFileSync(resolveRepositoryPath(`videos/woocommerce-demo/${filename}`), 'utf8')) as T;
}

export function loadWooDemoLocaleProfile(locale: DocumentationLocale): WooDemoLocaleProfile {
  const profile = locale === 'pt-PT'
    ? read<WooDemoLocaleProfile>('voiceover.pt-PT.full.json')
    : read<Partial<Record<DocumentationLocale, WooDemoLocaleProfile>>>('voiceover.full-locales.json')[locale];
  if (!profile) throw new Error(`Missing WooCommerce demo locale profile for ${locale}.`);
  return profile;
}

export function matchesWooDemoLanguage(actual: string | null, expected: string): boolean {
  if (!actual) return false;
  try {
    const page = new Intl.Locale(actual.replaceAll('_', '-')).maximize();
    const target = new Intl.Locale(expected).maximize();
    return page.language === target.language && page.script === target.script &&
      (target.language !== 'pt' || page.region === target.region);
  } catch {
    return false;
  }
}
