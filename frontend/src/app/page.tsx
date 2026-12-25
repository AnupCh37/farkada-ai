"use client";

import { startTransition, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Sprout, Truck } from "lucide-react";
import DriverPanel from "@/components/DriverPanel";
import ShipperPanel from "@/components/ShipperPanel";
import type { AuthUser } from "@/components/LoginPanel";

export default function Home() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    const savedUser = localStorage.getItem("farkada_user");
    const savedToken = localStorage.getItem("farkada_token");
    if (savedUser && savedToken) {
      const parsedUser: AuthUser = JSON.parse(savedUser);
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

  if (user) {
    return (
      <main data-theme={user.role} className="min-h-screen space-y-6 bg-slate-100 px-4 py-8">
        <div className="mx-auto flex max-w-7xl items-center justify-between rounded-xl border bg-white px-5 py-3 shadow-sm">
          <div>
            <p className="text-sm font-bold text-slate-900">{user.name}</p>
            <p className="text-xs capitalize text-slate-500">
              {user.role} Account{" "}
              {user.driver_id || user.shipper_id
                ? `• ${user.driver_id || user.shipper_id}`
                : ""}
            </p>
          </div>
          <button
            onClick={handleLogout}
            className="rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-200"
          >
            Log Out
          </button>
        </div>

        {user.role === "shipper"
          ? <ShipperPanel shipperName={user.name} shipperId={user.shipper_id ?? ""} />
          : <DriverPanel preferredDriverId={user.driver_id ?? null} />}
      </main>
    );
  }

  return (
    <main data-theme="combined" className="min-h-screen bg-slate-50 text-slate-900">
      <header className="mx-auto flex max-w-7xl items-center justify-between px-6 py-6 lg:px-8">
        <Link href="/" className="flex items-center gap-3" aria-label="Farkada AI home">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-600 text-white">
            <Truck size={21} aria-hidden="true" />
          </span>
          <span className="text-lg font-bold tracking-tight">Farkada AI</span>
        </Link>
        <Link
          href="/sign-in"
          className="rounded-lg px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-white hover:text-emerald-700"
        >
          Sign in
        </Link>
      </header>

      <section className="mx-auto grid max-w-7xl items-center gap-12 px-6 pb-16 pt-10 lg:grid-cols-2 lg:px-8 lg:pb-24 lg:pt-16">
        <div className="max-w-xl">
          <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-emerald-800">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            Smarter trips. Stronger connections.
          </span>
          <h1 className="mt-6 text-4xl font-bold leading-tight tracking-tight text-slate-950 sm:text-5xl lg:text-6xl">
            Every journey carries{" "}
            <span className="text-emerald-700">more.</span>
          </h1>
          <p className="mt-6 text-lg leading-8 text-slate-600">
            Connect Shippers with drivers heading their way. Make better use of
            every trip and get goods moving with Farkada AI.
          </p>
          <div className="mt-9 flex flex-col gap-3 sm:flex-row">
            <Link
              href="/register"
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-700 px-6 py-3.5 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
            >
              Create an account <ArrowRight size={17} aria-hidden="true" />
            </Link>
            <Link
              href="/sign-in"
              className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-6 py-3.5 text-sm font-semibold text-slate-800 transition hover:border-slate-400 hover:bg-slate-50"
            >
              Sign in
            </Link>
          </div>
          <p className="mt-5 text-sm text-slate-500">
            For drivers and Shippers moving goods across Nepal.
          </p>
        </div>

        <div className="relative mx-auto w-full max-w-lg">
          <div className="absolute -inset-5 rounded-[2rem] bg-emerald-100/70 blur-2xl" />
          <div className="relative overflow-hidden rounded-3xl border border-slate-200 bg-white p-6 shadow-xl shadow-slate-200/70 sm:p-8">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-slate-500">One shared road</p>
                <h2 className="mt-1 text-xl font-bold text-slate-900">A better way forward</h2>
              </div>
              <span className="rounded-xl bg-emerald-50 p-3 text-emerald-700">
                <Sprout size={23} aria-hidden="true" />
              </span>
            </div>
            <div className="my-8 flex items-center gap-3">
              <span className="h-3 w-3 rounded-full border-[3px] border-emerald-600 bg-white" />
              <div className="h-px flex-1 border-t-2 border-dashed border-emerald-300" />
              <span className="h-3 w-3 rounded-full bg-emerald-600 ring-4 ring-emerald-100" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="theme-driver-role role-card rounded-2xl p-4">
                <span className="role-icon mb-3 inline-flex rounded-lg p-2">
                  <Truck size={19} aria-hidden="true" />
                </span>
                <p className="role-title font-semibold">For drivers</p>
                <p className="mt-1 text-sm leading-5 text-slate-600">Put spare capacity to work.</p>
              </div>
              <div className="theme-shipper-role role-card rounded-2xl p-4">
                <span className="role-icon mb-3 inline-flex rounded-lg p-2">
                  <Sprout size={19} aria-hidden="true" />
                </span>
                <p className="role-title font-semibold">For Shippers</p>
                <p className="mt-1 text-sm leading-5 text-slate-600">Find a ride for your goods.</p>
              </div>
            </div>
            <p className="mt-5 rounded-xl border border-slate-100 bg-white px-4 py-3 text-sm text-slate-600">
              Connecting the right load with the right journey.
            </p>
          </div>
        </div>
      </section>
      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-col gap-2 px-6 py-5 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between lg:px-8">
          <span>Farkada AI · Better journeys for everyone.</span>
          <span>Built for Nepal&apos;s roads and communities.</span>
        </div>
      </footer>
    </main>
  );
}
