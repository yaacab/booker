import test from "node:test";
import assert from "node:assert/strict";
import {
  budgetHintFromSelection,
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
  assert.equal(hint?.minRub, 160000);
  assert.equal(hint?.isEstimate, true);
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
  return new Response(JSON.stringify(path.endsWith('/me')?{organizations:[{id:'customer-real',kind:'customer'}]}:path.endsWith('/events')?{id:'event-real',requirements:[{id:'req-real',category_code:'dj'}]}:{id:'request-real'}),{status:200});};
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
    return new Response(JSON.stringify(path.endsWith("/me") ? { organizations: [{ id: "customer-fixture", kind: "customer" }] } :
      path.endsWith("/events") ? { id: "event-fixture", requirements: [{ id: "req-dj", category_code: "dj" }] } : { id: "request-fixture" }), { status: 200 });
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
    assert.deepEqual(result, { eventId: "event-fixture", reused: false });
    const posts = calls.filter((call) => call.method === "POST");
    assert.equal(posts.filter((call) => call.path.endsWith("/events")).length, 1);
    assert.deepEqual(posts.find((call) => call.path.endsWith("/events"))?.body?.requirements, [{ category_code: "dj", qty: 2 }]);
    assert.deepEqual(posts.filter((call) => call.path.endsWith("/requests")).map((call) => call.body?.resource_id), ["a1", "missing"]);
    assert.equal(loadStoredDraft(), null);
    assert.deepEqual(await submitEventStudioDraft(draft, [], key), { eventId: "event-fixture", reused: true });
    assert.equal(calls.filter((call) => call.method === "POST").length, posts.length);
  } finally {
    globalThis.fetch = prev.fetch;
    for (const name of ["window", "sessionStorage", "localStorage"] as const) {
      if (prev[name] === undefined) delete (globalThis as Record<string, unknown>)[name];
      else Object.assign(globalThis, { [name]: prev[name] });
    }
  }
});
