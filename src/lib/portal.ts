/**
 * Authenticated-shell portal target. Dialogs/popovers rendered outside their
 * React parent still stay inside the scoped application theme; the document
 * body fallback is only for legacy/test usage outside the shell.
 */
export function appPortalTarget(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return document.getElementById("sg-app-portal-root") || document.body;
}
