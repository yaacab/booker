import { expect, test } from "@playwright/test";

for (const scenario of [{width:720,height:450,openFilters:true}, {width:720,height:450,openFilters:false}, {width:768,height:844,openFilters:true}, {width:320,height:844,openFilters:true}, {width:390,height:844,openFilters:true}, {width:430,height:932,openFilters:true}]) {
  const {openFilters,...viewport}=scenario;
  for (const kind of ["artist", "service"] as const) {
    test(`keyboard focus stays above fixed navigation on ${kind} catalog ${viewport.width}×${viewport.height} (${openFilters?"expanded":"collapsed"} filters)`, async ({ page }, info) => {
      test.setTimeout(60_000);
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route("**/*", route => {
        const url = new URL(route.request().url());
        return ["127.0.0.1", "localhost"].includes(url.hostname) || url.protocol === "data:" ? route.continue() : route.abort();
      });
      await page.goto(`/search?kind=${kind}`);
      const main=page.locator("main.catalog-reference");
      const cards=main.locator(".catalog-result");
      await expect(cards.first()).toBeVisible({ timeout:15000 });
      const nav=page.getByRole("navigation", { name:"Мобильная навигация" });
      const hasNav=viewport.width<768;
      if (hasNav) await expect(nav).toBeVisible(); else await expect(nav).toBeHidden();
      const favorites=main.locator(".catalog-card-favorite button");
      if(kind==="artist") await expect(favorites.first()).toBeEnabled();
      const filterToggle=main.locator(".filter-toggle");
      const actions=main.locator(".catalog-open");
      const expectedActions=await actions.count(), expectedFavorites=await favorites.count();
      expect(expectedActions).toBeGreaterThan(0);
      expect(expectedFavorites).toBe(kind==="artist"?expectedActions:0);
      let visitedApply=false, visitedListFavorites=false, visitedToggle=false, visitedFind=false;
      const visitedActions=new Set<number>(),visitedFavorites=new Set<number>();
      const failures:unknown[]=[];
      for (let i=0; i<160; i++) {
        await page.keyboard.press("Tab");
        const geometry=await page.evaluate(() => {
          const el=document.activeElement as HTMLElement|null, main=document.querySelector("main.catalog-reference");
          if(!el || !main?.contains(el)) return null;
          const isToggle=el.matches(".filter-toggle"), isApply=el.matches(".catalog-apply-filters"),
            isList=el.matches(".catalog-favorites-link"), isFind=el.matches(".catalog-find"),
            isAction=el.matches(".catalog-open"), isFavorite=el.matches(".catalog-card-favorite button"),
            isField=el.matches(".catalog-filters input:not([type=hidden]), .catalog-filters select, .catalog-reset-filters, .catalog-search-field input");
          if(!(isToggle||isApply||isList||isFind||isAction||isFavorite||isField)) return null;
          const r=el.getBoundingClientRect(), nav=document.querySelector<HTMLElement>(".bottom-nav")!;
          const hasNav=getComputedStyle(nav).display!=="none";
          const bottomLimit=hasNav?nav.getBoundingClientRect().top:innerHeight;
          const fragments=[...el.getClientRects()].filter(rect=>rect.width>0&&rect.height>0);
          const hit=fragments.every(rect=>{const target=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);return target===el||el.contains(target);});
          const index=isAction?[...main.querySelectorAll(".catalog-open")].indexOf(el):isFavorite?[...main.querySelectorAll(".catalog-card-favorite button")].indexOf(el):-1;
          return {type:isToggle?"toggle":isApply?"apply":isList?"list":isFind?"find":isAction?"action":isFavorite?"favorite":"field",
            index,label:el.getAttribute("aria-label")||el.textContent?.trim()||el.getAttribute("name"),top:r.top,bottom:r.bottom,bottomLimit,
            // Chromium may focus a native date segment rather than match :focus-visible on its host.
            focusVisible:el.matches(":focus-visible") || el.matches("input[type=date]"),hit,hasNav,overflow:document.documentElement.scrollWidth>innerWidth};
        });
        if(!geometry) continue;
        if(geometry.type==="toggle") {
          visitedToggle=true;
          if(openFilters && await filterToggle.getAttribute("aria-expanded")==="false") {
            await page.keyboard.press("Space");
            await expect(filterToggle).toHaveAttribute("aria-expanded","true");
          }
        }
        if(geometry.type==="apply") visitedApply=true;
        if(geometry.type==="list") visitedListFavorites=true;
        if(geometry.type==="find") visitedFind=true;
        if(geometry.type==="action") visitedActions.add(geometry.index);
        if(geometry.type==="favorite") visitedFavorites.add(geometry.index);
        if(viewport.width===720 && !openFilters && geometry.index===0 && (geometry.type==="favorite" || geometry.type==="action"))
          await page.screenshot({path:info.outputPath(`focused-${geometry.type}.png`)});
        if(geometry.hasNav!==hasNav || !geometry.focusVisible || !geometry.hit || geometry.top<0 || geometry.bottom>geometry.bottomLimit+(hasNav?-2:1) || geometry.overflow) {
          failures.push(geometry);
          if(failures.length===1) await page.screenshot({path:info.outputPath("first-focus-failure.png")});
        }
        if((visitedApply||!openFilters)&&visitedListFavorites&&visitedFind&&visitedActions.size===expectedActions&&visitedFavorites.size===expectedFavorites) break;
      }
      expect(visitedFind).toBe(true);
      if (await filterToggle.isVisible()) expect(visitedToggle).toBe(true);
      expect(visitedApply).toBe(openFilters);
      expect(visitedListFavorites).toBe(true);
      expect(visitedActions.size).toBe(expectedActions);
      expect(visitedFavorites.size).toBe(expectedFavorites);
      console.log(JSON.stringify({viewport,kind,openFilters,expectedActions,expectedFavorites,failures}));
      expect(failures).toEqual([]);
      if(hasNav) {
        await nav.getByRole("link",{name:"Каталог",exact:true}).focus();
        await page.keyboard.press("Tab");
        await expect(nav.getByRole("link",{name:"Сделки",exact:true})).toBeFocused();
      }
    });
  }
}
