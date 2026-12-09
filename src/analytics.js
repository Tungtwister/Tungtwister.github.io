/*
 * Thin wrapper around GoatCounter (loaded in public/index.html).
 * Every call is a no-op if the script hasn't loaded yet or is blocked
 * (ad blockers, privacy extensions), so tracking can never break the site.
 *
 * Only event names are sent, never anything a visitor typed.
 */

function counter() {
  return typeof window !== "undefined" && window.goatcounter && typeof window.goatcounter.count === "function"
    ? window.goatcounter
    : null;
}

/** Count a named event, e.g. track("open-resume", "Opened My Resume"). */
export function track(name, title) {
  const gc = counter();
  if (!gc) return;
  try {
    gc.count({ path: name, title: title || name, event: true });
  } catch {
    // never let analytics throw into the app
  }
}

/** Count a page view for the current URL (used when the #hash route changes). */
export function trackPageView() {
  const gc = counter();
  if (!gc) return;
  try {
    gc.count();
  } catch {
    // ignore
  }
}
