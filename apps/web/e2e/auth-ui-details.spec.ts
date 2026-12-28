import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

// All auth mutations are intercepted. The test only reads the isolated legal pack.
for (const width of [320, 390, 1440]) {
  test(`auth form details stay accessible at ${width}px`, async ({ browser, baseURL }, info) => {
    test.setTimeout(75_000);
    const web = new URL(baseURL!);
    const api = new URL(API_BASE);
    expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
    expect(process.env.BOOKER_EMAIL_PROVIDER).toBe("disabled");
    expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
    expect(web.hostname).toBe("127.0.0.1");
    expect(api.hostname).toBe("127.0.0.1");
    const context = await browser.newContext({
      baseURL, viewport: { width, height: width === 1440 ? 900 : 844 },
      reducedMotion: "reduce", serviceWorkers: "block",
      proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" },
    });
    try {
      const cors = {
        "access-control-allow-origin": web.origin,
        "access-control-allow-headers": "content-type,authorization,x-booker-org",
        "access-control-allow-methods": "GET,OPTIONS,POST",
      };
      const login: Record<string, unknown>[] = [];
      let recovery = 0, reset = 0;
      const unexpectedWrites: string[] = [];
      await context.route(/^https?:\/\//, async (route) => {
        const req = route.request(), url = new URL(req.url()), method = req.method();
        if (url.origin !== web.origin && url.origin !== api.origin) {
          if (method === "GET" && req.resourceType() === "image") {
            return route.fulfill({ status: 200, contentType: "image/svg+xml",
              body: '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="360"><rect width="360" height="360" fill="#e7dece"/><text x="180" y="185" text-anchor="middle" fill="#61471b" font-size="24">Демо-фото</text></svg>' });
          }
          return route.abort();
        }
        if (method === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
        if (method === "GET") return route.continue();
        const path = url.pathname.replace(/^\/api\//, "/");
        if (method === "POST" && path === "/auth/login") {
          login.push(req.postDataJSON());
          return route.fulfill({
            status: login.length === 1 ? 403 : 401, headers: cors,
            json: { detail: login.length === 2 ? "Неверный логин или пароль" : "Нужен код второго фактора" },
          });
        }
        if (method === "POST" && path === "/auth/recover") {
          recovery++;
          return route.fulfill({ status: 200, headers: cors, json: { ok: true } });
        }
        if (method === "POST" && path === "/auth/recover/confirm") {
          reset++;
          return route.fulfill({
            status: reset === 1 ? 400 : 200, headers: cors,
            json: reset === 1 ? { detail: "Ссылка истекла" } : { ok: true },
          });
        }
        unexpectedWrites.push(`${url.origin === web.origin ? "web" : "api"} ${method} ${path}`);
        return route.abort();
      });
      const page = await context.newPage();
      const fields = page.locator(".login-fields");
      const form = fields.locator("form");
      const email = form.locator('input[name="email"]');
      const password = form.locator('input[name="password"]');
      const submit = form.locator('button[type="submit"]');
      const disclosure = form.getByRole("button", { name: /код Authenticator/ });
      const totp = form.locator('input[name="totp"]');
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (message) => {
        if (message.type() === "error" && !message.text().startsWith("Failed to load resource:")) {
          errors.push(message.text());
        }
      });
      const shot = async (label: string, fullPage = false) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        // Do not inject a caret style into server HTML while hydration may still be starting.
        await page.screenshot({ path: info.outputPath(`${width}-${label}.png`), fullPage, animations: "disabled", caret: "initial" });
      };

      await page.goto("/login");
      await expect(disclosure).toHaveAttribute("aria-expanded", "false");
      await expect(totp).toHaveCount(0);
      await shot("login");
      await email.fill("not-an-email");
      await password.fill("test-only-password");
      await submit.click();
      await expect(email).toBeFocused();
      await expect(email).toHaveAttribute("aria-invalid", "true");
      await expect(form.locator("#auth-email-error")).toHaveText("Введите email в правильном формате.");
      expect(login).toHaveLength(0);
      await email.fill("synthetic@example.invalid");

      const show = form.getByRole("button", { name: "Показать пароль" });
      await show.focus();
      await page.keyboard.press("Enter");
      await expect(password).toHaveAttribute("type", "text");
      await form.getByRole("button", { name: "Скрыть пароль" }).click();
      await expect(password).toHaveAttribute("type", "password");
      await disclosure.focus();
      await page.keyboard.press("Space");
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
      await expect(totp).toBeVisible();
      await totp.fill("654321");
      await disclosure.click();
      await expect(totp).toHaveCount(0);
      await submit.click(); // Exact text, wrong status: no auto disclosure.
      await expect(form.getByRole("alert")).toBeVisible();
      await expect(totp).toHaveCount(0);
      expect(login[0]).not.toHaveProperty("totp");
      await submit.click();
      await expect(form.locator("#auth-password-error")).toHaveText("Неверный логин или пароль");
      await expect(totp).toHaveCount(0);
      await submit.click(); // Existing backend contract: exact detail and 401.
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
      await expect(totp).toBeFocused();
      await expect(totp).toHaveValue("");
      await expect(totp).toHaveAttribute("aria-invalid", "true");
      await shot("mock-401-authenticator");
      await totp.fill("123456");
      await submit.click();
      await expect.poll(() => login.length).toBe(4);
      expect(login[3].totp).toBe("123456");
      await expect(totp).toBeFocused();
      await expect(totp).toHaveValue("");

      await fields.getByRole("button", { name: "Забыли пароль?" }).click();
      await expect(email).toHaveValue("");
      await expect(totp).toHaveCount(0);
      await expect(password).toHaveCount(0);
      await shot("recover");
      await email.fill("synthetic@example.invalid");
      await submit.click();
      await expect(form.getByRole("status")).toHaveText(/Если аккаунт существует/);
      expect(recovery).toBe(1);

      await page.goto("/login?reset=test-only-reset&next=%2Fcabinet");
      await expect(password).toHaveAttribute("autocomplete", "new-password");
      await expect(form.locator("#auth-password-help")).toHaveText("Не меньше 8 символов.");
      await password.fill("short");
      await submit.click();
      await expect(password).toBeFocused();
      await expect(form.locator("#auth-password-error")).toHaveText("Не меньше 8 символов.");
      expect(reset).toBe(0);
      await password.fill("test-only-new-password");
      await submit.click();
      await expect(form.getByRole("alert")).toHaveText("Ссылка истекла");
      await submit.click();
      await expect(fields.getByRole("heading", { name: "Войти в Букер" })).toBeVisible();
      await expect(form.getByRole("status")).toHaveText("Пароль обновлён. Войдите с новым паролем.");
      await expect(password).toHaveValue("");
      await expect(password).toHaveAttribute("type", "password");
      await expect(totp).toHaveCount(0);
      expect(new URL(page.url()).searchParams.has("reset")).toBe(false);
      expect(new URL(page.url()).searchParams.get("next")).toBe("/cabinet");
      expect(reset).toBe(2);
      await shot("mock-reset-returns-to-empty-login");

      if (width !== 320) {
        await page.goto("/login?mode=register");
        await expect(submit).toBeEnabled();
        await expect(form.getByTestId("role-picker").getByRole("button")).toHaveCount(3);
        await form.getByTestId("role-option-venue").click();
        await expect(form.locator('input[name="kind"]')).toHaveValue("venue");
        await expect(form.getByTestId("role-option-venue")).toHaveAttribute("aria-pressed", "true");
        await shot("register-roles", true);
        await form.locator('input[name="full_name"]').fill("Тестовый пользователь");
        await email.fill("synthetic@example.invalid");
        await password.fill("test-only-password");
        await submit.click();
        await expect(form.locator("#accept_offer")).toBeFocused();
        await expect(form.locator("#accept_offer")).not.toBeChecked();
        for (const role of ["customer", "artist", "venue"]) {
          await page.goto(`/login?mode=register&role=${role}`);
          await expect(form.locator('input[name="kind"]')).toHaveValue(role);
          await expect(page.getByRole("complementary", { name: "Выбранная роль" })).toBeVisible();
          await expect(form.getByTestId("registration-role-summary")).toBeVisible();
        }
      }
      if (width === 390) {
        await page.goto("/for-artists");
        await expect(form.locator('input[name="kind"]')).toHaveValue("artist");
        await expect(form.getByTestId("registration-role-summary")).toContainText("Артист / менеджер");
        await expect(form.getByRole("button", { name: "Создать кабинет артиста →", exact: true })).toBeVisible();
      }
      expect(unexpectedWrites).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
