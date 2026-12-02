// The app's type check reaches convex/ through convex/_generated/api.d.ts.
// Convex functions read `process.env`; declare it here so the browser build
// does not need Node's types.
declare const process: { env: Record<string, string | undefined> };
