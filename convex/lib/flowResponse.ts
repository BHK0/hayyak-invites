/** Flow completion is user input. Never render HTML, trust a guest id from the
 * response, or interpret arbitrary choice labels as attendance. */
const labels: Record<string, string> = {
  rsvp: "الحضور", attendance: "الحضور", companions: "عدد المرافقين", names: "أسماء المرافقين",
  transport: "النقل", notes: "ملاحظات",
};

export function flowResponse(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 32000) return null;
  try {
    const obj = JSON.parse(raw);
    if (!obj || Array.isArray(obj) || typeof obj !== "object") return null;
    const { flow_token, ...answers } = obj;
    const attendance = String(answers.rsvp ?? answers.attendance ?? "").trim().toLowerCase();
    const rsvp = ["yes", "confirmed", "true", "confirm", "نعم"].includes(attendance) ? "confirmed" as const :
      ["no", "declined", "false", "decline", "لا"].includes(attendance) ? "declined" as const : undefined;
    const lines = Object.entries(answers).slice(0, 50).map(([k,v]) => {
      const title = Object.hasOwn(labels, k) ? labels[k] : k;
      const value = typeof v === "string" ? v : JSON.stringify(v);
      return title + " — " + (["attendance", "rsvp"].includes(k) && rsvp ? (rsvp === "confirmed" ? "تأكيد" : "اعتذار") : value);
    });
    return { body: ["رد على نموذج", ...lines].join("\n").slice(0, 4096), token: typeof flow_token === "string" ? flow_token : undefined, answers: JSON.stringify(answers), rsvp };
  } catch {
    return null;
  }
}
