import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

// Only the authoritative server title is tested here. Client/streaming title
// ownership and the rare hydration failure remain independent open work.
test("artist server metadata has one brand suffix for public and missing profiles", async ({request,baseURL}) => {
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  const catalog=await request.get(`${API_BASE}/catalog/search?city=Москва`);
  expect(catalog.status()).toBe(200);
  const {items}=await catalog.json() as {items:{id:string;name:string}[]};
  const artist=items.find(a=>a.name==="DJ Nova"); expect(artist).toBeTruthy();
  const missing="00000000-0000-4000-8000-000000000000";
  expect((await request.get(`${API_BASE}/artists/${missing}`)).status()).toBe(404);
  expect((await request.get(`${API_BASE}/artists/${artist!.id}`)).status()).toBe(200);
  for(const [id,title] of [[artist!.id,"DJ Nova · Букер"],[missing,"Артист · Букер"]]){
    const result=await request.get(`${baseURL}/artists/${id}`,{headers:{"User-Agent":"Googlebot"}});
    expect(result.status()).toBe(200);
    const html=await result.text();
    const titles=Array.from(html.matchAll(/<title>([^<]*)<\/title>/g), m=>m[1]);
    expect(titles).toEqual([title]);
  }
});
