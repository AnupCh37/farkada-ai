"use client";

import { useState, useEffect } from "react";
import { apiFetch } from "@/lib/api";
import dynamic from "next/dynamic";

const CorridorMap = dynamic(() => import("@/components/CorridorMap"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-80 rounded-xl bg-slate-100 flex items-center justify-center text-sm text-slate-500">
      Loading map...
    </div>
  ),
});

const PRODUCE_TYPES = ["Tomato", "Cauliflower", "Cabbage", "Potato", "Onion", "Leafy Greens"];

export default function FarmerPanel() {
  const [nodes, setNodes] = useState<string[]>([]);
  const [blockedEdge, setBlockedEdge] = useState<string[] | null>(null);

  const [start, setStart] = useState("Malekhu");
  const [end, setEnd] = useState("Kalimati");
  const [weight, setWeight] = useState(700);
  const [type, setType] = useState("Tomato");

  const [result, setResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    apiFetch("/api/corridor")
      .then((data) => {
        setNodes(data.nodes || []);
        setBlockedEdge(data.blocked_edge || null);
      })
      .catch(console.error);
  }, []);

  async function handleMatch(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    try {
      const data = await apiFetch("/api/match", {
        method: "POST",
        body: JSON.stringify({ start, end, weight: Number(weight), type }),
      });
      setResult(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }

  async function toggleRoadblock() {
    const body = blockedEdge ? {} : { node_a: "Malekhu", node_b: "Dhading" };
    const data = await apiFetch("/api/disruption", {
      method: "POST",
      body: JSON.stringify(body),
    });
    setBlockedEdge(data.blocked_edge || null);
    if (result) {
      const updated = await apiFetch("/api/match", {
        method: "POST",
        body: JSON.stringify({ start, end, weight: Number(weight), type }),
      });
      setResult(updated);
    }
  }

  return (
    <div className="max-w-xl mx-auto p-6 bg-white rounded-2xl shadow-md border space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-slate-900">Farkada AI — Match a Load</h2>
        <button
          onClick={toggleRoadblock}
          className={`px-3 py-1.5 rounded-lg text-sm font-semibold text-white transition ${
            blockedEdge ? "bg-emerald-600 hover:bg-emerald-700" : "bg-red-600 hover:bg-red-700"
          }`}
        >
          {blockedEdge ? "Clear Roadblock" : "Simulate Roadblock"}
        </button>
      </div>

      {blockedEdge && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
          Active Roadblock: <strong>{blockedEdge[0]} ↔ {blockedEdge[1]}</strong>
        </div>
      )}

      <form onSubmit={handleMatch} className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Start Location</label>
            <select
              value={start}
              onChange={(e) => setStart(e.target.value)}
              className="w-full p-2 border rounded-lg text-slate-900"
            >
              {nodes.map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Destination</label>
            <select
              value={end}
              onChange={(e) => setEnd(e.target.value)}
              className="w-full p-2 border rounded-lg text-slate-900"
            >
              {nodes.map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Weight (kg)</label>
            <input
              type="number"
              value={weight}
              onChange={(e) => setWeight(Number(e.target.value))}
              className="w-full p-2 border rounded-lg text-slate-900"
              min={10}
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Produce Type</label>
            <select
              value={type}
              onChange={(e) => setType(e.target.value)}
              className="w-full p-2 border rounded-lg text-slate-900"
            >
              {PRODUCE_TYPES.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
        </div>

        <button
          type="submit"
          disabled={loading}
          className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg transition"
        >
          {loading ? "Finding Best Truck..." : "Find Best Match"}
        </button>
      </form>

      {result && (
        <div className="p-4 bg-slate-50 border rounded-xl space-y-2 text-sm text-slate-800">
          {result.best_match ? (
            <>
              <div className="flex justify-between">
                <span className="font-semibold">Matched Driver:</span>
                <span className="font-mono font-bold text-emerald-700">{result.best_match.driver_id}</span>
              </div>
              <div className="flex justify-between">
                <span className="font-semibold">Match Score:</span>
                <span>{result.best_match.match_score}</span>
              </div>
              <div className="flex justify-between">
                <span className="font-semibold">Detour:</span>
                <span>{result.best_match.detour_km} km</span>
              </div>
              <div>
                <span className="font-semibold block mb-1">Route:</span>
                <p className="p-2 bg-white border rounded-lg font-mono text-xs">
                  {result.best_match.driver_route.join(" → ")}
                </p>
              </div>
              <div className="pt-3">
                <span className="font-semibold block mb-2">Live Route Map:</span>
                <CorridorMap
                  route={result.best_match.driver_route}
                  blockedEdge={blockedEdge}
                />
              </div>
            </>
          ) : (
            <p className="text-red-600 font-medium">No matching driver found for this load.</p>
          )}
        </div>
      )}
    </div>
  );
}