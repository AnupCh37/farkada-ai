import { Suspense } from "react";
import TrackingDetail from "@/components/TrackingDetail";

async function ShipmentDetail({
  params,
}: {
  params: Promise<{ request_id: string }>;
}) {
  const { request_id: requestId } = await params;
  return <TrackingDetail kind="shipment" id={requestId} />;
}

export default function ShipmentDetailPage({
  params,
}: {
  params: Promise<{ request_id: string }>;
}) {
  return (
    <Suspense fallback={<main className="min-h-screen bg-slate-50 p-8 text-slate-600">Loading shipment...</main>}>
      <ShipmentDetail params={params} />
    </Suspense>
  );
}
