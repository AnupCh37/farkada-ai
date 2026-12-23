"use client";

import { useState } from "react";
import FarmerPanel from "@/components/FramerPanel"
import DriverPanel from "@/components/DriverPanel"

export default function Home() {
  const [role, setRole] = useState<"farmer" | "driver">("farmer");

  return (
    <main className="min-h-screen bg-slate-100 py-10 px-4 space-y-6">
      <div className="max-w-2xl mx-auto flex justify-center gap-2 bg-white p-1.5 rounded-xl border shadow-sm w-fit">
        <button
          onClick={() => setRole("farmer")}
          className={`px-5 py-2 rounded-lg text-sm font-semibold transition ${
            role === "farmer" ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
          }`}
        >
          Farmer View
        </button>
        <button
          onClick={() => setRole("driver")}
          className={`px-5 py-2 rounded-lg text-sm font-semibold transition ${
            role === "driver" ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
          }`}
        >
          Driver View
        </button>
      </div>

      {role === "farmer" ? <FarmerPanel /> : <DriverPanel />}
    </main>
  );
}