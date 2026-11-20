import type { Metadata } from "next";
import { ManageBookingLookupForm } from "@/components/manage/ManageBookingLookupForm";

export const metadata: Metadata = {
  title: "Manage booking",
  description: "Find your flight booking to add extra baggage.",
};

export default async function ManageBookingLookupPage({
  searchParams,
}: {
  searchParams: Promise<{ ref?: string }>;
}) {
  const { ref } = await searchParams;
  return (
    <main className="page-shell bg-background pb-safe">
      <div className="mx-auto w-full max-w-xl px-4 py-10 sm:px-6 sm:py-14">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">
          Manage booking
        </p>
        <h1 className="heading-gradient mt-2 font-[family-name:var(--font-syne)] text-3xl font-semibold tracking-tight">
          Find your booking
        </h1>
        <p className="mt-2 text-sm text-muted">
          Add extra checked baggage to a paid booking, up to 24 hours before
          departure.
        </p>
        <div className="mt-8 rounded-2xl border border-line bg-white p-5 shadow-[0_8px_28px_rgba(15,23,42,0.06)] sm:p-7">
          <ManageBookingLookupForm initialRef={(ref ?? "").slice(0, 20)} />
        </div>
      </div>
    </main>
  );
}
