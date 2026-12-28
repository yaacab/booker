import test from "node:test";
import assert from "node:assert/strict";
import {
  budgetHintFromSelection,
  clearSubmitIdempotency,
  clearStoredDraft,
  legacySubmissionNeedsReview,
  prepareOrdinaryDraftSession,
  getOrCreateSubmitIdempotencyKey,
  isDraftVersionConflict,
  mapCatalogTalent,
  mapCatalogVenue,
  peekSubmitIdempotencyResult,
  saveStoredDraft,
  loadStoredDraft,
  submitEventStudioDraft,
} from "./adapter";
import type { EventStudioDraft, TalentItem, VenueItem } from "./types";

const baseDraft: EventStudioDraft = {
  title: "Test",
  kind: "Свадьба",
  city: "Москва",
  date: "2026-09-12",
  startsAt: "17:00",
  endsAt: "23:00",
  guests: 80,
  talentIds: ["a1"],
  requirements: [],
  version: 2,
};

test("mapCatalogTalent uses server tariffs and availability", () => {
  const item = mapCatalogTalent(
    {
      id: "a1",
      name: "DJ Test",
      city: "Москва",
      category: "dj",
      verified: true,
      open_slots: 2,
      next_open_at: "2026-09-12T17:00:00+03:00",
      tariffs: [{ honorarium_rub: 60000 }],
    },
    "2026-09-12",
  );
  assert.equal(item.honorariumFrom, 60000);
  assert.equal(item.availability, "available");
});

test("budgetHint aggregates only selected server hints", () => {
  const talents: TalentItem[] = [
    {
      id: "a1",
      name: "DJ",
      categoryCode: "dj",
      roleLabel: "DJ",
      honorariumFrom: 60000,
      verified: true,
      availability: "available",
      availabilityLabel: "ok",
      confirmedAt: null,
      initials: "DJ",
      tone: "graphite",
    },
  ];
  const venues: VenueItem[] = [{ id: "v1", name: "Hall", city: "Москва", honorariumFrom: 100000 }];
  const hint = budgetHintFromSelection(talents, venues, { ...baseDraft, talentIds: ["a1"], venueId: "v1" });
  assert.ok(hint);
  assert.deepEqual(hint, { currency: "RUB", knownSubtotalRub: 160000, pricedCount: 2, unknownCount: 0 });
  assert.deepEqual(budgetHintFromSelection(talents, venues, { ...baseDraft, talentIds: ["a1", "a1", "missing"], venueId: "unknown" }), {
    currency: "RUB", knownSubtotalRub: 60000, pricedCount: 1, unknownCount: 2,
  });
  assert.deepEqual(budgetHintFromSelection([], [], { ...baseDraft, talentIds: ["missing"], venueId: "unknown" }), {
    currency: "RUB", knownSubtotalRub: null, pricedCount: 0, unknownCount: 2,
  });
  assert.equal(budgetHintFromSelection([], [], { ...baseDraft, talentIds: [], venueId: undefined }), null);
  assert.deepEqual(budgetHintFromSelection([talents[0], { ...talents[0], honorariumFrom: 1 }], [], baseDraft), {
    currency: "RUB", knownSubtotalRub: null, pricedCount: 0, unknownCount: 1,
  });
  for (const invalid of [0, -1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.deepEqual(budgetHintFromSelection([{ ...talents[0], honorariumFrom: invalid }], [], baseDraft), {
      currency: "RUB", knownSubtotalRub: null, pricedCount: 0, unknownCount: 1,
    });
  }
  assert.deepEqual(budgetHintFromSelection([{ ...talents[0], honorariumFrom: Number.MAX_SAFE_INTEGER }], venues, { ...baseDraft, venueId: "v1" }), {
    currency: "RUB", knownSubtotalRub: null, pricedCount: 0, unknownCount: 2,
  });
});

test("isDraftVersionConflict detects stale payload", () => {
  assert.equal(isDraftVersionConflict({ ...baseDraft, version: 3 }, { ...baseDraft, version: 2 }), true);
  assert.equal(isDraftVersionConflict({ ...baseDraft, version: 2 }, { ...baseDraft, version: 2 }), false);
});

test("mapCatalogVenue preserves venue id", () => {
  const venue = mapCatalogVenue({
    id: "v1",
    name: "Дом у воды",
    city: "Москва",
    category: "venue",
    tariffs: [{ honorarium_rub: 250000 }],
  });
  assert.equal(venue.id, "v1");
  assert.equal(venue.honorariumFrom, 250000);
});

test("mapCatalogVenue marks synthetic availability", () => {
  const venue = mapCatalogVenue({
    id: "v2",
    name: "Artplay",
    city: "Москва",
    category: "venue",
    availability_mode: "synthetic",
    tariffs: [{ honorarium_rub: 150000 }],
  });
  assert.equal(venue.availabilityLabel, "Календарь ориентировочный");
});

test("getOrCreateSubmitIdempotencyKey is stable and peek finds cached result", () => {
  const store = new Map<string, string>();
  const g = globalThis as {
    window?: unknown;
    sessionStorage?: Storage;
  };
  const prevWindow = g.window;
  const prevSession = g.sessionStorage;
  g.window = globalThis;
  g.sessionStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, String(v));
    },
    removeItem: (k) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    key: () => null,
    get length() {
      return store.size;
    },
  } as Storage;

  try {
    const a = getOrCreateSubmitIdempotencyKey();
    const b = getOrCreateSubmitIdempotencyKey();
    assert.equal(a, b);
    assert.equal(peekSubmitIdempotencyResult(a), null);
    store.set("booker.eventStudioSubmitKey:result", "evt-1");
    assert.equal(peekSubmitIdempotencyResult(a), "evt-1");
    assert.equal(peekSubmitIdempotencyResult("other-key"), null);
  } finally {
    if (prevWindow === undefined) delete g.window;
    else g.window = prevWindow;
    if (prevSession === undefined) delete g.sessionStorage;
    else g.sessionStorage = prevSession;
  }
});

test("v5 sends real IDs, user budget and rider notes through existing API", async () => {
 const store=new Map<string,string>();
 const storage={getItem:(k:string)=>store.get(k)??null,setItem:(k:string,v:string)=>{store.set(k,String(v));},removeItem:(k:string)=>{store.delete(k);}} as Storage;
 const prev={window:globalThis.window,session:globalThis.sessionStorage,local:globalThis.localStorage,fetch:globalThis.fetch};
 Object.assign(globalThis,{window:globalThis,sessionStorage:storage,localStorage:storage});
 const calls:{url:string;body:any}[]=[];
 globalThis.fetch=async(url,init)=>{const path=String(url);const body=init?.body?JSON.parse(String(init.body)):null;calls.push({url:path,body});
  return new Response(JSON.stringify(path.endsWith('/health')?{event_create_idempotency_v1:true}:path.endsWith('/me')?{id:'actor-real',organizations:[{id:'customer-real',kind:'customer'}]}:path.endsWith('/events')?{id:'event-real',replayed:false,requirements:[{id:'req-real',category_code:'dj'}]}:{id:'request-real'}),{status:200});};
 try {
  const {submitEventStudioDraft}=await import('./adapter');
  const {fromVisual,toVisual}=await import('./v5Adapter');
  const d=fromVisual({...baseDraft,date:'2027-02-11',venueId:'venue-real'}, {...toVisual({...baseDraft,date:'2027-02-11',venueId:'venue-real'}),budget:123456,rider:{matches:0,open:1,requirements:['Звук'],notes:'Монтаж в 16:00'}});
  const talent=mapCatalogTalent({id:'a1',name:'Real artist',city:'Москва',category:'dj'});
  const result=await submitEventStudioDraft(d,[talent],'test-v5-key');assert.equal(result.eventId,'event-real');
  const create=calls.find(c=>c.url.endsWith('/events'))!.body;
  assert.equal(create.budget_rub,123456);assert.equal(create.organization_id,'customer-real');assert.match(create.notes,/Монтаж в 16:00/);assert.match(create.notes,/окончание:23:00/);
  assert.deepEqual(calls.filter(c=>c.url.endsWith('/requests')).map(c=>c.body.resource_id),['a1','venue-real']);
  await submitEventStudioDraft(d,[talent],'test-v5-key');assert.equal(calls.filter(c=>c.url.endsWith('/events')).length,1);
 } finally {globalThis.fetch=prev.fetch;for(const [key,value] of [['window',prev.window],['sessionStorage',prev.session],['localStorage',prev.local]] as const){if(value===undefined)delete (globalThis as any)[key];else (globalThis as any)[key]=value;}}
});


test("unresolved artist selections cannot create an incomplete event; refreshed catalog can retry", async () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, String(value)); },
    removeItem: (key: string) => { store.delete(key); },
  } as Storage;
  const prev = { window: globalThis.window, sessionStorage: globalThis.sessionStorage, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  Object.assign(globalThis, { window: globalThis, sessionStorage: storage, localStorage: storage });
  const calls: { path: string; method: string; body: Record<string, unknown> | null }[] = [];
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    calls.push({ path, method: init?.method || "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(path.endsWith("/health") ? { event_create_idempotency_v1: true } : path.endsWith("/me") ? { id: "actor-fixture", organizations: [{ id: "customer-fixture", kind: "customer" }] } :
      path.endsWith("/events") ? { id: "event-fixture", replayed: false, requirements: [{ id: "req-dj", category_code: "dj" }] } : { id: "request-fixture" }), { status: 200 });
  };
  try {
    const draft = { ...baseDraft, talentIds: ["a1", "missing"] };
    const talent = mapCatalogTalent({ id: "a1", name: "DJ One", city: "Москва", category: "dj" });
    const saved = saveStoredDraft(draft);
    const key = getOrCreateSubmitIdempotencyKey();
    await assert.rejects(submitEventStudioDraft(draft, [talent], key), /обновите каталог|выберите.*заново/i);
    assert.equal(calls.filter((call) => call.method === "POST").length, 0);
    assert.deepEqual(loadStoredDraft()?.draft.talentIds, saved.draft.talentIds);
    assert.equal(getOrCreateSubmitIdempotencyKey(), key);
    assert.equal(peekSubmitIdempotencyResult(key), null);

    const restored = mapCatalogTalent({ id: "missing", name: "DJ Two", city: "Москва", category: "dj" });
    const result = await submitEventStudioDraft(draft, [talent, restored], key);
    assert.deepEqual(result, { eventId: "event-fixture", reused: false, completion: "complete" });
    const posts = calls.filter((call) => call.method === "POST");
    assert.equal(posts.filter((call) => call.path.endsWith("/events")).length, 1);
    assert.deepEqual(posts.find((call) => call.path.endsWith("/events"))?.body?.requirements, [{ category_code: "dj", qty: 2 }]);
    assert.deepEqual(posts.filter((call) => call.path.endsWith("/requests")).map((call) => call.body?.resource_id), ["a1", "missing"]);
    assert.equal(loadStoredDraft(), null);
    assert.deepEqual(await submitEventStudioDraft(draft, [], key), { eventId: "event-fixture", reused: true, completion: "complete" });
    assert.equal(calls.filter((call) => call.method === "POST").length, posts.length);
    clearSubmitIdempotency();
    assert.equal(store.get("booker.eventStudioSubmitKey:complete"), undefined);
  } finally {
    globalThis.fetch = prev.fetch;
    for (const name of ["window", "sessionStorage", "localStorage"] as const) {
      if (prev[name] === undefined) delete (globalThis as Record<string, unknown>)[name];
      else Object.assign(globalThis, { [name]: prev[name] });
    }
  }
});

test("known partial submission preserves draft and never replays unconfirmed requests", async () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); } } as Storage;
  const prev = { window: globalThis.window, sessionStorage: globalThis.sessionStorage, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  Object.assign(globalThis, { window: globalThis, sessionStorage: storage, localStorage: storage });
  const calls: string[] = [];
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (init?.method === "POST") calls.push(path.endsWith("/requests") ? JSON.parse(String(init.body)).resource_id : "create");
    if (path.endsWith("/health")) return Response.json({ event_create_idempotency_v1: true });
    if (path.endsWith("/me")) return Response.json({ id: "actor-fixture", organizations: [{ id: "org-fixture", kind: "customer" }] });
    if (path.endsWith("/events")) return Response.json({ id: "partial-fixture", replayed: false, requirements: [{ id: "req-dj", category_code: "dj" }] });
    return calls.at(-1) === "a2" ? Response.json({ detail: "unconfirmed" }, { status: 503 }) : Response.json({ id: "confirmed-request" });
  };
  try {
    const draft = { ...baseDraft, talentIds: ["a1", "a2"], venueId: "v1" };
    const talents = draft.talentIds.map((id) => mapCatalogTalent({ id, name: id, city: "Москва", category: "dj" }));
    saveStoredDraft(draft);
    const key = getOrCreateSubmitIdempotencyKey();
    assert.deepEqual(await submitEventStudioDraft(draft, talents, key), { eventId: "partial-fixture", reused: false, completion: "unconfirmed" });
    assert.equal(peekSubmitIdempotencyResult(key), "partial-fixture");
    assert.deepEqual(loadStoredDraft()?.draft, draft);
    assert.deepEqual(await submitEventStudioDraft(draft, [], key), { eventId: "partial-fixture", reused: true, completion: "unconfirmed" });
    assert.deepEqual(calls, ["create", "a1", "a2"]);
    assert.deepEqual(loadStoredDraft()?.draft, draft);
    store.set("booker.eventStudioSubmitKey:complete", JSON.stringify(["other-key", "partial-fixture"]));
    assert.deepEqual(await submitEventStudioDraft(draft, [], key), { eventId: "partial-fixture", reused: true, completion: "unconfirmed" });
    store.set("booker.eventStudioSubmitKey:complete", JSON.stringify([key, "other-event"]));
    assert.deepEqual(await submitEventStudioDraft(draft, [], key), { eventId: "partial-fixture", reused: true, completion: "unconfirmed" });
    store.delete("booker.eventStudioSubmitKey:complete");
    assert.deepEqual(await submitEventStudioDraft(draft, [], key), { eventId: "partial-fixture", reused: true, completion: "unconfirmed" });
    assert.deepEqual(calls, ["create", "a1", "a2"]);
  } finally {
    globalThis.fetch = prev.fetch;
    for (const name of ["window", "sessionStorage", "localStorage"] as const) {
      if (prev[name] === undefined) delete (globalThis as Record<string, unknown>)[name];
      else Object.assign(globalThis, { [name]: prev[name] });
    }
  }
});

test("after known event creation, unavailable completion storage cannot report sent or replay requests", async () => {
  const store = new Map<string, string>();
  let failKey = "booker.eventStudioSubmitKey:complete";
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { if (k === failKey) throw new Error("quota"); store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); } } as Storage;
  const prev = { window: globalThis.window, sessionStorage: globalThis.sessionStorage, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  Object.assign(globalThis, { window: globalThis, sessionStorage: storage, localStorage: storage });
  const posts: string[] = [];
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (init?.method === "POST") posts.push(path.endsWith("/requests") ? "request" : "create");
    return Response.json(path.endsWith("/health") ? { event_create_idempotency_v1: true } : path.endsWith("/me") ? { id: "actor-fixture", organizations: [{ id: "org", kind: "customer" }] } : { id: "known-event", replayed: false });
  };
  try {
    const talent = mapCatalogTalent({ id: "a1", name: "DJ", city: "Москва", category: "dj" });
    saveStoredDraft(baseDraft);
    const key = getOrCreateSubmitIdempotencyKey();
    assert.deepEqual(await submitEventStudioDraft(baseDraft, [talent], key), { eventId: "known-event", reused: false, completion: "unconfirmed" });
    assert.deepEqual(posts, ["create", "request"]);
    assert.deepEqual(await submitEventStudioDraft(baseDraft, [talent], key), { eventId: "known-event", reused: true, completion: "unconfirmed" });
    assert.deepEqual(posts, ["create", "request"]);
    assert.deepEqual(loadStoredDraft()?.draft, baseDraft);
    clearSubmitIdempotency();
    failKey = "booker.eventStudioSubmitKey:result";
    const newKey = getOrCreateSubmitIdempotencyKey();
    assert.deepEqual(await submitEventStudioDraft(baseDraft, [talent], newKey), { eventId: "known-event", reused: false, completion: "unconfirmed" });
    assert.deepEqual(posts, ["create", "request", "create"]);
    assert.deepEqual(loadStoredDraft()?.draft, baseDraft);
  } finally {
    globalThis.fetch = prev.fetch;
    for (const name of ["window", "sessionStorage", "localStorage"] as const) {
      if (prev[name] === undefined) delete (globalThis as Record<string, unknown>)[name];
      else Object.assign(globalThis, { [name]: prev[name] });
    }
  }
});

test("ambiguous event create retries the frozen actor/workspace/key/body only on capable server and never replays requests on recovered event", async (t) => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); } } as Storage;
  const prev = { window: globalThis.window, sessionStorage: globalThis.sessionStorage, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  Object.assign(globalThis, { window: globalThis, sessionStorage: storage, localStorage: storage });
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-02-01T12:00:00Z") });
  let actor = "actor-fixture";
  let workspace = "org-fixture";
  let capable = false;
  const posts: { path: string; body: string; key: string | null; pending: boolean }[] = [];
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/health")) return Response.json(capable ? { ok: true, event_create_idempotency_v1: true } : { ok: true });
    if (path.endsWith("/me")) return Response.json({ id: actor, organizations: [{ id: "org-fixture", kind: "customer" }, { id: "other-org", kind: "customer" }], active_organization_id: workspace });
    if (init?.method === "POST") posts.push({ path, body: String(init.body), key: new Headers(init.headers).get("Idempotency-Key"), pending: Boolean(store.get("booker.eventStudioSubmitKey:pending")) });
    if (posts.length === 1) return Response.json({ detail: "lost response" }, { status: 503 });
    return Response.json({ id: "replayed-event", replayed: true, requirements: [] });
  };
  try {
    const draft = { ...baseDraft, date: "" };
    const talent = mapCatalogTalent({ id: "a1", name: "DJ", city: "Москва", category: "dj" });
    saveStoredDraft(draft);
    const key = getOrCreateSubmitIdempotencyKey();
    await assert.rejects(submitEventStudioDraft(draft, [talent], key));
    assert.equal(posts.length, 0);
    capable = true;
    await assert.rejects(submitEventStudioDraft(draft, [talent], key));
    assert.equal(posts.length, 1);
    assert.equal(posts[0].key, key);
    assert.equal(posts[0].pending, true);
    const frozen = posts[0].body;
    t.mock.timers.setTime(new Date("2027-02-03T12:00:00Z").getTime());
    capable = false;
    await assert.rejects(submitEventStudioDraft(draft, [], key));
    assert.equal(posts.length, 1);
    capable = true;
    actor = "other-actor";
    await assert.rejects(submitEventStudioDraft(draft, [], key));
    actor = "actor-fixture";
    workspace = "other-org";
    await assert.rejects(submitEventStudioDraft(draft, [], key));
    workspace = "org-fixture";
    await assert.rejects(submitEventStudioDraft({ ...draft, title: "Changed" }, [], key));
    await assert.rejects(submitEventStudioDraft(draft, [], "different-key"));
    assert.equal(posts.length, 1);
    assert.deepEqual(await submitEventStudioDraft(draft, [], key), { eventId: "replayed-event", reused: true, completion: "unconfirmed" });
    assert.equal(posts.length, 2);
    assert.equal(posts[1].body, frozen);
    assert.equal(posts[1].key, key);
    assert.deepEqual(loadStoredDraft()?.draft, draft);
    assert.deepEqual(await submitEventStudioDraft(draft, [], key), { eventId: "replayed-event", reused: true, completion: "unconfirmed" });
    assert.equal(posts.length, 2);
  } finally {
    globalThis.fetch = prev.fetch;
    for (const name of ["window", "sessionStorage", "localStorage"] as const) {
      if (prev[name] === undefined) delete (globalThis as Record<string, unknown>)[name];
      else Object.assign(globalThis, { [name]: prev[name] });
    }
  }
});

test("pending storage failure blocks create and missing replay proof never sends requests", async () => {
  const store = new Map<string, string>();
  let failPending = true;
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { if (failPending && k.endsWith(":pending")) throw new Error("quota"); store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); } } as Storage;
  const prev = { window: globalThis.window, sessionStorage: globalThis.sessionStorage, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  Object.assign(globalThis, { window: globalThis, sessionStorage: storage, localStorage: storage });
  const posts: string[] = [];
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (init?.method === "POST") posts.push(path);
    return Response.json(path.endsWith("/health") ? { event_create_idempotency_v1: true } :
      path.endsWith("/me") ? { id: "actor", organizations: [{ id: "org", kind: "customer" }] } : { id: "no-proof-event" });
  };
  try {
    const talent = mapCatalogTalent({ id: "a1", name: "DJ", city: "Москва", category: "dj" });
    saveStoredDraft(baseDraft);
    const key = getOrCreateSubmitIdempotencyKey();
    await assert.rejects(submitEventStudioDraft(baseDraft, [talent], key), /quota/);
    assert.deepEqual(posts, []);
    failPending = false;
    assert.deepEqual(await submitEventStudioDraft(baseDraft, [talent], key), { eventId: "no-proof-event", reused: false, completion: "unconfirmed" });
    assert.equal(posts.length, 1);
    assert.deepEqual(await submitEventStudioDraft(baseDraft, [], key), { eventId: "no-proof-event", reused: true, completion: "unconfirmed" });
    assert.equal(posts.length, 1);
    assert.deepEqual(loadStoredDraft()?.draft, baseDraft);
  } finally {
    globalThis.fetch = prev.fetch;
    for (const name of ["window", "sessionStorage", "localStorage"] as const) {
      if (prev[name] === undefined) delete (globalThis as Record<string, unknown>)[name];
      else Object.assign(globalThis, { [name]: prev[name] });
    }
  }
});

test("a confirmed first-owner retry uses frozen request plan and completion marker", async () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); } } as Storage;
  const prev = { window: globalThis.window, sessionStorage: globalThis.sessionStorage, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  Object.assign(globalThis, { window: globalThis, sessionStorage: storage, localStorage: storage });
  const creates: string[] = [];
  const requests: unknown[] = [];
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/health")) return Response.json({ event_create_idempotency_v1: true });
    if (path.endsWith("/me")) return Response.json({ id: "actor", organizations: [{ id: "org", kind: "customer" }] });
    if (path.endsWith("/events")) {
      creates.push(String(init?.body));
      return creates.length === 1 ? Response.json({}, { status: 503 }) : Response.json({ id: "first-owner-event", replayed: false, requirements: [{ id: "dj-need", category_code: "dj" }, { id: "venue-need", category_code: "venue" }] });
    }
    requests.push(JSON.parse(String(init?.body)));
    return Response.json({ id: "request" });
  };
  try {
    const draft = { ...baseDraft, venueId: "v1" };
    const talent = mapCatalogTalent({ id: "a1", name: "DJ", city: "Москва", category: "dj" });
    saveStoredDraft(draft);
    const key = getOrCreateSubmitIdempotencyKey();
    await assert.rejects(submitEventStudioDraft(draft, [talent], key));
    assert.deepEqual(await submitEventStudioDraft(draft, [], key), { eventId: "first-owner-event", reused: false, completion: "complete" });
    assert.deepEqual(creates, [creates[0], creates[0]]);
    assert.deepEqual(requests, [{ resource_type: "artist", resource_id: "a1", requirement_id: "dj-need" }, { resource_type: "venue", resource_id: "v1", requirement_id: "venue-need" }]);
    assert.equal(loadStoredDraft(), null);
    assert.deepEqual(await submitEventStudioDraft(draft, [], key), { eventId: "first-owner-event", reused: true, completion: "complete" });
    assert.equal(requests.length, 2);
  } finally {
    globalThis.fetch = prev.fetch;
    for (const name of ["window", "sessionStorage", "localStorage"] as const) {
      if (prev[name] === undefined) delete (globalThis as Record<string, unknown>)[name];
      else Object.assign(globalThis, { [name]: prev[name] });
    }
  }
});


test("ordinary and guest drafts use only localStorage; retired session draft remains intact", () => {
 const local=new Map<string,string>(), session=new Map<string,string>();
 const storage=(m:Map<string,string>)=>({getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>m.set(k,v),removeItem:(k:string)=>m.delete(k)}) as Storage;
 const previous={window:globalThis.window,localStorage:globalThis.localStorage,sessionStorage:globalThis.sessionStorage};
 Object.assign(globalThis,{window:globalThis,localStorage:storage(local),sessionStorage:storage(session)});
 const key="booker.eventStudioMapDraft";
 const retired=JSON.stringify({draft:{...baseDraft,title:"Retired draft"},savedAt:"2026-09-10"});
 try {
  session.set("booker.demo.token","stale-marker");session.set(key,retired);
  assert.equal(loadStoredDraft(),null);
  saveStoredDraft(baseDraft);assert.equal(loadStoredDraft()?.draft.title,baseDraft.title);
  assert.equal(JSON.parse(local.get(key)!).draft.title,baseDraft.title);
  assert.equal(session.get(key),retired);
  clearStoredDraft();assert.equal(local.get(key),undefined);assert.equal(session.get(key),retired);
 } finally {for(const [k,v] of Object.entries(previous)){if(v===undefined)delete (globalThis as Record<string,unknown>)[k];else Reflect.set(globalThis,k,v);}}
});

test("ambiguous old submission markers block before cached return or network; ordinary no-marker recovery unaffected", async () => {
 const local=new Map<string,string>(), session=new Map<string,string>();
 const storage=(m:Map<string,string>)=>({getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>m.set(k,v),removeItem:(k:string)=>m.delete(k)}) as Storage;
 const previous={window:globalThis.window,localStorage:globalThis.localStorage,sessionStorage:globalThis.sessionStorage,fetch:globalThis.fetch};
 Object.assign(globalThis,{window:globalThis,localStorage:storage(local),sessionStorage:storage(session)});
 let network=0;globalThis.fetch=async()=>{network++;throw new Error("Unexpected network");};
 const key="booker.eventStudioSubmitKey";
 try {
  session.set("booker.demo.token","stale-marker");session.set(key,"legacy-key");
  assert.equal(legacySubmissionNeedsReview(),false);
  for(const suffix of ["pending","result","complete"]){
   session.set(`${key}:${suffix}`,"legacy-marker");
   assert.equal(legacySubmissionNeedsReview(),true);
   const snapshot=JSON.stringify([...session]);
   assert.equal(prepareOrdinaryDraftSession(),false);
   assert.equal(JSON.stringify([...session]),snapshot);
   await assert.rejects(submitEventStudioDraft(baseDraft,[],"legacy-key"),/Проверьте свои события/);
   assert.equal(JSON.stringify([...session]),snapshot);assert.equal(network,0);
   session.delete(`${key}:${suffix}`);
  }
  session.set(`${key}:result`,"ordinary-event");session.delete("booker.demo.token");
  assert.equal(legacySubmissionNeedsReview(),false);
  const outcome=await submitEventStudioDraft(baseDraft,[],"legacy-key");
  assert.equal(outcome.eventId,"ordinary-event");assert.equal(network,0);
 } finally {for(const [k,v] of Object.entries(previous)){if(v===undefined)delete (globalThis as Record<string,unknown>)[k];else Reflect.set(globalThis,k,v);}}
});


test("unambiguous dead aliases retire before ordinary metadata is created, preserving old drafts and real auth", () => {
 const local=new Map<string,string>([["booker.token","ordinary-marker"],["booker.org","real-org"],["booker.admin","0"]]);
 const session=new Map<string,string>([["booker.demo.token","stale-marker"],["booker.demo.org","old-org"],["booker.demo.admin","1"],
 ["booker.eventStudioMapDraft","old-map-bytes"],["booker.eventDraft","old-classic-bytes"],["booker.eventStudioSubmitKey","old-bare-key"]]);
 const storage=(m:Map<string,string>)=>({getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>m.set(k,v),removeItem:(k:string)=>m.delete(k)}) as Storage;
 const previous={window:globalThis.window,localStorage:globalThis.localStorage,sessionStorage:globalThis.sessionStorage};
 Object.assign(globalThis,{window:globalThis,localStorage:storage(local),sessionStorage:storage(session)});
 try {
  const real=JSON.stringify([...local]);
  assert.equal(prepareOrdinaryDraftSession(),true);
  assert.deepEqual([...session],[["booker.eventStudioMapDraft","old-map-bytes"],["booker.eventDraft","old-classic-bytes"],["booker.eventStudioSubmitKey","old-bare-key"]]);
  session.set("booker.eventStudioSubmitKey:complete","new-ordinary-proof");
  assert.equal(legacySubmissionNeedsReview(),false);assert.equal(prepareOrdinaryDraftSession(),true);
  assert.equal(session.get("booker.eventStudioSubmitKey:complete"),"new-ordinary-proof");
  assert.equal(JSON.stringify([...local]),real);
 } finally {for(const [k,v] of Object.entries(previous)){if(v===undefined)delete (globalThis as Record<string,unknown>)[k];else Reflect.set(globalThis,k,v);}}
});
