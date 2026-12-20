/** True when this instance is serving a production deployment. VERCEL_ENV is
 *  authoritative on Vercel; outside Vercel NODE_ENV is the only available signal. */
export function isProductionRuntime(): boolean {
  return process.env.VERCEL_ENV === "production" ||
    (process.env.NODE_ENV === "production" && !process.env.VERCEL_ENV);
}

/** Local filesystem uploads are valid only for a developer machine. Vercel
 *  preview filesystems are ephemeral too, even though previews are not the
 *  production deployment for feature-gating purposes. */
export function localFilesystemStorageAllowed(): boolean {
  return process.env.NODE_ENV !== "production" && !process.env.VERCEL;
}
