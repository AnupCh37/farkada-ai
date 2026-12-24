"use client";

import { useState, useEffect } from "react";
import LoginPanel, { AuthUser } from "@/components/LoginPanel";
import ShipperPanel from "@/components/ShipperPanel"
import DriverPanel from "@/components/DriverPanel"

export default function Home() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    const savedUser = localStorage.getItem("farkada_user");
    const savedToken = localStorage.getItem("farkada_token");
    if (savedUser && savedToken) {
      const parsedUser = JSON.parse(savedUser);
      if (parsedUser.role === "shipper" || parsedUser.role === "driver") {
        setUser(parsedUser);
      } else {
        localStorage.removeItem("farkada_token");
        localStorage.removeItem("farkada_user");
      }
    }
    setChecking(false);
  }, []);

  function handleLogout() {
    localStorage.removeItem("farkada_token");
    localStorage.removeItem("farkada_user");
    setUser(null);
  }

  if (checking) return null;

  if (!user) {
    return (
      <main className="min-h-screen bg-slate-100 py-16 px-4">
        <LoginPanel onLogin={(u) => setUser(u)} />
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-100 py-8 px-4 space-y-6">
      <div className="max-w-2xl mx-auto flex items-center justify-between bg-white px-5 py-3 rounded-xl border shadow-sm">
        <div>
          <p className="text-sm font-bold text-slate-900">{user.name}</p>
          <p className="text-xs text-slate-500 capitalize">
            {user.role} Account {user.driver_id ? `• ${user.driver_id}` : ""}
          </p>
        </div>
        <button
          onClick={handleLogout}
          className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-lg transition"
        >
          Log Out
        </button>
      </div>

      {user.role === "shipper"
        ? <ShipperPanel shipperName={user.name} />
        : <DriverPanel preferredDriverId={user.driver_id ?? null} />}
    </main>
  );
}