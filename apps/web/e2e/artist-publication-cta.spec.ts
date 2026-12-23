import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { API_BASE, injectSession, register, type AuthSession } from "./helpers";

let owner: AuthSession;
let viewer: AuthSession;
let orgId: string;
let profileUrl: string;

test.beforeAll(async ({ request }) => {
  const suffix = randomUUID();
  owner = await register(request, `cta-owner-${suffix}@booker.test`, "Владелец");
  viewer = await register(request, `cta-viewer-${suffix}@booker.test`, "Наблюдатель");
  const headers = { Authorization: `Bearer ${owner.token}` };
  const org = await request.post(`${API_BASE}/orgs`, {
    headers, data: { name: "Черновик артиста", kind: "artist" },
  });
  await expect(org).toBeOK();
  orgId = (await org.json()).id;
  const member = await request.post(`${API_BASE}/orgs/${orgId}/members`, {
    headers, data: { user_id: viewer.user_id, role: "viewer" },
  });
  await expect(member).toBeOK();
  const artist = await request.post(`${API_BASE}/artists`, {
    headers, data: { organization_id: orgId, name: "Артист CTA", category: "dj" },
  });
  await expect(artist).toBeOK();
  profileUrl = `${API_BASE}/artists/${(await artist.json()).id}`;
});

for (const role of ["owner", "viewer"] as const) {
  test(`К публикации opens the draft controls without writing (${role})`, async ({ page, request }) => {
    const user = role === "owner" ? owner : viewer;
    await injectSession(page, user.token, orgId);
    await page.goto("/cabinet/performer");
    const cta = page.getByRole("link", { name: "К публикации", exact: true });
    const status = page.getByTestId("performer-publication-status");
    await expect(cta).toBeVisible();
    await expect(status).toBeAttached();
    await expect(status).toBeHidden();

    const writes: string[] = [];
    page.on("request", (req) => {
      const path = new URL(req.url()).pathname;
      if (/\/publication(?:-evidence)?\/?$/.test(path) && !["GET", "HEAD", "OPTIONS"].includes(req.method())) {
        writes.push(`${req.method()} ${path}`);
      }
    });
    await cta.click();
    await expect(status).toBeVisible();
    await expect(status).toContainText("Публичная карточка выключена");
    await expect(page.getByRole("heading", { name: "Публикация в каталоге" })).toBeInViewport();
    const form = page.getByTestId("performer-publication-evidence-form");
    const publish = page.getByRole("button", { name: "Опубликовать в каталоге" });
    if (role === "owner") {
      await expect(form).toBeVisible();
      await expect(publish).toBeVisible();
      await expect(publish).toBeDisabled();
    } else {
      await expect(form).toHaveCount(0);
      await expect(page.getByTestId("performer-publication-toggle")).toHaveCount(0);
    }

    const profile = await request.get(profileUrl, { headers: { Authorization: `Bearer ${owner.token}` } });
    await expect(profile).toBeOK();
    expect(await profile.json()).toMatchObject({
      publication_enabled: false, publication_eligible: false, publication_state_version: 0,
    });
    expect((await request.get(profileUrl)).status()).toBe(404);
    expect(writes).toEqual([]);
  });
}
