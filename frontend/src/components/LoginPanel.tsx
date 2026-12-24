"use client";

import { useState } from "react";
import { apiFetch } from "@/lib/api";

export interface AuthUser {
  email: string;
  role: "shipper" | "driver";
  name: string;
  driver_id?: string | null;
}

interface LoginPanelProps {
  onLogin: (user: AuthUser, token: string) => void;
}

export default function LoginPanel({ onLogin }: LoginPanelProps) {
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
      setError(err instanceof Error ? err.message : "Login failed");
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
        <p className="text-sm text-slate-600">Sign in to access your logistics dashboard</p>
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Email</label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="shipper@farkada.ai"
            className="w-full p-2.5 border rounded-lg text-slate-900"
            required
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Password</label>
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
          {loading ? "Signing in..." : "Sign In"}
        </button>
      </form>

      <div className="pt-4 border-t space-y-2">
        <p className="text-xs font-semibold text-slate-500 text-center uppercase tracking-wide">
          Quick Demo Login
        </p>
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => submitLogin("shipper@farkada.ai", "password123")}
            className="py-2 px-3 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-sm font-semibold rounded-lg transition"
          >
            Login as Shipper
          </button>
          <button
            type="button"
            onClick={() => submitLogin("driver@farkada.ai", "password123")}
            className="py-2 px-3 bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-800 text-sm font-semibold rounded-lg transition"
          >
            Login as Driver
          </button>
        </div>
      </div>
    </div>
  );
}