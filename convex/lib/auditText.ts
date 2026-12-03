// One ready-to-show Arabic sentence per audit row. Pure.
const VERBS: Record<string, (who: string, d: string) => string> = {
  "testMode.on": (w, d) => `${w} شغّل وضع التجربة${d ? ` (${d})` : ""}`,
  "testMode.off": (w) => `${w} أوقف وضع التجربة؛ صار الإرسال للضيوف الحقيقيين ممكناً`,
  "autoReply.set": (w, d) => `${w}: ${d || "حدّث الرد التلقائي"}`,
  "allowedEmails.add": (w, d) => `${w} أضاف ${d} إلى قائمة المسموح لهم`,
  "allowedEmails.remove": (w, d) => `${w} أزال ${d} من قائمة المسموح لهم وأنهى جلساته`,
  "allowedEmails.role": (w, d) => `${w} غيّر الدور: ${d}`,
  "guest.titles": (_w, d) => d,
  "guest.create": (w, d) => `${w} أضاف الضيف ${d}`,
  "guest.update": (w, d) => `${w} عدّل بيانات الضيف ${d}`,
  "guest.rsvp": (w, d) => `${w} سجّل الرد يدوياً: ${d}`,
  "guest.remove": (w, d) => `${w} حذف الضيف ${d}`,
  "template.create": (w, d) => `${w} أنشأ القالب ${d}`,
  "template.save": (w, d) => `${w} عدّل القالب ${d}`,
  "template.remove": (w, d) => `${w} حذف القالب ${d}`,
  "template.submit": (w, d) => `${w} أرسل القالب ${d} إلى واتساب للمراجعة`,
  "template.category": (_w, d) => `تغيير تصنيف قالب: ${d}`,
  "campaign.start": (w, d) => `${w} بدأ حملة: ${d}`,
  "campaign.pause": (w, d) => `${w} أوقف الحملة ${d}`,
  "campaign.resume": (w, d) => `${w} استأنف الحملة ${d}`,
  "campaign.retryFailed": (w, d) => `${w} أعاد محاولة الرسائل الفاشلة (${d})`,
  "campaign.rateLimited": (_w, d) => `توقّفت حملة تلقائياً لتجاوز حد الإرسال (${d})`,
  "campaign.resendUncertain": (w, d) => `${w} أعاد إرسال رسائل غير مؤكدة (${d})`,
  "campaign.closeUncertain": (w, d) => `${w} أغلق رسائل غير مؤكدة دون إعادة إرسال (${d})`,
  "campaign.acceptTemplateChange": (w, d) => `${w} قبل تغيير القالب للحملة ${d}`,
  "testRecipient.add": (w, d) => `${w} أضاف رقم تجربة ${d}`,
  "testRecipient.update": (w, d) => `${w} عدّل رقم التجربة ${d}`,
  "testRecipient.remove": (w, d) => `${w} أزال رقم التجربة ${d}`,
  "conversation.delete": (w, d) => `${w} حذف محادثة (${d})`,
  "conversation.deleteAll": (w, d) => `${w} حذف كل الرسائل: ${d}`,
  "assignee.email": (w, d) => `${w} ربط مسؤولاً ببريد: ${d}`,
  "assignee.rename": (w, d) => `${w} غيّر اسم مسؤول: ${d}`,
  "guest.assign": (w, d) => `${w} غيّر مسؤول الضيف: ${d}`,
  "assignments.split": (w, d) => `${w} وزّع الضيوف على المسؤولين: ${d}`,
  "sheet.import": (w, d) => `${w} استورد الضيوف من الجدول: ${d}`,
  "mirror.on": (w) => `${w} فعّل مزامنة الجدول`,
  "mirror.off": (w) => `${w} أوقف مزامنة الجدول`,
};

export function auditSentence(action: string, who: string, detail: string): string {
  const f = VERBS[action];
  return f ? f(who, detail ?? "") : `${who}: ${detail || action}`;
}
