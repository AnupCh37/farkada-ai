"use client";

import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

type Language = "en" | "ne";

interface LanguageContextValue {
  language: Language;
  setLanguage: (language: Language) => void;
  t: (english: string, nepali: string) => string;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);
const LANGUAGE_STORAGE_KEY = "farkada_language";
const LANGUAGE_CHANGE_EVENT = "farkada-language-change";

function getLanguageSnapshot(): Language {
  return localStorage.getItem(LANGUAGE_STORAGE_KEY) === "ne" ? "ne" : "en";
}

function getServerLanguageSnapshot(): Language {
  return "en";
}

function subscribeToLanguage(listener: () => void) {
  const notify = () => listener();
  window.addEventListener("storage", notify);
  window.addEventListener(LANGUAGE_CHANGE_EVENT, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(LANGUAGE_CHANGE_EVENT, notify);
  };
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const language = useSyncExternalStore(
    subscribeToLanguage,
    getLanguageSnapshot,
    getServerLanguageSnapshot,
  );

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  function setLanguage(nextLanguage: Language) {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, nextLanguage);
    document.documentElement.lang = nextLanguage;
    window.dispatchEvent(new Event(LANGUAGE_CHANGE_EVENT));
  }

  const value: LanguageContextValue = {
    language,
    setLanguage,
    t: (english, nepali) => language === "ne" ? nepali : english,
  };

  return (
    <LanguageContext.Provider value={value}>
      {children}
      <LanguageSwitcher />
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) {
    throw new Error("useLanguage must be used within a LanguageProvider.");
  }
  return context;
}

function LanguageSwitcher() {
  const { language, setLanguage, t } = useLanguage();

  return (
    <button
      type="button"
      aria-label={
        language === "en"
          ? t("Switch to Nepali", "नेपालीमा परिवर्तन गर्नुहोस्")
          : t("Switch to English", "अंग्रेजीमा परिवर्तन गर्नुहोस्")
      }
      title={
        language === "en"
          ? t("Switch to Nepali", "नेपालीमा परिवर्तन गर्नुहोस्")
          : t("Switch to English", "अंग्रेजीमा परिवर्तन गर्नुहोस्")
      }
      onClick={() => setLanguage(language === "en" ? "ne" : "en")}
      className="fixed bottom-4 right-4 z-[2000] flex size-10 items-center justify-center rounded-full border border-slate-200 bg-white text-xl shadow-md transition hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
    >
      <span aria-hidden="true">{language === "en" ? "🇳🇵" : "🇬🇧"}</span>
    </button>
  );
}
