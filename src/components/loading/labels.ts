/** Customer wording for where a link is going (loading overlay). */
export function customerNavLabel(path: string): string {
  if (path.startsWith("/flights")) return "Finding your flights…";
  if (/^\/checkout\/[^/]+\/seats/.test(path)) return "Loading the seat map…";
  if (/^\/checkout\/[^/]+\/passengers/.test(path)) return "Preparing passenger details…";
  if (/^\/checkout\/[^/]+\/(card|bank)/.test(path)) return "Preparing secure payment…";
  if (path.startsWith("/checkout")) return "Preparing your booking…";
  if (path.startsWith("/confirmation")) return "Confirming your booking…";
  if (path.startsWith("/cart")) return "Opening your cart…";
  if (path.startsWith("/manage-booking")) return "Opening your booking…";
  if (path.startsWith("/cargo")) return "Loading cargo services…";
  if (path === "/") return "Taking you home…";
  return "Loading…";
}

/** Payments and bookings must not be abandoned halfway. */
export function customerHint(label: string, slow: boolean): string | undefined {
  if (/payment|confirming your booking/i.test(label)) {
    return "Please don’t close or refresh this page.";
  }
  return slow ? "Still working — thanks for your patience." : undefined;
}
