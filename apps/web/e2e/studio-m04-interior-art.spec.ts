import {expect, test} from "@playwright/test";
import {API_BASE, register, postJson, injectSession} from "./helpers";

for (const width of [390, 1440]) {
  test(`M04 approved format interior art renders on ${width}px`, async ({browser,request,baseURL}, info) => {
    expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
    expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
    expect([new URL(API_BASE).hostname,new URL(baseURL!).hostname]).toEqual(["127.0.0.1","127.0.0.1"]);
    const user=await register(request,`m04-interior-${width}-${Date.now()}@booker.test`,"M04 approved art");
    const org=await postJson<{id:string}>(request,"/orgs",user.token,{name:"M04 approved art",kind:"customer"});
    const origin=new URL(baseURL!).origin, apiOrigin=new URL(API_BASE).origin;
    const context=await browser.newContext({baseURL,viewport:{width,height:width===390?844:900},hasTouch:true,
      reducedMotion:width===390?"reduce":"no-preference",serviceWorkers:"block",
      proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    try {
      await context.route(/^https?:\/\//,route=>{
        const url=new URL(route.request().url());
        if(url.origin===apiOrigin||url.origin===origin)return route.continue();
        return route.abort();
      });
      const page=await context.newPage();
      await injectSession(page,user.token,org.id);
      await page.goto("/events/new#eventFormat");
      const rail=page.locator("#m4 .m4-car"), selected=rail.locator(".m4-card.is-center");
      await expect(selected).toBeVisible();
      await expect(selected.locator(".m4-card-img")).toHaveCSS("background-image",/format-private\.webp/);
      await page.screenshot({path:info.outputPath(`m04-private-interior-${width}.png`)});
      await rail.focus();
      await page.keyboard.press("ArrowRight");
      await expect(rail.locator(".m4-card.is-center .m4-card-img")).toHaveCSS("background-image",/format-wedding\.webp/);
      await rail.locator(".m4-card.is-center").click();
      const filledFormat=page.locator('#m4 .m4-pc[data-m04-piece="format"][aria-label="Формат: Свадьба — изменить"]').last();
      await expect(filledFormat).toBeVisible();
      await expect(filledFormat.locator(".m4-face image")).toHaveAttribute("href",/format-wedding\.webp/);
      await page.screenshot({path:info.outputPath(`m04-wedding-piece-${width}.png`)});
      expect(await page.locator("#m4 .m4-card-img").evaluateAll(nodes=>nodes.every(node=>new URL(getComputedStyle(node).backgroundImage.slice(5,-2),location.href).origin===location.origin))).toBe(true);
    } finally { await context.close(); }
  });
}
