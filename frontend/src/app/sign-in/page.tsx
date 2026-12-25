"use client";

import { startTransition, useEffect, useState } from "react";
import Link from "next/link";
import LoginPanel, { AuthUser } from "@/components/LoginPanel";
import ShipperPanel from "@/components/ShipperPanel";
import DriverPanel from "@/components/DriverPanel";
import { useLanguage } from "@/components/LanguageProvider";

export default function SignInPage() {
  const { t } = useLanguage();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    const savedUser = localStorage.getItem("farkada_user");
    const savedToken = localStorage.getItem("farkada_token");
    if (savedUser && savedToken) {
      const parsedUser = JSON.parse(savedUser);
      if (parsedUser.role !== "shipper" && parsedUser.role !== "driver") {
        localStorage.removeItem("farkada_token");
        localStorage.removeItem("farkada_user");
      } else {
        startTransition(() => setUser(parsedUser));
      }
    }
    startTransition(() => setChecking(false));
  }, []);

  function handleLogout() {
    localStorage.removeItem("farkada_token");
    localStorage.removeItem("farkada_user");
    setUser(null);
  }

  if (checking) return null;

  if (!user) {
    return (
      <main data-theme="combined" className="min-h-screen bg-slate-100 px-4 py-16">
        <div className="mx-auto mb-5 max-w-md">
          <Link href="/" className="text-sm font-semibold text-slate-600 hover:text-emerald-700">
            {t("Back to home", "गृहपृष्ठमा फर्कनुहोस्")}
          </Link>
        </div>
        <LoginPanel onLogin={(loggedInUser) => setUser(loggedInUser)} />
      </main>
    );
  }

  return (
    <main data-theme={user.role} className="min-h-screen space-y-6 bg-slate-100 px-4 py-8">
      <div className="mx-auto flex max-w-7xl items-center justify-between rounded-xl border bg-white px-5 py-3 shadow-sm">
        <div>
          <p className="text-sm font-bold text-slate-900">{user.name}</p>
          <p className="text-xs capitalize text-slate-500">
            {t(user.role === "driver" ? "Driver" : "Shipper", user.role === "driver" ? "चालक" : "सामान पठाउने")} {t("Account", "खाता")}{" "}
            {user.driver_id || user.shipper_id
              ? `• ${user.driver_id || user.shipper_id}`
              : ""}
          </p>
        </div>
        <button
          onClick={handleLogout}
          className="rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-200"
        >
          {t("Log Out", "लग आउट")}
        </button>
      </div>

      {user.role === "shipper"
        ? <ShipperPanel shipperName={user.name} shipperId={user.shipper_id ?? ""} />
        : <DriverPanel preferredDriverId={user.driver_id ?? null} />}
    </main>
  );
}
