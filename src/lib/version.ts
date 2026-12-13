// NEXT_PUBLIC_APP_VERSION is inlined at build time (Next) or read at runtime; the Docker
// runner stage only sets APP_VERSION (standalone worker). In the browser APP_VERSION is undefined.
export const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? process.env.APP_VERSION ?? "dev";
