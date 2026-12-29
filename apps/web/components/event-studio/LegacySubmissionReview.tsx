import Link from "next/link";
import { LEGACY_SUBMISSION_REVIEW_MESSAGE } from "./adapter";

export default function LegacySubmissionReview() {
  return (
    <main className="event-studio-shell">
      <div className="studio-loading-panel">
        <p className="studio-eyebrow">Конструктор события</p>
        <h1 className="event-studio-loading-title">Проверьте предыдущую отправку</h1>
        <p role="alert">{LEGACY_SUBMISSION_REVIEW_MESSAGE}</p>
        <Link className="btn" prefetch={false} href="/cabinet">Открыть кабинет</Link>{" "}
        <Link className="btn secondary" prefetch={false} href="/">На главную</Link>
      </div>
    </main>
  );
}
