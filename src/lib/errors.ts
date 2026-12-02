import { ConvexError } from "convex/values";

const GENERIC = "تعذّر إتمام العملية. حاول مرة أخرى.";

/** Arabic message for any thrown value; ConvexError messages are shown as they are. */
export function errorText(e: unknown): string {
  if (e instanceof ConvexError) {
    const d = e.data as unknown;
    if (typeof d === "string" && d.trim()) return d;
    if (d && typeof d === "object" && "message" in d && typeof (d as { message: unknown }).message === "string") {
      return (d as { message: string }).message;
    }
    return GENERIC;
  }
  if (e instanceof Error) {
    if (/network|fetch|connection/i.test(e.message)) return "انقطع الاتصال بالخادم. تحقّق من الشبكة وحاول مرة أخرى.";
    // Server errors that are not ConvexError arrive in English with a request id; keep them out of the UI.
    if (/[؀-ۿ]/.test(e.message)) return e.message;
  }
  return GENERIC;
}
