import { es, type TranslationDict } from './es';
import { zh } from './zh';
import type { Language, Theme } from '../types';

export const translations: Record<Language, TranslationDict> = { es, zh };

const STORAGE_LANG_KEY = 'bodega_lang';
const STORAGE_THEME_KEY = 'bodega_theme';

export function detectInitialLanguage(): Language {
  const saved = localStorage.getItem(STORAGE_LANG_KEY);
  if (saved === 'es' || saved === 'zh') return saved;

  const browserLang = navigator.language?.toLowerCase() ?? 'es';
  return browserLang.startsWith('zh') ? 'zh' : 'es';
}

export function saveLanguage(lang: Language): void {
  localStorage.setItem(STORAGE_LANG_KEY, lang);
  document.documentElement.lang = lang;
}

export function detectInitialTheme(): Theme {
  const saved = localStorage.getItem(STORAGE_THEME_KEY);
  if (saved === 'light' || saved === 'dark') return saved;

  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  return prefersDark ? 'dark' : 'light';
}

export function applyTheme(theme: Theme): void {
  localStorage.setItem(STORAGE_THEME_KEY, theme);
  document.documentElement.classList.toggle('dark', theme === 'dark');
}
