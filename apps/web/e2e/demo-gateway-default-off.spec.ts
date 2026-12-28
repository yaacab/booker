import { expect,test } from "@playwright/test";
import { API_BASE } from "./helpers";

test("retired demo routes stay off even if obsolete settings survive",async({page,request,baseURL})=>{
 expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
 const flags = process.env.BOOKER_RETIRED_GATEWAY_MISCONFIG_PROOF === "1" ? ["1"] : [undefined,"0"];
 expect(flags).toContain(process.env.BOOKER_DEMO_GATEWAY);
 expect(flags).toContain(process.env.NEXT_PUBLIC_DEMO_CABINETS);
 expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
 expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
 const post=await request.post(baseURL!+"/dev/session",{data:{role:"customer"}});
 expect(post.status()).toBe(404);
 expect((await post.body()).byteLength).toBe(0);
 const get=await request.get(baseURL!+"/development-api/health");
 expect(get.status()).toBe(404);
 expect((await get.body()).byteLength).toBe(0);
 const proxyPost=await request.post(baseURL!+"/development-api/auth/login",{data:{}});
 expect(proxyPost.status()).toBe(404);
 expect((await proxyPost.body()).byteLength).toBe(0);
 for(const method of ["PUT","PATCH","DELETE"]){
   const retired=await request.fetch(baseURL!+"/development-api/health",{method,data:{}});
   expect(retired.status()).toBe(404);
   expect((await retired.body()).byteLength).toBe(0);
 }
 const response=await page.goto("/dev/cabinets");
 expect([200,404]).toContain(response?.status()); // Next streamed loading boundary is allowed.
 await expect(page.getByRole("heading",{name:"Страница не найдена"})).toBeVisible({timeout:15000});
 await expect(page.locator(".demo-cabinets-page")).toHaveCount(0);
 await expect(page.getByText("Логин и пароль для проверки",{exact:true})).toHaveCount(0);
 await page.goto("/login");
 await expect(page.getByRole("link",{name:/Тестовые кабинеты/})).toHaveCount(0);
 await expect(page.locator('a[href="/dev/cabinets"]')).toHaveCount(0);
});
