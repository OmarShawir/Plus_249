/**
 * Short privacy notice for Murshid (Phase 7). Native <details>, so it works without JS
 * state and is keyboard accessible. Keep the text in sync with what the server stores:
 * - usage_log: no question text (time, subject, latency, tokens, refused, error code);
 * - qa_cache: normalized question + answer, for repeated questions;
 * - feedback: question, answer and note, only when the student reports an answer;
 * - rate_limits: a salted hash of the IP plus the random device id.
 */
export default function MurshidPrivacyNote() {
  return (
    <details className="group">
      <summary
        className="cursor-pointer list-none underline-offset-2 hover:underline focus:outline-none focus-visible:underline"
        aria-label="الخصوصية: ما الذي يُرسل ويُحفظ"
      >
        الخصوصية
      </summary>
      <div
        className="mt-2 space-y-1.5 rounded-lg border p-3 text-start leading-relaxed"
        style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-secondary)", color: "var(--text-secondary)" }}
      >
        <p>
          <strong>ما الذي يُرسل:</strong> نص سؤالك فقط، مع رقم عشوائي لهذا الجهاز لتحديد عدد الأسئلة. لا نطلب اسماً
          ولا حساباً.
        </p>
        <p>
          <strong>كيف تُصاغ الإجابة:</strong> يُرسل السؤال ومقاطع من الكتاب المدرسي إلى خدمة ذكاء اصطناعي خارجية
          (Google Gemini) لكتابة الإجابة. لذلك لا تكتب أي معلومات شخصية في السؤال.
        </p>
        <p>
          <strong>ما الذي يُحفظ:</strong> بيانات تشغيل بلا نص السؤال (الوقت، المادة، مدة الرد). قد يُحفظ السؤال المتكرر
          مع إجابته لتسريع الرد على الآخرين. وإذا أبلغت عن إجابة خاطئة نحفظ السؤال والإجابة وملاحظتك لتحسين المرشد.
        </p>
        <p>
          <strong>دقة الإجابات:</strong> يجيب المرشد من الكتاب فقط وقد يخطئ. راجع الصفحة المذكورة في المصدر.
        </p>
      </div>
    </details>
  );
}
