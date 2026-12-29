import { expect, test, type Page, type APIRequestContext } from "@playwright/test";
import { API_BASE, getJson, injectSession, postJson, register } from "./helpers";

const DRAFT_KEY = "booker.eventStudioMapDraft";
const SUBMIT_KEY = "booker.eventStudioSubmitKey";
type Requirement = { id: string; category_code: string; qty: number };
type Requested = { id: string; resource_type: string; resource_id: string; requirement_id: string; status: string };

async function checkNormalCreation({ page, request }: { page: Page; request: APIRequestContext }, retiredMarker = false) {
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  const health = await request.get(`${API_BASE}/health`);
  expect(health.ok()).toBeTruthy();
  expect(await health.json()).toMatchObject({ event_create_idempotency_v1: true });

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const customer = await register(request, `studio-create-success-${suffix}@booker.test`, "Studio success test");
  const org = await postJson<{ id: string }>(request, "/orgs", customer.token, {
    name: `Studio success ${suffix}`, kind: "customer",
  });
  const catalog = await getJson<{
    items: { id: string; name: string; category: string }[];
    venues: { id: string; name: string }[];
  }>(request, "/catalog/search?city=Москва", customer.token, org.id);
  const artist = catalog.items.find(item => item.name === "DJ Nova");
  expect(artist).toBeDefined();
  // Prefer the existing publicly eligible demo venue. Never enable a closed catalog for the test.
  const venue = catalog.venues.find(item => item.name === "Клуб Сигнал");
  const secondArtist = venue ? undefined : catalog.items.find(item => item.category !== artist!.category);
  expect(venue || secondArtist, "Two distinct eligible catalog resources are needed").toBeDefined();
  const expected = [
    { resource_type: "artist", resource_id: artist!.id, category_code: artist!.category },
    venue
      ? { resource_type: "venue", resource_id: venue.id, category_code: "venue" }
      : { resource_type: "artist", resource_id: secondArtist!.id, category_code: secondArtist!.category },
  ];
  const draft = {
    title: `E2E Studio first success ${suffix}`, kind: "Свадьба", city: "Москва",
    date: "", startsAt: "17:00", endsAt: "23:00", guests: 80,
    talentIds: [artist!.id, ...(secondArtist ? [secondArtist.id] : [])],
    ...(venue ? { venueId: venue.id } : {}),
    requirements: ["Звук и свет"], version: 9,
  };
  const readEvents = () => getJson<{ items: { id: string; title: string; status: string }[] }>(
    request, `/events?organization_id=${org.id}`, customer.token, org.id,
  );
  expect((await readEvents()).items).toEqual([]);

  await page.route("https://**", route => route.abort());
  await injectSession(page, customer.token, org.id);
  await page.evaluate(({ key, draft }) => localStorage.setItem(
    key, JSON.stringify({ draft, savedAt: new Date().toISOString() }),
  ), { key: DRAFT_KEY, draft });

  const oldMap = "old-map-draft-bytes";
  const oldClassic = "old-classic-draft-bytes";
  if (retiredMarker) await page.evaluate(({key, oldMap, oldClassic}) => {
    sessionStorage.setItem("booker.demo.token", "retired-marker");
    sessionStorage.setItem("booker.demo.org", "retired-org");
    sessionStorage.setItem("booker.demo.admin", "1");
    sessionStorage.setItem(key, oldMap);
    sessionStorage.setItem("booker.eventDraft", oldClassic);
  }, {key:DRAFT_KEY,oldMap,oldClassic});
  async function checkOldAliasesRetired() {
    const result = await page.evaluate(key=>({map:sessionStorage.getItem(key),classic:sessionStorage.getItem("booker.eventDraft"),
      obsolete:["token","org","admin"].map(suffix=>sessionStorage.getItem(`booker.demo.${suffix}`))}),DRAFT_KEY);
    expect(result).toEqual({map:oldMap,classic:oldClassic,obsolete:[null,null,null]});
  }
  const posts: { path: string; key?: string; body: Record<string, unknown> }[] = [];
  page.on("request", req => {
    const url = new URL(req.url());
    if (url.origin === new URL(API_BASE).origin && req.method() === "POST" &&
        (url.pathname === "/events" || /^\/events\/[^/]+\/requests$/.test(url.pathname))) {
      posts.push({ path: url.pathname, key: req.headers()["idempotency-key"], body: req.postDataJSON() });
    }
  });
  await page.goto("/events/new?event_studio_map_v1=1&m04=0#review");
  await expect(page.getByLabel("Название события")).toHaveValue(draft.title, { timeout: 15_000 });
  if (retiredMarker) await checkOldAliasesRetired();
  await expect(page.getByRole("button", { name: new RegExp(`Артист:.*${artist!.name}.*изменить`) })).toBeVisible({ timeout: 15_000 });
  if (venue) {
    await expect(page.getByRole("button", { name: `Площадка: ${venue.name} — изменить` })).toBeVisible();
  }
  if (secondArtist) {
    await expect(page.getByRole("button", { name: new RegExp(`Артист:.*${secondArtist.name}.*изменить`) })).toBeVisible();
  }

  const createdResponse = page.waitForResponse(res => res.url() === `${API_BASE}/events` && res.request().method() === "POST");
  const requestResponses = expected.map(resource => page.waitForResponse(res => {
    const url = new URL(res.url());
    if (url.origin !== new URL(API_BASE).origin || !/^\/events\/[^/]+\/requests$/.test(url.pathname) || res.request().method() !== "POST") return false;
    return res.request().postDataJSON().resource_id === resource.resource_id;
  }));
  if ((page.viewportSize()?.width ?? 1440) <= 390) {
    await expect(page.getByRole("button", { name: "Отправить заявку" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
  await page.getByRole("button", { name: "Отправить заявку" }).click();
  const response = await createdResponse;
  expect(response.status()).toBe(200);
  const created = await response.json() as { id: string; replayed: boolean; requirements: Requirement[] };
  expect(created.replayed).toBe(false);
  expect(created.requirements).toHaveLength(2);
  const key = response.request().headers()["idempotency-key"];
  expect(key).toBeTruthy();
  const requirementIds = new Map(created.requirements.map(r => [r.category_code, r.id]));
  expect(new Set(requirementIds.values()).size).toBe(2);
  expect(created.requirements.map(r => ({ category_code: r.category_code, qty: r.qty }))).toEqual(
    expected.map(r => ({ category_code: r.category_code, qty: 1 })),
  );

  const expectedRequests: Requested[] = [];
  for (const [i, reply] of (await Promise.all(requestResponses)).entries()) {
    expect(reply.status()).toBe(200);
    expect(reply.url()).toBe(`${API_BASE}/events/${created.id}/requests`);
    const resource = expected[i];
    const requirementId = requirementIds.get(resource.category_code);
    expect(requirementId).toBeTruthy();
    expect(reply.request().postDataJSON()).toEqual({
      resource_type: resource.resource_type, resource_id: resource.resource_id, requirement_id: requirementId,
    });
    const result = await reply.json() as { id: string; status: string };
    expect(result.status).toBe("RequestSent");
    expect(result.id).toBeTruthy();
    expectedRequests.push({ id: result.id, resource_type: resource.resource_type, resource_id: resource.resource_id, requirement_id: requirementId!, status: "RequestSent" });
  }
  expect(new Set(expectedRequests.map(r => r.id)).size).toBe(2);
  await expect(page).toHaveURL(new RegExp(`/events/${created.id}$`), { timeout: 15_000 });
  await expect(page.getByText("Событие создано. Не удалось подтвердить отправку всех запросов.", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Отправить заявку" })).toHaveCount(0);
  expect(await page.evaluate(key => localStorage.getItem(key), DRAFT_KEY)).toBeNull();
  expect(await page.evaluate(key => sessionStorage.getItem(`${key}:complete`), SUBMIT_KEY)).toBe(JSON.stringify([key, created.id]));

  async function checkStored() {
    expect((await readEvents()).items).toEqual([expect.objectContaining({ id: created.id, title: draft.title, status: "RequestSent" })]);
    const stored = await getJson<{ id: string; status: string; requirements: Requirement[]; requests: Requested[] }>(
      request, `/events/${created.id}`, customer.token, org.id,
    );
    expect(stored.status).toBe("RequestSent");
    expect(stored.requirements).toHaveLength(2);
    expect(stored.requirements).toEqual(expect.arrayContaining(created.requirements.map(r => expect.objectContaining({ id: r.id, category_code: r.category_code, qty: 1 }))));
    expect(stored.requests).toHaveLength(2);
    expect(stored.requests).toEqual(expect.arrayContaining(expectedRequests.map(r => expect.objectContaining(r))));
  }
  await checkStored();
  const exactPaths = ["/events", `/events/${created.id}/requests`, `/events/${created.id}/requests`];
  expect(posts.map(p => p.path)).toEqual(exactPaths);
  expect(posts[0].key).toBe(key);
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/events/${created.id}$`));
  await checkStored();
  expect(posts.map(p => p.path)).toEqual(exactPaths);
  if (retiredMarker) {
    // New ordinary submission proof must not be reclassified as old metadata.
    await checkOldAliasesRetired();
    await page.goto("/events/new");
    await expect(page.locator(".m4-core-t")).toHaveText("Новое событие");
    await expect(page.getByRole("heading", {name:"Проверьте предыдущую отправку"})).toHaveCount(0);
    await page.reload();
    await expect(page.locator(".m4-core-t")).toHaveText("Новое событие");
    await checkOldAliasesRetired();
    await checkStored();
    expect(posts.map(p => p.path)).toEqual(exactPaths);
  }
}

test("first keyed Studio creation sends exactly the selected real requests and completes without duplicates", ({page,request}) => checkNormalCreation({page,request}));
test("retired marker alone permits real ordinary create, then new draft without duplicate", ({page,request}) => checkNormalCreation({page,request}, true));
test.describe("mobile 390×844 viewport", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("first keyed Studio creation sends exactly the selected real requests and completes without duplicates", ({page,request}) => checkNormalCreation({page,request}));
});
