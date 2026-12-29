import { PageLoading } from "@/components/PageLoading";

export default function Loading() {
  return <>
    <noscript className="search-nojs-fallback">
      <style>{".search-nojs-fallback + main.reference-loading { display: none !important; }"}</style>
      <main className="reference-empty" aria-label="Каталог без JavaScript">
        <h1>Каталог</h1>
        <p>Для интерактивного каталога включите JavaScript.</p>
        <p><a className="btn secondary" href="/">Вернуться на главную</a></p>
      </main>
    </noscript>
    <PageLoading title="Каталог" />
  </>;
}
