"use client";

import Link from "next/link";
import { EditionToggle } from "./EditionToggle";
import { useCallback, useEffect, useRef, useState } from "react";
import brandStyles from "./SiteBrandMenu.module.css";
import { usePathname } from "next/navigation";
import { BrandLockup } from "@/components/BrandLockup";
import { WorkspaceNavigation } from "@/components/WorkspaceNavigation";
import { WorkspaceSwitcher } from "@/components/WorkspaceSwitcher";
import { api, getActiveOrg, getToken, setToken, trackClientEvent } from "@/lib/api";
import { orgKindToCabinetMode, supplyCalendarHref, supplyRequestsHref, type CabinetMode } from "@/lib/cabinetRoutes";
import { loginHref } from "@/lib/next";
import { isEventStudioMapV1 } from "@/lib/features";

const ADMIN_KEY = "booker.admin";
const DEFAULT_TITLE = "Букер — сделки с артистами и площадками";

function tabTitle(path: string): string {
  if (path === "/") return DEFAULT_TITLE;
  if (path.startsWith("/search")) return "Каталог · Букер";
  if (path.startsWith("/events/new")) return "Новая заявка · Букер";
  if (path.startsWith("/events/")) return "Событие · Букер";
  if (path.startsWith("/cabinet")) return "Сделки · Букер";
  if (path.startsWith("/profile")) return "Профиль · Букер";
  if (path.startsWith("/admin")) return "Пульт · Букер";
  if (path.startsWith("/login")) return "Вход · Букер";
  if (path.startsWith("/support")) return "Поддержка · Букер";
  if (path.startsWith("/faq")) return "Помощь · Букер";
  if (path.startsWith("/for-artists")) return "Для артистов · Букер";
  if (path.startsWith("/deals/")) return "Deal Room · Букер";
  if (path.startsWith("/artists/")) return "Артист · Букер";
  if (path.startsWith("/venues/")) return "Площадка · Букер";
  if (path === "/legal") return "Правовые документы · Букер";
  if (path.startsWith("/legal/offer")) return "Оферта · Букер";
  if (path.startsWith("/legal/privacy")) return "Персональные данные · Букер";
  if (path.startsWith("/legal/cookies")) return "Cookie-файлы · Букер";
  if (path.startsWith("/legal/disputes")) return "Споры · Букер";
  if (path.startsWith("/legal/suppliers")) return "Исполнители · Букер";
  if (path.startsWith("/legal/cancellation")) return "Отмены · Букер";
  return DEFAULT_TITLE;
}

// A lazy App Router child can suspend after React has claimed #content.
// Retry the child in its own component, without claiming the same DOM node twice.
function RouteContent({ children }: { children: React.ReactNode }) {
  return children;
}

export function SiteChrome({ children }: { children: React.ReactNode }) {
  const [authed, setAuthed] = useState(false);
  const [admin, setAdmin] = useState(false);
  const [cabinetMode, setCabinetMode] = useState<CabinetMode | null>(null);
  const brandMenuRef = useRef<HTMLDetailsElement>(null);
  const [brandMenuOpen, setBrandMenuOpen] = useState(false);
  const [brandMenuEnhanced, setBrandMenuEnhanced] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState<"desktop" | "mobile" | null>(null);
  const notificationsDesktopRef = useRef<HTMLSpanElement>(null);
  const notificationsMobileRef = useRef<HTMLSpanElement>(null);
  const [notifications, setNotifications] = useState<
    { id: string; subject?: string | null; body?: string | null }[]
  >([]);
  const [notificationsStatus, setNotificationsStatus] = useState<"loading" | "ready" | "error">("loading");
  const [notificationsRetry, setNotificationsRetry] = useState(0);
  const path = usePathname();
  // Флаг студии зависит от window.location.search — считаем только после маунта,
  // иначе SSR и первая клиентская отрисовка расходятся (hydration mismatch).
  const [fullScreenStudio, setFullScreenStudio] = useState(false);

  const closeBrandMenu = useCallback((restoreFocus = false) => {
    const details = brandMenuRef.current;
    if (details?.open) details.open = false;
    setBrandMenuOpen(false);
    if (restoreFocus) details?.querySelector("summary")?.focus({ preventScroll: true });
  }, []);

  useEffect(() => setBrandMenuEnhanced(true), []);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const details = brandMenuRef.current;
      if (details?.open && !details.contains(event.target as Node)) closeBrandMenu();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      const details = brandMenuRef.current;
      if (event.key === "Escape" && details?.open) {
        event.preventDefault();
        closeBrandMenu(details.contains(document.activeElement));
      }
    };
    const breakpoint = window.matchMedia("(max-width: 767px)");
    const closeOnBreakpoint = () => closeBrandMenu();
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    breakpoint.addEventListener("change", closeOnBreakpoint);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
      breakpoint.removeEventListener("change", closeOnBreakpoint);
    };
  }, [closeBrandMenu]);

  useEffect(() => {
    if (!notificationsOpen) return;
    const activeRef = notificationsOpen === "mobile" ? notificationsMobileRef : notificationsDesktopRef;
    const closeOutside = (event: PointerEvent) => {
      if (!activeRef.current?.contains(event.target as Node)) setNotificationsOpen(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setNotificationsOpen(null);
        if (activeRef.current?.contains(document.activeElement)) activeRef.current.querySelector("button")?.focus();
      }
    };
    const mobileBreakpoint = window.matchMedia("(max-width: 767px)");
    const closeOnBreakpoint = () => setNotificationsOpen(null);
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    mobileBreakpoint.addEventListener("change", closeOnBreakpoint);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
      mobileBreakpoint.removeEventListener("change", closeOnBreakpoint);
    };
  }, [notificationsOpen]);

  useEffect(() => {
    setAuthed(Boolean(getToken()));
    setAdmin(localStorage.getItem(ADMIN_KEY) === "1");
    setNotificationsOpen(null);
    closeBrandMenu();
  }, [path, closeBrandMenu]);

  useEffect(() => {
    if (!getToken()) {
      setCabinetMode(null);
      return;
    }
    void api<{
      organizations?: { id: string; kind: string }[];
      active_organization_id?: string;
    }>("/me")
      .then((me) => {
        const activeOrgId = getActiveOrg() || me.active_organization_id || me.organizations?.[0]?.id;
        const org = me.organizations?.find((o) => o.id === activeOrgId) || me.organizations?.[0];
        setCabinetMode(org ? orgKindToCabinetMode(org.kind) : null);
      })
      .catch(() => setCabinetMode(null));
  }, [path, authed]);

  useEffect(() => {
    if (!authed || !getToken()) {
      setNotifications([]);
      setNotificationsStatus("loading");
      setNotificationsOpen(null);
      return;
    }
    const controller = new AbortController();
    setNotifications([]);
    setNotificationsStatus("loading");
    void api<{ items: { id: string; subject?: string | null; body?: string | null }[] }>("/notifications", { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        setNotifications(res.items || []);
        setNotificationsStatus("ready");
      })
      .catch(() => {
        if (!controller.signal.aborted) setNotificationsStatus("error");
      });
    return () => controller.abort();
  }, [path, authed, notificationsRetry]);

  useEffect(() => {
    setFullScreenStudio(path === "/events/new" && isEventStudioMapV1());
  }, [path]);

  useEffect(() => {
    // Message routes have exact role-specific server metadata; let Next own their title.
    // Public profile titles include the resource name from generateMetadata; do not
    // replace them with a generic client title while the profile request loads/retries.
    const hasServerProfileTitle = /^\/(artists|venues)\/[^/]+\/?$/.test(path);
    if (!hasServerProfileTitle && !/^\/cabinet\/(customer|performer|venue)\/messages\/?$/.test(path)) {
      let title = tabTitle(path);
      if (path.startsWith("/search")) {
        const city = new URLSearchParams(window.location.search).get("city");
        title = city ? `Каталог — ${city} · Букер` : title;
      }
      document.title = title;
    }
    if (getToken()) {
      trackClientEvent("page.view", { path });
    }
  }, [path]);

  useEffect(() => {
    if (fullScreenStudio) return;
    const onScroll = () => {
      const h = document.documentElement;
      brandMenuRef.current?.toggleAttribute("data-scrolled", h.scrollTop > 32);
      const bar = document.getElementById("scroll-progress");
      if (!bar) return;
      const max = h.scrollHeight - h.clientHeight;
      const p = max > 0 ? Math.min(1, h.scrollTop / max) : 0;
      bar.style.transform = `scaleX(${p})`;
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      const bar = document.getElementById("scroll-progress");
      bar?.style.removeProperty("transform");
    };
  }, [path, fullScreenStudio]);

  const isSupply = cabinetMode === "performer" || cabinetMode === "venue";
  const cabinetHref = cabinetMode ? `/cabinet/${cabinetMode}` : "/cabinet";
  const calendarHref = cabinetMode && isSupply ? supplyCalendarHref(cabinetMode) : cabinetHref;
  const requestsHref = cabinetMode && isSupply ? supplyRequestsHref(cabinetMode) : cabinetHref;
  const primaryWorkHref = isSupply ? calendarHref : "/events/new";
  const primaryWorkLabel = isSupply ? "Мой календарь" : "Создать заявку";
  const onCalendar = isSupply && path.includes("/calendar");
  const onRequests = isSupply && path.includes("/requests");
  // Artistic Home and all Studio variants retain their existing navigation,
  // including the legacy outer logo where the full-screen flag is disabled.
  const preserveArtisticBrand = path === "/" || path === "/events/new" || path === "/assemble";

  // Only existing destinations, with the same authenticated workspace distinction
  // as the surrounding chrome. The native disclosure also works without JS.
  const brandLinks = [{ href: "/", label: "Главная" }];
  if (!authed) {
    brandLinks.push(
      { href: "/search?kind=artist", label: "Найти артиста" },
      { href: "/search?kind=service", label: "Услуги" },
      { href: "/for-artists", label: "Артистам" },
      { href: "/faq", label: "Как это работает" },
      { href: loginHref(path), label: "Войти" },
    );
  } else {
    if (cabinetMode === "customer") brandLinks.push(
      { href: "/search", label: "Каталог" },
      { href: "/events/new", label: "Создать заявку" },
    );
    brandLinks.push({ href: cabinetHref, label: "Кабинет" });
    if (isSupply) brandLinks.push(
      { href: calendarHref, label: "Календарь" },
      { href: requestsHref, label: "Заявки" },
    );
    if (cabinetMode) brandLinks.push({ href: `${cabinetHref}/messages`, label: "Сообщения" });
    brandLinks.push({ href: "/profile", label: "Профиль" });
    if (admin) brandLinks.push({ href: "/admin", label: "Оператор" });
  }

  function renderNotifications(mode: "desktop" | "mobile") {
    const mobile = mode === "mobile";
    const anchorRef = mobile ? notificationsMobileRef : notificationsDesktopRef;
    const open = notificationsOpen === mode;
    const panelId = mobile ? "notification-list-mobile" : "notification-list";
    return (
      <span ref={anchorRef} style={mobile ? { flexShrink: 0 } : { position: "relative" }}>
        <button
          type="button"
          className="linkish"
          aria-label={mobile ? `Уведомления${notifications.length ? `, ${notifications.length}` : ""}` : undefined}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => {
            closeBrandMenu();
            setNotificationsOpen((current) => current === mode ? null : mode);
          }}
          style={mobile ? { position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center", width: 44, minWidth: 44, minHeight: 44, padding: 0 } : undefined}
        >
          {mobile ? (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
            </svg>
          ) : "Уведомления"}
          {notifications.length > 0 ? (
            <span className="chip wait" aria-hidden={mobile || undefined} style={mobile ? { position: "absolute", right: 0, top: 0, minHeight: 16, padding: "0 4px", fontSize: 10 } : { marginLeft: 6 }}>
              {mobile && notifications.length > 99 ? "99+" : notifications.length}
            </span>
          ) : null}
        </button>
        {open ? (
          <div
            className="card surface-glass"
            id={panelId}
            role="region"
            aria-label="Уведомления"
            aria-busy={notificationsStatus === "loading"}
            style={{
              position: "absolute",
              right: mobile ? 12 : 0,
              top: "calc(100% + 8px)",
              zIndex: 40,
              width: mobile ? "min(320px, calc(100vw - 24px))" : 320,
              maxHeight: 360,
              overflow: "auto",
              display: "grid",
              gap: 8,
              padding: 12,
            }}
          >
            {notificationsStatus === "loading" ? (
              <p className="timeline" role="status">Загружаем уведомления…</p>
            ) : notificationsStatus === "error" ? (
              <div>
                <p className="timeline" role="alert">Не удалось загрузить уведомления.</p>
                <button
                  type="button"
                  className="linkish"
                  onClick={() => {
                    anchorRef.current?.querySelector("button")?.focus();
                    setNotificationsRetry((value) => value + 1);
                  }}
                >Попробовать ещё раз</button>
              </div>
            ) : notifications.length === 0 ? (
              <p className="timeline" role="status">Пока пусто</p>
            ) : (
              notifications.map((item) => (
                <div key={item.id}>
                  <strong>{item.subject || "Уведомление"}</strong>
                  {item.body ? <p className="timeline">{item.body}</p> : null}
                </div>
              ))
            )}
          </div>
        ) : null}
      </span>
    );
  }

  if (fullScreenStudio) {
    return (
      <div id="content" key="event-studio-fullscreen" className="studio-fullscreen-root">
        <EditionToggle />{children}
      </div>
    );
  }

  return (
    <>
      <div id="scroll-progress" className="scroll-progress" aria-hidden />
      <a className="skip" href="#content">
        К содержанию
      </a>
      <div className="wrap">
        <header className="top">
          {preserveArtisticBrand ? (
            <Link className="brand" href="/" aria-label="Букер">
              <BrandLockup />
              <span className="brand-tagline">Люди. Места. События.</span>
            </Link>
          ) : <details
            ref={brandMenuRef}
            className={brandStyles.disclosure}
            data-brand-menu
            onToggle={(event) => {
              const open = event.currentTarget.open;
              setBrandMenuOpen(open);
              if (open) setNotificationsOpen(null);
            }}
          >
            <summary
              className={`brand ${brandStyles.trigger}`}
              aria-label="Букер — меню"
              aria-expanded={brandMenuEnhanced ? brandMenuOpen : undefined}
              aria-controls="brand-menu-navigation"
            >
              <span className={brandStyles.mark}>
                <BrandLockup />
                <svg className={brandStyles.chevron} width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                  <path d="m3 4.5 3 3 3-3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              <span className="brand-tagline">Люди. Места. События.</span>
            </summary>
            <nav id="brand-menu-navigation" className={brandStyles.panel} aria-label="Быстрая навигация">
              {brandLinks.map(({ href, label }) => (
                <Link
                  key={href}
                  href={href}
                  aria-current={path === href ? "page" : undefined}
                  onClick={() => closeBrandMenu(true)}
                >
                  {label}<span aria-hidden="true">→</span>
                </Link>
              ))}
            </nav>
          </details>}
          <nav className={`nav-public${!authed ? " nav-reference-public" : ""}`} aria-label="Основное">
            {authed && !isSupply ? (
              <Link href="/search" aria-current={path.startsWith("/search") ? "page" : undefined}>
                Каталог
              </Link>
            ) : null}
            {authed ? (
              <Link
                href={primaryWorkHref}
                aria-current={
                  isSupply
                    ? onCalendar
                      ? "page"
                      : undefined
                    : path.startsWith("/events/new")
                      ? "page"
                      : undefined
                }
              >
                {primaryWorkLabel}
              </Link>
            ) : (
              <>
                <Link href="/search?kind=artist">Найти артиста</Link>
                <Link href="/search?kind=service">Услуги</Link>
                <Link href="/for-artists">Артистам</Link>
                <Link href="/faq">Как это работает</Link>
              </>
            )}
            {authed ? (
              <Link
                href={isSupply ? requestsHref : cabinetHref}
                aria-current={
                  isSupply
                    ? onRequests
                      ? "page"
                      : undefined
                    : path.startsWith("/cabinet") || path.startsWith("/deals")
                      ? "page"
                      : undefined
                }
              >
                {isSupply ? "Заявки" : "Сделки"}
              </Link>
            ) : null}
            {authed ? (
              <Link href="/profile" aria-current={path.startsWith("/profile") ? "page" : undefined}>
                Профиль
              </Link>
            ) : null}
            {admin ? (
              <Link href="/admin" aria-current={path.startsWith("/admin") ? "page" : undefined}>
                Оператор
              </Link>
            ) : null}
            {authed ? renderNotifications("desktop") : null}
            {authed ? <WorkspaceSwitcher /> : null}
            {authed ? (
              <button
                type="button"
                className="linkish"
                onClick={() => {
                  setToken(null);
                  localStorage.removeItem(ADMIN_KEY);
                  window.location.href = "/";
                }}
              >
                Выйти
              </button>
            ) : null}
          </nav>
          <EditionToggle />
          <div className={`nav-mobile-auth${!authed ? " reference-login" : ""}`}>
            {authed ? renderNotifications("mobile") : null}
            {authed ? (
              <button
                type="button"
                className="linkish"
                onClick={() => {
                  setToken(null);
                  localStorage.removeItem(ADMIN_KEY);
                  window.location.href = "/";
                }}
              >
                Выйти
              </button>
            ) : path.startsWith("/login") || path.startsWith("/for-artists") ? null : (
              <Link href={loginHref(path)}>Войти</Link>
            )}
          </div>
        </header>
        <div className={authed && /^\/(cabinet|profile|deals|briefs|compare|s)(\/|$)/.test(path) ? "workspace-layout" : undefined}>
          {authed && /^\/(cabinet|profile|deals|briefs|compare|s)(\/|$)/.test(path) && <WorkspaceNavigation mode={cabinetMode} admin={admin} />}
          <div id="content" className="site-content" data-section={path.split("/")[1] || "home"}>
            <RouteContent>{children}</RouteContent>
          </div>
        </div>
        <footer className="site-footer reference-footer">
          <Link href="/" className="footer-brand" aria-label="Букер. Люди. Места. События."><BrandLockup /><span>Люди. Места. События.</span></Link>
          <nav aria-label="Информация о сервисе"><Link href="/legal/privacy">Конфиденциальность</Link><Link href="/legal">Документы</Link><Link href="/faq">Вопросы и ответы</Link><Link href="/support">Поддержка</Link></nav>
        </footer>
      </div>
      {path !== "/for-artists" && <nav className="bottom-nav" aria-label="Мобильная навигация">
        <Link href="/" aria-label="Главная" className={path === "/" ? "on" : ""}>
          Главная
        </Link>
        <Link
          href={isSupply ? calendarHref : "/search"}
          className={
            isSupply
              ? onCalendar
                ? "on"
                : ""
              : path.startsWith("/search") || path.startsWith("/artists") || path.startsWith("/venues")
                ? "on"
                : ""
          }
        >
          {isSupply ? "Календарь" : "Каталог"}
        </Link>
        <Link
          href={authed ? (isSupply ? requestsHref : cabinetHref) : loginHref("/cabinet")}
          className={
            isSupply
              ? onRequests
                ? "on"
                : ""
              : path.startsWith("/cabinet") || path.startsWith("/deals")
                ? "on"
                : ""
          }
        >
          {isSupply ? "Заявки" : "Сделки"}
        </Link>
        <Link href={authed ? "/profile" : loginHref("/profile")} className={path.startsWith("/profile") ? "on" : ""}>
          Профиль
        </Link>
      </nav>}
    </>
  );
}
