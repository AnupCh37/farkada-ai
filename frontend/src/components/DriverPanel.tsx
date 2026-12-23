"use client";

import { useState, useEffect } from "react";
import { apiFetch } from "@/lib/api";

interface Driver {
  driver_id: string;
  current_weight: number;
  max_weight: number;
  start: string;
  end: string;
}

interface Producer {
  producer_id: string;
  weight: number;
  type: string;
  start: string;
  end: string;
}

export default function DriverPanel() {
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [producers, setProducers] = useState<Producer[]>([]);
  const [selectedDriverId, setSelectedDriverId] = useState<string>("");
  const [acceptedIds, setAcceptedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([apiFetch("/api/drivers"), apiFetch("/api/producers")])
      .then(([drvData, prdData]) => {
        setDrivers(drvData);
        setProducers(prdData);
        if (drvData.length > 0) setSelectedDriverId(drvData[0].driver_id);
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  const driver = drivers.find((d) => d.driver_id === selectedDriverId);

  if (loading) {
    return <p className="text-center text-slate-600 py-8">Loading driver data...</p>;
  }

  if (!driver) {
    return <p className="text-center text-red-600 py-8">No drivers found.</p>;
  }

  // Calculate remaining space (including any loads accepted in this session)
  const acceptedWeight = producers
    .filter((p) => acceptedIds.includes(p.producer_id))
    .reduce((sum, p) => sum + p.weight, 0);

  const usedWeight = driver.current_weight + acceptedWeight;
  const remainingCap = Math.max(0, driver.max_weight - usedWeight);
  const fillPct = Math.min(100, Math.round((usedWeight / driver.max_weight) * 100));

  // Show loads that fit in remaining capacity and match destination
  const compatibleLoads = producers.filter(
    (p) =>
      p.end === driver.end &&
      (acceptedIds.includes(p.producer_id) || p.weight <= remainingCap)
  );

  function toggleAccept(producerId: string) {
    setAcceptedIds((prev) =>
      prev.includes(producerId)
        ? prev.filter((id) => id !== producerId)
        : [...prev, producerId]
    );
  }

  return (
    <div className="max-w-2xl mx-auto p-6 bg-white rounded-2xl shadow-md border space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <h2 className="text-xl font-bold text-slate-900">Driver Dashboard</h2>
        <select
          value={selectedDriverId}
          onChange={(e) => {
            setSelectedDriverId(e.target.value);
            setAcceptedIds([]);
          }}
          className="p-2 border rounded-lg text-sm font-mono text-slate-900"
        >
          {drivers.map((d) => (
            <option key={d.driver_id} value={d.driver_id}>
              {d.driver_id} ({d.start} → {d.end})
            </option>
          ))}
        </select>
      </div>

      {/* Truck Status Card */}
      <div className="p-4 bg-slate-50 border rounded-xl space-y-3">
        <div className="flex justify-between text-sm">
          <span className="font-semibold text-slate-700">Active Return Route:</span>
          <span className="font-mono font-bold text-slate-900">
            {driver.start} → {driver.end}
          </span>
        </div>

        <div>
          <div className="flex justify-between text-xs text-slate-600 mb-1">
            <span>Payload: {usedWeight} / {driver.max_weight} kg ({fillPct}%)</span>
            <span className="font-semibold text-emerald-700">{remainingCap} kg available</span>
          </div>
          <div className="w-full h-3 bg-slate-200 rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-600 transition-all"
              style={{ width: `${fillPct}%` }}
            />
          </div>
        </div>
      </div>

      {/* Compatible Loads List */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold text-slate-700 uppercase tracking-wide">
          Available Loads Along Your Destination ({compatibleLoads.length})
        </h3>

        <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
          {compatibleLoads.slice(0, 15).map((p) => {
            const isAccepted = acceptedIds.includes(p.producer_id);
            return (
              <div
                key={p.producer_id}
                className={`flex items-center justify-between p-3 rounded-xl border text-sm transition ${
                  isAccepted ? "bg-emerald-50 border-emerald-300" : "bg-white border-slate-200"
                }`}
              >
                <div>
                  <p className="font-semibold text-slate-900">
                    {p.type} — {p.weight} kg
                  </p>
                  <p className="text-xs text-slate-600 font-mono">
                    {p.producer_id} • {p.start} → {p.end}
                  </p>
                </div>
                <button
                  onClick={() => toggleAccept(p.producer_id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                    isAccepted
                      ? "bg-emerald-600 text-white hover:bg-emerald-700"
                      : "bg-slate-900 text-white hover:bg-slate-800"
                  }`}
                >
                  {isAccepted ? "Accepted ✓" : "Accept Load"}
                </button>
              </div>
            );
          })}
          {compatibleLoads.length === 0 && (
            <p className="text-sm text-slate-500 text-center py-4">
              No remaining loads fit your current truck capacity.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}