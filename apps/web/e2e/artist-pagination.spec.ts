import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, test } from "@playwright/test";

test.describe("isolated artist catalog pagination", () => {
  test.skip(process.env.BOOKER_E2E_ARTIST_PAGINATION_ISOLATED !== "1",
    "This scenario seeds a dedicated disposable SQLite database");
  test.beforeAll(() => {
    const db = process.env.BOOKER_DATABASE_URL || "";
    const api = new URL(process.env.BOOKER_API_URL || "http://invalid");
    if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
        process.env.BOOKER_PAYMENT_PROVIDER !== "stub" || process.env.BOOKER_EMAIL_PROVIDER !== "disabled" ||
        !/^sqlite:\/\/\/\/tmp\/booker-artist-pagination-[a-zA-Z0-9_-]+\/app\.sqlite$/.test(db) ||
        api.protocol !== "http:" || api.hostname !== "127.0.0.1" ||
        !api.port || api.port === "8000") throw new Error("Artist pagination requires dedicated loopback test SQLite");
    const apiDir = path.resolve(__dirname, "../../api");
    const python = process.env.BOOKER_E2E_PYTHON ?? path.join(apiDir, ".venv/bin/python");
    execFileSync(python, ["-c", `
import os
from pathlib import Path
from booker_api.db import SessionLocal
from booker_api.models import Artist,ArtistTariff,AvailabilitySlot,User,TeamMember
from booker_api.security import now
from datetime import timedelta
import json
assert os.environ["BOOKER_RUNTIME_ENV"] == "test"
path=Path(os.environ["BOOKER_DATABASE_URL"].removeprefix("sqlite:///"))
assert path.resolve()==path and path.parent.parent==Path("/tmp") and path.parent.name.startswith("booker-artist-pagination-") and path.name=="app.sqlite"
with SessionLocal() as db:
    owner=db.query(User).filter_by(email="artist@booker.test").one()
    team=db.query(TeamMember).filter_by(user_id=owner.id,role="owner").first()
    # Playwright runs beforeAll again in a replacement worker after a failure.
    ids = [f"zz-proto-{i:02}" for i in range(27)] + [f"zz-sp-{i:04}" for i in range(514)]
    artists = {a.id: a for a in db.query(Artist).filter(Artist.id.in_(ids))}
    tariffs = db.query(ArtistTariff).filter(ArtistTariff.artist_id.in_(ids)).all()
    slots = db.query(AvailabilitySlot).filter(
        AvailabilitySlot.resource_type == "artist", AvailabilitySlot.resource_id.in_(ids)
    ).all()
    reuse = bool(artists or tariffs or slots)
    start = now() + timedelta(days=5)
    if reuse:
        if len(artists) != len(ids) or len(tariffs) != len(ids) or len(slots) != len(ids):
            raise RuntimeError("Incomplete artist pagination fixture")
        start = artists[ids[0]].calendar_confirmed_at
        valid_tariffs = {t.artist_id for t in tariffs
                         if t.title == "Synthetic" and t.honorarium_rub == 30000 and t.hours == 2}
        if start is None or valid_tariffs != set(ids):
            raise RuntimeError("Unexpected artist pagination timestamp or tariff")
        valid_slots = {s.resource_id for s in slots
                       if s.starts_at == start and s.ends_at == start + timedelta(hours=3) and s.status == "open"}
        if valid_slots != set(ids):
            raise RuntimeError("Unexpected artist pagination availability")
    for i, aid in enumerate(ids):
        sparse=i>=27
        fields = dict(organization_id=team.organization_id,name=f"Pagination Artist {i:02}",city="Москва",category="host" if sparse else "dj",verified=True,verified_status="approved",publication_enabled=True,media_url="/test/artist.jpg",media_source_url="/test/artist.jpg",media_rights_status="owned",media_rights_attested_at=start,media_rights_attested_by_user_id=owner.id,calendar_confirmed_through=start+timedelta(days=90),calendar_confirmed_at=start,calendar_confirmed_by_user_id=owner.id,rider_json=json.dumps({"format": ("page-sparse" if i==27+513 else "other") if sparse else "page-proto"}))
        if reuse:
            if any(getattr(artists[aid], key) != value for key, value in fields.items()):
                raise RuntimeError(f"Unexpected pagination artist {aid}")
            continue
        db.add(Artist(id=aid, **fields))
        db.add(ArtistTariff(artist_id=aid,title="Synthetic",honorarium_rub=30000))
        db.add(AvailabilitySlot(resource_type="artist",resource_id=aid,starts_at=start,ends_at=start+timedelta(hours=3),status="open"))
    db.commit()
`], { cwd: apiDir, stdio: "inherit" });
  });


  test("artist SSR forward pagination prototype preserves context and filters", async ({ page }) => {
    const q = new URLSearchParams({kind:"artist",city:"Москва",category:"dj",format:"page-proto",budget_max:"50000",exclude:"zz-proto-00",event:"synthetic-event",requirement:"synthetic-requirement"});
    await page.goto("/search?" + q);
    const cards = page.locator(".catalog-result--artist");
    await expect(cards).toHaveCount(24);
    const ids = () => cards.locator("a.catalog-image-link").evaluateAll(as => as.map(a => new URL((a as HTMLAnchorElement).href).pathname.split("/").at(-1)));
    const first = await ids();
    await expect(page.locator(".catalog-count")).toContainText("На этой странице: 24");
    const next=page.getByRole("link",{name:"Следующие варианты"});
    const nextHref=(await next.getAttribute("href"))!;
    const parsed = new URL(nextHref,page.url());
    for(const [key,value] of q) expect(parsed.searchParams.get(key)).toBe(value);
    expect(parsed.searchParams.get("cursor")).toBeTruthy();
    await next.click();
    await expect(cards).toHaveCount(2);
    expect([...first,...await ids()]).toEqual(Array.from({length:26},(_,i)=>"zz-proto-"+String(i+1).padStart(2,"0")));
    await expect(next).toHaveCount(0);
    for (const href of await cards.locator("a.catalog-image-link").evaluateAll(as=>as.map(a=>(a as HTMLAnchorElement).href))) {
      const u=new URL(href);
      for (const [key,value] of q) expect(u.searchParams.get(key)).toBe(value);
      expect(u.searchParams.has("cursor")).toBeFalsy();
    }
    const firstPage=page.getByRole("link",{name:"К началу выдачи"});
    await expect(firstPage).toHaveAttribute("href", /\/search\?/);
    await firstPage.click();
    await expect(page).toHaveURL(url=>!url.searchParams.has("cursor"));
    await expect(cards).toHaveCount(24);
    expect(await ids()).toEqual(Array.from({length:24},(_,i)=>"zz-proto-"+String(i+1).padStart(2,"0")));
    await page.getByRole("link",{name:"Следующие варианты"}).click();
    await expect(page).toHaveURL(url=>url.searchParams.has("cursor"));
    await expect(cards).toHaveCount(2);
    await page.locator("#catalog-search-budget").fill("25000");
    await page.getByRole("button",{name:"Найти",exact:true}).click();
    await expect(page).toHaveURL(url=>url.searchParams.get("budget_max")==="25000"&&!url.searchParams.has("cursor"));
    await expect(cards).toHaveCount(0);
    await page.goto(parsed.href.replace(/cursor=[^&]+/,"cursor=invalid"));
    await expect(page.locator("article[role=alert]")).toContainText("Эта страница поиска недоступна");
    await page.getByRole("link",{name:"К началу выдачи"}).click();
    await expect(cards).toHaveCount(24);
  });

  test("artist SSR sparse continuation", async ({page})=>{
    const cards=page.locator(".catalog-result--artist");
    await page.goto("/search?kind=artist&category=host&format=page-sparse");
    await expect(cards).toHaveCount(0);
    await expect(page.getByRole("heading",{name:"В этой части выдачи нет подходящих артистов"})).toBeVisible();
    await page.getByRole("link",{name:"Следующие варианты"}).click();
    await expect(cards).toHaveCount(1);
    await expect(cards.locator("a.catalog-image-link")).toHaveAttribute("href",/zz-sp-0513/);
    await expect(page.getByRole("link",{name:"Следующие варианты"})).toHaveCount(0);
  });
});
