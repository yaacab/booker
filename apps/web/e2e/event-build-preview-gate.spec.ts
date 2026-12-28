import { expect,test } from "@playwright/test";
import { API_BASE } from "./helpers";

test("preview URL is gated off by default and ordinary M04 has no preview entry",async({page})=>{
 expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
 expect(process.env.BOOKER_EVENT_BUILD_PREVIEW_ENABLED).toBeUndefined();
 expect(process.env.NEXT_PUBLIC_BOOKER_EVENT_BUILD_PREVIEW_ENABLED).toBeUndefined();
 let posts=0;
 await page.route("https://**",route=>route.abort());
 await page.route(`${API_BASE}/event-build/preview`,route=>{if(route.request().method()==="POST")posts++;return route.abort();});
 const result=await page.goto("/events/new/preview");
 // Next's streamed loading boundary may have committed HTTP 200 before notFound.
 expect([200,404]).toContain(result?.status());
 await expect(page.getByRole("heading",{name:"Страница не найдена"})).toBeVisible({timeout:15000});
 await expect(page.locator('meta[name="robots"][content*="noindex"]').first()).toBeAttached();
 await expect(page.getByRole("heading",{name:"Предварительный подбор"})).toHaveCount(0);
 await expect(page.getByRole("button",{name:"Подобрать варианты"})).toHaveCount(0);
 await page.goto("/events/new");
 await expect(page.locator("#m4")).toBeVisible();
 await expect(page.getByRole("link",{name:/Предварительный подбор/})).toHaveCount(0);
 expect(posts).toBe(0);
});
