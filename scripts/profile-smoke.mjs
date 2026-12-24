// Run after bun run build:web. Serve the build at its production origin via
// Playwright routing, with a synthetic public profile and no live account.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve, sep } from "node:path";
import { chromium } from "playwright-core";

const output = ".tmp/profile";
mkdirSync(output, {recursive:true});
const origin = "https://share.omnisynth.music";
const api = "https://api.heyditto.ai/app-artifacts/v1";
const browser = await chromium.launch({executablePath:process.env.CHROME_PATH});
try {
  const ctx = await browser.newContext({ permissions:["clipboard-read","clipboard-write"] });
  const errors = [];
  const page = await ctx.newPage();
  page.on("pageerror", error => errors.push(error.message));
  const project = {version:3,bpm:124,tracks:[],sections:[],arrangement:[],strudel:{code:"",selected:false}};
  const links = ["one","two","bad"].map(id=>({title:id,url:origin+"/project/@studio/example/"+id}));
  await page.route("**/*",async route=>{
    const u = new URL(route.request().url());
    if (u.origin === origin && /^\/@\w+$/.test(u.pathname)) return route.fulfill({path:"dist-web/index.html"});
    if (u.origin === origin && u.pathname.startsWith("/workstation/")) {
      const file = resolve("dist-web",u.pathname.slice(13));
      if (file.startsWith(resolve("dist-web")+sep)) return route.fulfill({path:file});
    }
    const headers = {"access-control-allow-origin":origin};
    if (u.href.startsWith(api+"/profiles/")) {
      const handle = u.pathname.split("/").at(-1);
      if (handle === "missing") return route.fulfill({status:404,headers});
      return route.fulfill({headers,json:{handle,bio:"Late nights and live hardware in Toronto.",links:handle==="studio"?links:[]}});
    }
    if (u.href.startsWith(api+"/shares/")) {
      const id = u.pathname.split("/").at(-1);
      return route.fulfill({headers,json:{handle:id==="bad"?"other":"studio",clientId:"omnisynth-15ab81",
        title:id==="one"?"Night Relay":"Last Train East",format:"music.omnisynth.project",data:project}});
    }
    return route.abort();
  });
  page.setDefaultTimeout(8000);
  for (const [width,height] of [[1200,820],[390,844]]) {
    await page.setViewportSize({width,height});
    await page.goto(origin+"/@studio");
    await page.getByText("Night Relay").waitFor();
    assert.equal(await page.locator(".artist-track").count(),2);
    assert.equal(await page.locator(".artist-track").first().getAttribute("href"),origin+"/project/@studio/night-relay/one");
    assert.ok(await page.locator("main").evaluate(el=>el.scrollWidth<=el.clientWidth));
    await page.screenshot({path:output+"/"+width+".png"});
    await page.getByRole("button",{name:"Share profile"}).click();
    await page.getByText("Link copied").waitFor();
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),origin+"/@studio");
  }
  await page.goto(origin+"/@empty");
  await page.getByText("No featured projects yet.").waitFor();
  await page.goto(origin+"/@missing");
  await page.getByText("Producer not found").waitFor();
  assert.deepEqual(errors,[]);
  console.log("Profile checks passed at 1200 and 390px");
} finally { await browser.close(); }
