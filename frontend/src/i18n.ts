import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en';

const localeLoaders = {
  zh: () => import('./locales/zh'),
  ms: () => import('./locales/ms'),
  ar: () => import('./locales/ar'),
  fa: () => import('./locales/fa'),
  hi: () => import('./locales/hi'),
};
const localeLoadPromises = new Map<string, Promise<void>>();

export const loadLocale = (language: string): Promise<void> => {
  const loader = localeLoaders[language as keyof typeof localeLoaders];
  if (!loader || i18n.hasResourceBundle(language, 'translation')) return Promise.resolve();

  const pendingLoad = localeLoadPromises.get(language);
  if (pendingLoad) return pendingLoad;

  const loadPromise = loader()
    .then(({ default: resources }) => {
      i18n.addResourceBundle(language, 'translation', resources.translation, true, true);
    })
    .finally(() => localeLoadPromises.delete(language));
  localeLoadPromises.set(language, loadPromise);
  return loadPromise;
};

const loadSelectedLocale = (language: string) => {
  void loadLocale(language)
    .then(() => {
      if (i18n.language === language) return i18n.changeLanguage(language);
    })
    .catch((error) => console.error(`Failed to load ${language} translations`, error));
};

// Initialize i18next
i18n
  .use(initReactI18next)
  .init({
    resources: {
      en,
    },
    lng: localStorage.getItem('a11y-language') || 'en',
    fallbackLng: 'en',
    interpolation: {
      escapeValue: false // React already escapes values
    }
  });

// Handle RTL direction dynamically
i18n.on('languageChanged', (lng) => {
  localStorage.setItem('a11y-language', lng);
  const rtlLanguages = ['ar', 'fa'];
  document.documentElement.dir = rtlLanguages.includes(lng) ? 'rtl' : 'ltr';
  document.documentElement.lang = lng;
  if (lng !== 'en' && !i18n.hasResourceBundle(lng, 'translation')) {
    loadSelectedLocale(lng);
  }
});

// Set initial direction
const initialLng = localStorage.getItem('a11y-language') || 'en';
if (['ar', 'fa'].includes(initialLng)) {
  document.documentElement.dir = 'rtl';
}
document.documentElement.lang = initialLng;
if (initialLng !== 'en') loadSelectedLocale(initialLng);

export default i18n;
