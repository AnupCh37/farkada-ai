"use client";

import { useState } from "react";
import { apiFetch } from "@/lib/api";
import { useLanguage } from "@/components/LanguageProvider";

export interface AuthUser {
  email: string;
  role: "shipper" | "driver";
  name: string;
  driver_id?: string | null;
  shipper_id?: string | null;
}

interface LoginPanelProps {
  onLogin: (user: AuthUser, token: string) => void;
}

export default function LoginPanel({ onLogin }: LoginPanelProps) {
  const { t } = useLanguage();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submitLogin(loginEmail: string, loginPassword: string) {
    setError("");
    setLoading(true);
    try {
      const data = await apiFetch("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: loginEmail, password: loginPassword }),
      });
      localStorage.setItem("farkada_token", data.access_token);
      localStorage.setItem("farkada_user", JSON.stringify(data.user));
      onLogin(data.user, data.access_token);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t("Login failed", "लगइन असफल भयो"));
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    submitLogin(email, password);
  }

  return (
    <div className="max-w-md mx-auto p-6 bg-white rounded-2xl shadow-md border space-y-6">
      <div className="text-center space-y-1">
        <h1 className="text-2xl font-bold text-slate-900">Farkada AI</h1>
        <p className="text-sm text-slate-600">{t("Sign in to access your logistics dashboard", "आफ्नो ढुवानी ड्यासबोर्डमा जान साइन इन गर्नुहोस्")}</p>
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">{t("Email", "इमेल")}</label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="w-full p-2.5 border rounded-lg text-slate-900"
            required
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">{t("Password", "पासवर्ड")}</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            className="w-full p-2.5 border rounded-lg text-slate-900"
            required
          />
        </div>
        <button
          type="submit"
          disabled={loading}
          className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg transition"
        >
          {loading ? t("Signing in...", "साइन इन हुँदैछ...") : t("Sign In", "साइन इन")}
        </button>
      </form>

    </div>
  );
}