import { Spinner } from "@/components/Spinner";
import { FlightLoader } from "@/components/loading/FlightLoader";

/**
 * Full-segment fallback rendered by a route's `loading.tsx` while its page
 * (and any server data it awaits) is still loading — keeps navigations from
 * looking frozen and stops impatient re-clicks on the link/button that got
 * you here.
 *
 * Customer pages show the flight animation; the admin console keeps a calm
 * spinner. `data-page-loading` tells the global overlay to stay out of the way.
 */
export function PageLoading({
  label = "Loading…",
  variant = "flight",
}: {
  label?: string;
  variant?: "flight" | "admin";
}) {
  return (
    <main
      data-page-loading
      role="status"
      aria-live="polite"
      className="page-shell flex items-center justify-center bg-background px-4 py-10"
    >
      {variant === "flight" ? (
        <FlightLoader label={label} />
      ) : (
        <div className="flex flex-col items-center gap-3 text-muted">
          <Spinner className="size-8 text-accent" />
          <p className="text-sm font-medium">{label}</p>
        </div>
      )}
    </main>
  );
}
