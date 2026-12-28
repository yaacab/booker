"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BrandLockup } from "@/components/BrandLockup";
import { ApiError, api, createOrgWithConfirm, setActiveOrg, setToken } from "@/lib/api";
import { cabinetPathForKind } from "@/lib/cabinetRoutes";
import { safeNext } from "@/lib/next";
import { RoleHandoffCard } from "@/components/scene/RoleHandoffCard";
import { isSceneRole } from "@/lib/sceneRoles";

type AuthMode = "login" | "register" | "recover" | "reset" | "staff-recover" | "staff-recovery-codes";
type AuthField = "email" | "password" | "totp";
const REGISTRATION_ROLES = {
  customer: { title: "Заказчик", description: "Подбираю артистов и площадки, собираю событие." },
  artist: { title: "Артист / менеджер", description: "Получаю заявки и управляю датами выступлений." },
  venue: { title: "Площадка", description: "Показываю залы и управляю календарём площадки." },
} as const;
type RegistrationRole = keyof typeof REGISTRATION_ROLES;

const TOTP_REQUIRED = "Нужен код второго фактора";
const INVALID_LOGIN = "Неверный логин или пароль";

type LegalPackDocument = {
  key: string;
  version: string;
  content_hash: string;
  required: boolean;
  href?: string;
};

type LegalPack = {
  registration_available: boolean;
  acceptance_effect: string;
  documents: LegalPackDocument[];
};

function generateTotpSecret(): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes = new Uint8Array(20);
  window.crypto.getRandomValues(bytes);
  let value = 0;
  let bits = 0;
  let secret = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      secret += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return secret;
}

export default function AuthPage({ artistWelcome = false }: { artistWelcome?: boolean }) {
  const router = useRouter();
  const [mode, setMode] = useState<AuthMode>(artistWelcome ? "register" : "login");
  const [resetToken, setResetToken] = useState("");
  const [enrollSecret, setEnrollSecret] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [recoverySaved, setRecoverySaved] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [selectedRole, setSelectedRole] = useState<RegistrationRole>(artistWelcome ? "artist" : "customer");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<AuthField, string>>>({});
  const [showPassword, setShowPassword] = useState(false);
  const [showTotp, setShowTotp] = useState(false);
  const [totpFocusRequest, setTotpFocusRequest] = useState(0);
  const totpRef = useRef<HTMLInputElement>(null);
  const [queryRead, setQueryRead] = useState(false);
  const [roleFromQuery, setRoleFromQuery] = useState(false);
  const [arrival, setArrival] = useState<"none" | "handoff" | "plain">("none");
  const [legalPack, setLegalPack] = useState<LegalPack | null>(null);
  const [legalPackError, setLegalPackError] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const onRoleArrive = useCallback((hadHandoff: boolean) => {
    setArrival((cur) => {
      if (cur !== "none") return cur;
      if (hadHandoff) requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
      return hadHandoff ? "handoff" : "plain";
    });
  }, []);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const modeParam = query.get("mode");
    if (modeParam === "register") setMode("register");
    if (modeParam === "staff-recover") {
      setEnrollSecret(generateTotpSecret());
      setMode("staff-recover");
    }
    const requestedRole = query.get("role");
    if (requestedRole === "customer" || requestedRole === "artist" || requestedRole === "venue") {
      setSelectedRole(requestedRole);
      setRoleFromQuery(true);
    }
    const token = query.get("reset");
    if (token) {
      setResetToken(token);
      setMode("reset");
    }
    setQueryRead(true);
  }, []);

  useEffect(() => {
    if (showTotp && totpFocusRequest > 0) totpRef.current?.focus();
  }, [showTotp, totpFocusRequest]);

  function clearFieldError(field: AuthField) {
    setFieldErrors((current) => current[field] ? { ...current, [field]: undefined } : current);
  }

  function invalidField(field: AuthField, input: HTMLInputElement) {
    const { validity } = input;
    const message = field === "email"
      ? validity.valueMissing ? "Укажите email." : "Введите email в правильном формате."
      : field === "password"
        ? validity.valueMissing ? "Введите пароль." : "Не меньше 8 символов."
        : "Введите шесть цифр.";
    setFieldErrors((current) => ({ ...current, [field]: message }));
  }

  function changePublicMode(next: "login" | "register" | "recover", nextNotice = "") {
    if (mode === "reset") {
      setResetToken("");
      const url = new URL(window.location.href);
      url.searchParams.delete("reset");
      url.searchParams.delete("mode");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    }
    setShowPassword(false);
    setShowTotp(false);
    setTotpFocusRequest(0);
    setFieldErrors({});
    setError("");
    setNotice(nextNotice);
    setMode(next);
  }

  useEffect(() => {
    const titles = {
      login: "Вход",
      register: "Регистрация",
      recover: "Восстановление доступа",
      reset: "Новый пароль",
      "staff-recover": "Восстановить второй фактор",
      "staff-recovery-codes": "Новые резервные коды",
    } as const;
    document.title = `${titles[mode]} · Букер`;
  }, [mode]);

  useEffect(() => {
    if (mode !== "register") return;
    let cancelled = false;
    setLegalPackError("");
    api<LegalPack>("/legal/pack")
      .then((pack) => {
        if (cancelled) return;
        setLegalPack(pack);
        if (!pack.registration_available) {
          setLegalPackError("Регистрация временно недоступна: документы ещё не утверждены.");
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setLegalPack(null);
        setLegalPackError(err instanceof Error ? err.message : "Не удалось загрузить юридический пакет");
      });
    return () => {
      cancelled = true;
    };
  }, [mode]);

  async function recoverStaffTotp(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setPending(true);
    const form = new FormData(e.currentTarget);
    try {
      const result = await api<{ recovery_codes: string[] }>("/auth/admin-totp/recover", {
        method: "POST",
        body: JSON.stringify({
          email: String(form.get("email") || "").trim(),
          password: String(form.get("password") || ""),
          recovery_code: String(form.get("recovery_code") || "").trim(),
          secret: enrollSecret,
          code: String(form.get("code") || "").trim(),
        }),
      });
      setToken(null);
      localStorage.removeItem("booker.admin");
      setEnrollSecret("");
      setRecoveryCodes(result.recovery_codes);
      setRecoverySaved(false);
      setMode("staff-recovery-codes");
      setNotice("Доступ восстановлен. Сохраните новые резервные коды и войдите с новым Authenticator.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось восстановить доступ");
    } finally {
      setPending(false);
    }
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setNotice("");
    setFieldErrors({});
    setPending(true);
    const form = new FormData(e.currentTarget);
    let submittingLogin = false;
    try {
      if (mode === "reset") {
        await api("/auth/recover/confirm", {
          method: "POST",
          body: JSON.stringify({
            token: resetToken,
            password: String(form.get("password") || ""),
          }),
        });
        changePublicMode("login", "Пароль обновлён. Войдите с новым паролем.");
        return;
      }
      if (mode === "recover") {
        await api("/auth/recover", {
          method: "POST",
          body: JSON.stringify({ email: String(form.get("email") || "") }),
        });
        setNotice("Если аккаунт существует, инструкция для восстановления будет отправлена на указанную почту.");
        return;
      }
      const path = mode === "login" ? "/auth/login" : "/auth/register";
      const payload: Record<string, unknown> = {
        email: String(form.get("email") || ""),
        password: String(form.get("password") || ""),
      };
      if (mode === "login") {
        const totp = String(form.get("totp") || "").trim();
        if (totp) payload.totp = totp;
        setToken(null);
        localStorage.removeItem("booker.admin");
      }
      if (mode === "register") {
        if (!legalPack?.registration_available) {
          throw new Error(legalPackError || "Регистрация временно недоступна");
        }
        const requiredDocs = legalPack.documents.filter((doc) => doc.required);
        payload.full_name = String(form.get("full_name") || "Пользователь");
        payload.accept_offer = form.get("accept_offer") === "on";
        payload.accept_privacy = form.get("accept_privacy") === "on";
        payload.accept_processing = form.get("accept_processing") === "on";
        payload.marketing_opt_in = form.get("marketing_opt_in") === "on";
        payload.accepted_documents = requiredDocs.map(({ key, version, content_hash }) => ({
          key,
          version,
          content_hash,
        }));
        payload.draft_test_acknowledgement =
          legalPack.acceptance_effect === "test_acknowledgement" &&
          form.get("draft_test_acknowledgement") === "on";
      }
      submittingLogin = mode === "login";
      const res = await api<{
        token: string;
        is_platform_admin?: boolean;
        is_support_operator?: boolean;
      }>(path, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      submittingLogin = false;
      setToken(res.token);
      if (res.is_platform_admin) localStorage.setItem("booker.admin", "1");
      else localStorage.removeItem("booker.admin");
      if (mode === "register") {
        const kind = String(form.get("kind") || "customer");
        const org = await createOrgWithConfirm({
          name: String(payload.full_name || "Пользователь"),
          kind,
          city: "Москва",
        });
        setActiveOrg(org.id);
        const rawNext = new URLSearchParams(window.location.search).get("next");
        const roleCabinet = cabinetPathForKind(kind);
        const next = safeNext(rawNext, roleCabinet);
        router.push(!rawNext || next === "/cabinet" ? roleCabinet : next);
        return;
      }
      const me = await api<{
        organizations?: { id: string; kind: string }[];
        active_organization_id?: string;
        is_support_operator?: boolean;
      }>("/me");
      if (me.is_support_operator || res.is_support_operator) {
        router.push("/operator");
        return;
      }
      if (res.is_platform_admin) {
        const rawNext = new URLSearchParams(window.location.search).get("next");
        router.push(safeNext(rawNext, "/admin"));
        return;
      }
      const activeOrgId = me.active_organization_id || me.organizations?.[0]?.id;
      if (activeOrgId) setActiveOrg(activeOrgId);
      const org = me.organizations?.find((o) => o.id === activeOrgId) || me.organizations?.[0];
      const rawNext = new URLSearchParams(window.location.search).get("next");
      const next = safeNext(rawNext);
      if (!rawNext || next === "/cabinet") {
        router.push(cabinetPathForKind(org?.kind || "customer"));
      } else {
        router.push(next);
      }
    } catch (err) {
      if (mode === "login") {
        setToken(null);
        localStorage.removeItem("booker.admin");
      }
      const message = err instanceof Error ? err.message : "Не удалось выполнить запрос.";
      if (submittingLogin && err instanceof ApiError && err.status === 401 && message === TOTP_REQUIRED) {
        if (totpRef.current) totpRef.current.value = "";
        setShowTotp(true);
        setTotpFocusRequest((request) => request + 1);
        setFieldErrors({ totp: "Введите шестизначный код из приложения и повторите вход." });
      } else if (submittingLogin && err instanceof ApiError && err.status === 401 && message === INVALID_LOGIN) {
        setFieldErrors({ password: INVALID_LOGIN });
      } else {
        setError(message);
      }
    } finally {
      setPending(false);
    }
  }

  const heading =
    mode === "staff-recover" || mode === "staff-recovery-codes"
      ? "Восстановить второй фактор"
      : mode === "reset"
        ? "Задайте новый пароль"
        : mode === "recover"
          ? "Вернём доступ к кабинету"
          : mode === "login"
            ? "Войти в Букер"
            : "Создать кабинет";

  const kicker =
    mode === "staff-recover" || mode === "staff-recovery-codes"
      ? "Служебный доступ"
      : mode === "reset"
        ? "Подтверждение восстановления"
        : mode === "recover"
          ? "Восстановление доступа"
          : mode === "login"
            ? "Ваше пространство событий"
            : "Новый аккаунт";

  return (
    <main className={`login-layout bk-scene-auth ${artistWelcome ? "artist-welcome" : ""}${arrival === "handoff" ? " is-arriving" : ""}`}>
      {artistWelcome ? <aside className="artist-benefits" aria-label="Букер для артистов">
        <p className="kicker">Твоя следующая сцена</p>
        <h1>Ты создаёшь атмосферу.<br /><em>Мы помогаем встретиться.</em></h1>
        <p className="artist-benefits-lead">С заказчиками, которым нужен именно твой талант. Создай кабинет и собери всё для будущих выступлений в одном месте.</p>
        <ol>
          <li><span>01</span><div><h2>Покажи, что умеешь</h2><p>Профиль с видео, программой и условиями поможет заказчику познакомиться с тобой.</p></div></li>
          <li><span>02</span><div><h2>Выбирай свои выступления</h2><p>Смотри открытые заказы, откликайся на подходящие события и получай личные заявки.</p></div></li>
          <li><span>03</span><div><h2>Договорись без путаницы</h2><p>Даты, предложения и переписка с заказчиком — в общем пространстве сделки.</p></div></li>
        </ol>
        <p className="artist-benefits-foot">Сначала кабинет. Фото, программу и свободные даты добавишь следующим шагом.</p>
      </aside> : mode === "register" && queryRead && isSceneRole(selectedRole) ? <RoleHandoffCard role={selectedRole} onArrive={onRoleArrive} /> : <aside className="login-story" aria-label="О Букере"><p className="kicker">Артисты. События. Букер.</p><h2>Хорошие события<br /> начинаются с людей.</h2><img src="/design/puzzle-dj.png" alt="Декоративный пазл — музыка для события" width="1280" height="1280" /><p>Находите артистов и заказы, обсуждайте детали и сохраняйте договорённости в одном месте.</p></aside>}
      <section className="login-fields">
      {!artistWelcome && <p className="brand-lockup-wrap">
        <BrandLockup />
      </p>}
      <p className="kicker">{kicker}</p>
      {artistWelcome ? <h2>{mode === "register" ? "Начни с простого" : heading}</h2> : <h1 ref={headingRef} tabIndex={-1}>{heading}</h1>}
      {mode === "staff-recover" ? (
        <p className="timeline">Используйте заранее сохранённый одноразовый код, пароль и новый код из приложения-аутентификатора.</p>
      ) : mode === "register" ? (
        <p className="timeline">{artistWelcome ? "Три поля — и у тебя будет кабинет артиста." : "Выберите роль — мы настроим кабинет и первый сценарий под ваши задачи."}</p>
      ) : mode === "reset" ? (
        <p className="timeline">Введите новый пароль для аккаунта.</p>
      ) : mode === "recover" ? (
        <p className="timeline">Укажите email аккаунта. Если он существует, отправим ссылку для сброса пароля.</p>
      ) : null}
      {mode === "staff-recover" ? (
        <form className="card surface-glass" style={{ display: "grid", gap: 16 }} onSubmit={recoverStaffTotp}>
          <label>Email<input name="email" type="email" autoComplete="username" required /></label>
          <label>Пароль<input name="password" type="password" autoComplete="current-password" required /></label>
          <label>Сохранённый резервный код<input name="recovery_code" autoComplete="off" minLength={24} maxLength={40} required /></label>
          <p className="timeline">Добавьте новый аккаунт Букера в приложение-аутентификатор с этим секретом. После подтверждения старый Authenticator и старые коды перестанут работать.</p>
          <label htmlFor="staff-new-totp-secret">Новый секрет TOTP</label>
          <input id="staff-new-totp-secret" value={enrollSecret} readOnly autoComplete="off" spellCheck={false} />
          <label>Текущий код нового приложения<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} required /></label>
          {error ? <p className="bk-form-error" role="alert" style={{ color: "var(--danger)" }}>{error}</p> : null}
          <button type="submit" disabled={pending} aria-busy={pending}>{pending ? "Проверяем…" : "Восстановить доступ"}</button>
        </form>
      ) : mode === "staff-recovery-codes" ? (
        <section className="card surface-glass" style={{ display: "grid", gap: 16 }} aria-label="Новые резервные коды">
          <p role="status" className="timeline">{notice} Каждый код работает один раз и больше не появится на этой странице.</p>
          <label htmlFor="new-staff-recovery-codes">Новые резервные коды</label>
          <textarea id="new-staff-recovery-codes" readOnly rows={10} value={recoveryCodes.join("\n")} autoComplete="off" spellCheck={false} />
          <label><input type="checkbox" checked={recoverySaved} onChange={(event) => setRecoverySaved(event.target.checked)} /> Я сохранил новые коды вне Букера</label>
          <button type="button" disabled={!recoverySaved} onClick={() => { setRecoveryCodes([]); setRecoverySaved(false); setMode("login"); setNotice(""); }}>Перейти ко входу</button>
        </section>
      ) : (
      <form key={mode} className={`card surface-glass auth-public-form auth-form-${mode}`} onSubmit={onSubmit}>
        {mode === "register" ? (
          <>
            <label>
              Имя
              <input name="full_name" autoComplete="name" placeholder={artistWelcome ? "Как тебя зовут?" : undefined} required />
            </label>
            {artistWelcome || roleFromQuery ? (
              <div className="auth-role-summary" data-testid="registration-role-summary">
                <input type="hidden" name="kind" value={artistWelcome ? "artist" : selectedRole} />
                <strong>{REGISTRATION_ROLES[artistWelcome ? "artist" : selectedRole].title}</strong>
                <small>{REGISTRATION_ROLES[artistWelcome ? "artist" : selectedRole].description}</small>
              </div>
            ) : <fieldset className="role-picker auth-role-picker" data-testid="role-picker">
              <legend>Как вы будете пользоваться Букером?</legend>
              <input type="hidden" name="kind" value={selectedRole} />
              {(Object.keys(REGISTRATION_ROLES) as RegistrationRole[]).map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`role-option ${selectedRole === value ? "on" : ""}`}
                  aria-pressed={selectedRole === value}
                  data-testid={`role-option-${value}`}
                  onClick={() => setSelectedRole(value)}
                >
                  <span><strong>{REGISTRATION_ROLES[value].title}</strong><small>{REGISTRATION_ROLES[value].description}</small></span>
                  <span aria-hidden>{selectedRole === value ? "✓" : ""}</span>
                </button>
              ))}
            </fieldset>}
          </>
        ) : null}
        {mode !== "reset" ? (
          <div className="auth-field">
            <label htmlFor="auth-email">Email</label>
            <input id="auth-email" name="email" type="email" autoComplete="username" required
              aria-invalid={fieldErrors.email ? true : undefined}
              aria-describedby={fieldErrors.email ? "auth-email-error" : undefined}
              onInvalid={(event) => invalidField("email", event.currentTarget)}
              onChange={() => clearFieldError("email")}
            />
            {fieldErrors.email ? <p id="auth-email-error" className="bk-form-error auth-field-error" role="alert">{fieldErrors.email}</p> : null}
          </div>
        ) : null}
        {mode !== "recover" ? (
          <div className="auth-field">
            <label htmlFor="auth-password">{mode === "reset" ? "Новый пароль" : "Пароль"}</label>
            <div className="auth-password-control">
              <input id="auth-password" name="password" type={showPassword ? "text" : "password"}
                autoComplete={mode === "register" || mode === "reset" ? "new-password" : "current-password"}
                required minLength={8}
                aria-invalid={fieldErrors.password ? true : undefined}
                aria-describedby={[mode !== "login" && "auth-password-help", fieldErrors.password && "auth-password-error"].filter(Boolean).join(" ") || undefined}
                onInvalid={(event) => invalidField("password", event.currentTarget)}
                onChange={() => clearFieldError("password")}
              />
              <button type="button" className="secondary auth-password-toggle"
                aria-label={showPassword ? "Скрыть пароль" : "Показать пароль"}
                aria-controls="auth-password" onClick={() => setShowPassword((visible) => !visible)}
              >{showPassword ? "Скрыть" : "Показать"}</button>
            </div>
            {mode !== "login" ? <small id="auth-password-help">Не меньше 8 символов.</small> : null}
            {fieldErrors.password ? <p id="auth-password-error" className="bk-form-error auth-field-error" role="alert">{fieldErrors.password}</p> : null}
          </div>
        ) : null}
        {mode === "login" ? (
          <div className="auth-2fa">
            <button type="button" className="secondary text-button auth-factor-toggle" aria-expanded={showTotp}
              aria-controls="auth-factor-fields" disabled={pending} onClick={() => {
                if (showTotp) {
                  setFieldErrors((errors) => ({ ...errors, totp: undefined }));
                  setTotpFocusRequest(0);
                }
                setShowTotp((visible) => !visible);
              }}
            >{showTotp ? "Скрыть код Authenticator" : "Ввести код Authenticator"}</button>
            <div id="auth-factor-fields" hidden={!showTotp}>
              {showTotp ? (
                <div className="auth-field">
                  <label htmlFor="login-totp">Код из приложения-аутентификатора</label>
                  <input ref={totpRef} id="login-totp" name="totp" type="text"
                    inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6}
                    aria-invalid={fieldErrors.totp ? true : undefined}
                    aria-describedby={fieldErrors.totp ? "login-totp-help auth-totp-error" : "login-totp-help"}
                    onInvalid={(event) => invalidField("totp", event.currentTarget)}
                    onChange={() => clearFieldError("totp")}
                  />
                  <small id="login-totp-help">Шесть цифр. Заполните, если у вас включён второй фактор.</small>
                  {fieldErrors.totp ? <p id="auth-totp-error" className="bk-form-error auth-field-error" role="alert">{fieldErrors.totp}</p> : null}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
        {mode === "register" ? (
          <>
            {legalPackError ? (
              <p className="bk-form-error" role="alert" style={{ color: "var(--danger)" }}>
                {legalPackError}
              </p>
            ) : null}
            <div className="unknown">
              <input id="accept_offer" name="accept_offer" type="checkbox" required />
              <span>
                <label htmlFor="accept_offer" className="inline-label">
                  Принимаю
                </label>{" "}
                <a href="/legal/offer">оферту</a> и правила использования сервиса.
              </span>
            </div>
            <div className="unknown">
              <input id="accept_privacy" name="accept_privacy" type="checkbox" required />
              <span>
                <label htmlFor="accept_privacy" className="inline-label">
                  Согласен
                </label>{" "}
                с <a href="/legal/privacy">политикой обработки персональных данных</a>.
              </span>
            </div>
            <div className="unknown">
              <input id="accept_processing" name="accept_processing" type="checkbox" required />
              <span>
                <label htmlFor="accept_processing" className="inline-label">
                  Даю отдельное согласие
                </label>{" "}
                на обработку персональных данных по{" "}
                <a href="/legal/consent-texts">текстам согласий</a>.
              </span>
            </div>
            {legalPack?.acceptance_effect === "test_acknowledgement" ? (
              <div className="unknown">
                <input
                  id="draft_test_acknowledgement"
                  name="draft_test_acknowledgement"
                  type="checkbox"
                  required
                />
                <span>
                  <label htmlFor="draft_test_acknowledgement" className="inline-label">
                    Понимаю
                  </label>
                  , что юридические тексты сейчас черновые и регистрация нужна только для теста.
                </span>
              </div>
            ) : null}
            {!artistWelcome && (
              <label className="unknown">
                <input name="marketing_opt_in" type="checkbox" />
                Получать новости продукта и специальные предложения. Необязательно.
              </label>
            )}
          </>
        ) : null}
        {error ? <p className="bk-form-error" role="alert" style={{ color: "var(--danger)" }}>{error}</p> : null}
        {notice ? <p className="timeline" role="status">{notice}</p> : null}
        <button
          type="submit"
          disabled={
            pending ||
            (mode === "register" && (!legalPack?.registration_available || Boolean(legalPackError)))
          }
          aria-busy={pending}
        >
          {pending
            ? "Обрабатываем…"
            : mode === "reset"
              ? "Сохранить пароль"
              : mode === "recover"
                ? "Отправить инструкцию"
                : mode === "login"
                  ? "Войти"
                  : artistWelcome ? "Создать кабинет артиста →" : "Создать аккаунт"}
        </button>
      </form>
      )}
      <p className="login-secondary-actions">
        {mode === "staff-recovery-codes" ? null : mode === "staff-recover" ? (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setEnrollSecret("");
              setMode("login");
              setError("");
              const url = new URL(window.location.href);
              url.searchParams.delete("mode");
              window.history.replaceState(null, "", url.pathname + url.search);
            }}
          >
            Вернуться ко входу
          </button>
        ) : mode === "reset" ? (
          <button type="button" className="secondary" disabled={pending} onClick={() => changePublicMode("login")}>
            Вернуться ко входу
          </button>
        ) : (
          <>
            <button type="button" className="secondary" disabled={pending} onClick={() => changePublicMode(mode === "login" ? "register" : "login")}>
              {mode === "login" ? "Создать аккаунт" : "Вернуться ко входу"}
            </button>
            {mode === "login" ? (
              <>
                <button type="button" className="secondary" disabled={pending} onClick={() => changePublicMode("recover")}>
                  Забыли пароль?
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={!queryRead || pending}
                  onClick={() => {
                    changePublicMode("login");
                    setEnrollSecret(generateTotpSecret());
                    setError("");
                    setNotice("");
                    setMode("staff-recover");
                    const url = new URL(window.location.href);
                    url.searchParams.set("mode", "staff-recover");
                    window.history.replaceState(null, "", url.pathname + url.search);
                  }}
                >
                  Потеряли Authenticator?
                </button>
              </>
            ) : null}
          </>
        )}
      </p>
      {!artistWelcome && process.env.NEXT_PUBLIC_DEMO_CABINETS === "1" && <p className="login-demo-note"><a href="/dev/cabinets">Тестовые кабинеты и данные для проверки ↗</a></p>}
      </section>
    </main>
  );
}
