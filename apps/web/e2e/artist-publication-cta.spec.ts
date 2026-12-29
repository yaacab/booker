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

for (const role of ["owner", "viewer"] as const) for (const [width,height] of [[390,844],[320,720],[1440,900]] as const) {
  test(`К публикации opens the draft controls without writing (${role}, ${width})`, async ({ page, request }) => {
    await page.setViewportSize({width,height});
    await page.emulateMedia({reducedMotion: width===320 ? "reduce" : "no-preference"});
    const apiOrigin = new URL(API_BASE).origin;
    const webOrigin = new URL(process.env.BOOKER_E2E_WEB_URL!).origin;
    await page.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      if (![apiOrigin, webOrigin].includes(url.origin) && url.protocol !== "data:") return route.abort();
      if (!["GET","HEAD","OPTIONS"].includes(req.method())) return route.abort();
      return route.continue();
    });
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
    if (width===320) {
      await cta.focus();
      await cta.press("Enter");
    } else await cta.click();
    await expect(status).toBeVisible();
    await expect(status).toContainText("Публичная карточка выключена");
    const heading = page.getByRole("heading", { name: "Публикация в каталоге" });
    const geometry = () => heading.evaluate(el => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
      return { x:r.x,y:r.y,bottom:r.bottom,headingVisible: r.top>=0&&r.bottom<=innerHeight&&!!hit&&el.contains(hit),
        scrollY: window.scrollY, pageWidth: document.documentElement.scrollWidth };
    });
    console.log("PUBLICATION_SCROLL "+JSON.stringify({role,width,geometry:await geometry()}));
    await expect(heading).toBeInViewport();
    await expect.poll(async()=> {
      const g=await geometry();
      return g.headingVisible&&g.y>=height/2-100&&g.bottom<=height/2+110;
    }).toBe(true);
    // Also cover ordinary reading after the visual position is stable. The
    // separate immediate-activation test below does not wait before Tab.
    await page.evaluate(()=>new Promise<void>(resolve=>{
      let last=window.scrollY, stableSince=performance.now();
      const tick=()=>{
        if(window.scrollY!==last){last=window.scrollY;stableSince=performance.now();}
        if(performance.now()-stableSince>=120)resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }));
    await expect.poll(async()=> (await geometry()).headingVisible).toBe(true);
    console.log("PUBLICATION_SCROLL_SETTLED "+JSON.stringify({role,width,geometry:await geometry()}));
    await expect(heading).toBeFocused();
    expect((await geometry()).pageWidth).toBe(width);
    const form = page.getByTestId("performer-publication-evidence-form");
    const publish = page.getByRole("button", { name: "Опубликовать в каталоге" });
    if (role === "owner") {
      await expect(form).toBeVisible();
      await expect(publish).toBeVisible();
      await expect(publish).toBeDisabled();
      // Keyboard continuation starts at the publication controls, not the
      // preceding long portfolio widget or an unrelated navigation element.
      await page.keyboard.press("Tab");
      const media = form.getByLabel("Медиа URL");
      await expect(media).toBeFocused();
      await expect.poll(()=>media.evaluate(el=>{
        const r=el.getBoundingClientRect();
        return r.top>=0&&r.bottom<=innerHeight&&document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2)===el;
      })).toBe(true);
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
    console.log("PUBLICATION_SCROLL_FINAL "+JSON.stringify({role,width,geometry:await geometry()}));
    expect(writes).toEqual([]);
  });
}

// The next Tab is issued immediately after activation, before any assertion
// or wait for the document's scroll animation. Both normal-motion activation
// methods must actually land on the first publication input.
for (const [width,height] of [[390,844],[320,720],[1440,900]] as const) for (const activation of ["keyboard","pointer"] as const) {
  test(`immediate normal-motion publication continuation (${activation}, ${width})`, async ({page,request})=>{
    await page.setViewportSize({width,height});
    await page.emulateMedia({reducedMotion:"no-preference"});
    const apiOrigin=new URL(API_BASE).origin,webOrigin=new URL(process.env.BOOKER_E2E_WEB_URL!).origin;
    const writes:string[]=[];
    await page.route("**/*",route=>{
      const req=route.request(),url=new URL(req.url());
      if(![apiOrigin,webOrigin].includes(url.origin)&&url.protocol!=="data:")return route.abort();
      if(!["GET","HEAD","OPTIONS"].includes(req.method())){
        if(url.pathname!=="/analytics/events")writes.push(req.method()+" "+url.pathname);
        return route.abort();
      }
      return route.continue();
    });
    await injectSession(page,owner.token,orgId);
    await page.goto("/cabinet/performer");
    const cta=page.getByRole("link",{name:"К публикации",exact:true});
    const heading=page.getByRole("heading",{name:"Публикация в каталоге",exact:true});
    const media=page.getByTestId("performer-publication-evidence-form").getByLabel("Медиа URL");
    await expect(cta).toBeVisible();
    await expect(heading).toBeHidden();
    await expect(media).toBeAttached();
    await expect(media).toBeHidden();
    const geometry=()=>heading.evaluate(el=>{
      const r=el.getBoundingClientRect(),hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
      return {top:r.top,bottom:r.bottom,hit:!!hit&&el.contains(hit),focused:document.activeElement===el,scrollY:window.scrollY};
    });
    if(activation==="keyboard"){await cta.focus();await page.keyboard.press("Enter");}
    else await cta.click();
    const immediateHeading=await geometry();
    // No waiting for a scroll settle or time delay before pressing Tab.
    await page.keyboard.press("Tab");
    console.log("PUBLICATION_IMMEDIATE_FOCUS "+JSON.stringify({activation,width,heading:immediateHeading,active:await page.evaluate(()=>({tag:document.activeElement?.tagName,name:document.activeElement?.getAttribute("name")}))}));
    await expect(media).toBeFocused();
    const mediaGeometry=()=>media.evaluate(el=>{
      const r=el.getBoundingClientRect(),hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
      return {top:r.top,bottom:r.bottom,hit:hit===el,visible:r.top>=0&&r.bottom<=innerHeight&&hit===el,scrollY:window.scrollY};
    });
    console.log("PUBLICATION_IMMEDIATE "+JSON.stringify({activation,width,heading:immediateHeading,media:await mediaGeometry()}));
    await expect.poll(async()=> (await mediaGeometry()).visible).toBe(true);
    expect(immediateHeading.focused).toBe(true);
    expect(immediateHeading.hit).toBe(true);
    console.log("PUBLICATION_IMMEDIATE_FINAL "+JSON.stringify({activation,width,media:await mediaGeometry()}));
    await expect(page.getByTestId("performer-publication-status")).toContainText("Публичная карточка выключена");
    expect(writes).toEqual([]);
    expect((await request.get(profileUrl)).status()).toBe(404);
  });
}
