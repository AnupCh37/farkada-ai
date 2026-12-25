import { Suspense } from "react";
import TrackingDetail from "@/components/TrackingDetail";

async function TripDetail({
  params,
}: {
  params: Promise<{ trip_id: string }>;
}) {
  const { trip_id: tripId } = await params;
  return <TrackingDetail kind="trip" id={tripId} />;
}

export default function TripDetailPage({
  params,
}: {
  params: Promise<{ trip_id: string }>;
}) {
  return (
    <Suspense fallback={<main className="min-h-screen bg-slate-50 p-8 text-slate-600">Loading trip...</main>}>
      <TripDetail params={params} />
    </Suspense>
  );
}
