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
    <div
      className="fixed right-3 top-3 z-[2000] inline-flex rounded-lg border border-slate-200 bg-white p-1 shadow-md"
      role="group"
      aria-label={t("Choose language", "भाषा छान्नुहोस्")}
    >
      <button
        type="button"
        aria-pressed={language === "en"}
        onClick={() => setLanguage("en")}
        className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
          language === "en" ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100"
        }`}
      >
        English
      </button>
      <button
        type="button"
        aria-pressed={language === "ne"}
        onClick={() => setLanguage("ne")}
        className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
          language === "ne" ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100"
        }`}
      >
        नेपाली
      </button>
    </div>
  );
}
