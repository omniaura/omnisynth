// Exercise the actual desktop Files component with synthetic, in-memory IPC.
import { chromium } from "playwright-core";
import { createServer } from "vite";
import solid from "vite-plugin-solid";
import assert from "node:assert/strict";
const server = await createServer({
  configFile:false, plugins:[solid(), {
    name:"files-fixture",
    resolveId(id) { if(id==="/files-entry.js") return process.cwd()+id; },
    load(id) { if (id.endsWith("/files-entry.js")) return `
    import {render} from "solid-js/web";
    import "/src/App.css";
    import Files from "/src/components/DittoFiles.tsx";
    import {publishTool} from "/src/lib/projects.ts";
    import Publish from "/src/components/Publish.tsx";
    import {createSignal} from "solid-js";
    import {store} from "/src/stores/app.ts";
    import {LOOP, PROJECT} from "/shared/loops.ts";
    let state = "idle";
    let failOnce = true;
    const pages = new Map();
    // Ditto's published pages: an update keeps the id and counts up, a stale one is refused, a missing one is never made again.
    const server = window.server = new Map();
    window.publishTool=publishTool;
    window.forgetPages=()=>pages.clear();
    window.omnisynth = {projects:{page:async id=>pages.get(id)??null,setPage:async(id,page)=>{pages.set(id,page);},pageIds:async()=>[...pages.values()].map(page=>page.shareId)},artifacts:async ({action,title,update})=>{
      if(action==="begin") state="waiting";
      if(action==="logout") state="idle";
      if(action==="status") return state==="connected";
      if(action==="progress" && state==="connected" && failOnce) {
        failOnce=false;
        throw Error("Temporary status failure");
      }
      if(action==="progress") return state;
      if(action==="publish" && update) {
        const page=server.get(update.shareId);
        if(!page) return {kept:"gone"};
        if(update.revision!==undefined && update.revision!==page.revision) return {kept:"changed"};
        Object.assign(page,{title,revision:page.revision+1,updatedAt:"2026-05-01T10:00:00Z"});
        return {...page};
      }
      if(action==="publish") { window.publishes=(window.publishes??0)+1; const page={handle:"artist",format:PROJECT,title,id:"file"+window.publishes,shareId:"take"+window.publishes,revision:1}; server.set(page.shareId,page); return {...page}; }
      if(action==="edition") return {handle:"artist",title:"Night Relay"};
      if(action==="handle") return "artist";
      if(action==="list") return ["one","two","three"].map((id,i)=>({
        title:"Night Relay",id,format:PROJECT,shareId:i<2?id:undefined,
      })).concat({title:"Night Relay",id:"four",format:LOOP,shareId:"loop"},...server.values());
    }};
    window.complete=()=>state="connected";
    const [publishing, setPublishing] = createSignal(false);
    window.openPublish=()=>setPublishing(true);
    window.renameSong=(name)=>store.setSongName(name);
    render(()=>Publish({get open(){return publishing();},close:()=>setPublishing(false)}),document.getElementById("publish"));
    render(Files,document.getElementById("root"));
    `; },
  }], server:{host:"127.0.0.1",port:0},
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH});
  const page = await browser.newPage({viewport:{width:980,height:640}});
  page.on("pageerror", error => console.error(error.message));
  await page.route("**/files-fixture", route => route.fulfill({contentType:"text/html",body:'<div id="root"></div><div id="publish" class="projects"></div><script type="module" src="/files-entry.js"></script>'}));
  await page.goto(server.resolvedUrls.local[0]+"files-fixture");
  page.setDefaultTimeout(12000);
  const button = name => page.getByRole("button",{name,exact:true});
  await button("Ditto Files").click();
  await button("Sign in with Ditto").click();
  await button("Cancel").click();
  await button("Sign in with Ditto").click();
  await page.getByText("Finish in your browser").waitFor();
  await page.evaluate(()=>window.complete());
  await page.getByText("@artist").waitFor();
  assert.equal(await page.locator(".copies").count(),1);
  await page.getByText("3 copies · 2 shared").click();
  assert.equal(await page.getByRole("button",{name:"Revoke"}).count(),3);
  assert.equal(await page.locator(".entry").count(),4);
  assert.ok(await page.locator("dialog.ditto-files").evaluate(d=>d.scrollWidth <= d.clientWidth));
  const box = await page.locator("dialog.ditto-files").boundingBox();
  assert.ok(Math.abs(box.x * 2 + box.width - 980) < 2);
  assert.ok(Math.abs(box.y * 2 + box.height - 640) < 2);
  await page.getByRole("button",{name:"Link", exact:true}).first().click();
  const field = page.getByLabel("Share link",{exact:true});
  await field.waitFor();
  assert.ok(await field.evaluate(input=>document.activeElement === input && input.selectionEnd === input.value.length));
  assert.match(await field.inputValue(), /project\/@artist\/night-relay\/one$/);
  await page.getByRole("button",{name:"Link", exact:true}).last().click();
  await page.waitForFunction(()=>document.querySelector('[aria-label="Share link"]')?.value === "https://share.omnisynth.music/s/loop");
  await button("Sign out of Files").click();
  await button("Sign in with Ditto").waitFor();
  // Publish signs in when needed, and publishing again updates the same page.
  await button("Close").click();
  await page.evaluate(()=>{ window.renameSong("First Light"); window.openPublish(); });
  const publish = page.getByTestId("publish-send");
  await publish.click();
  await page.getByText("Approve OmniSynth in your browser").waitFor();
  assert.equal(await page.evaluate(()=>window.publishes), undefined);
  await page.evaluate(()=>window.complete());
  const published = page.getByLabel("Project link");
  await published.waitFor();
  assert.match(await published.inputValue(), /\/project\/@artist\/first-light\/take1$/);
  assert.equal(await publish.count(), 0);
  const link = await published.inputValue();
  const closePublish = () => page.getByTestId("publish").getByRole("button",{name:"Close"}).click();
  const reopen = async (change) => { await closePublish(); await page.evaluate(change); await page.evaluate(()=>window.openPublish()); };
  const pageAt = id => page.evaluate(id=>window.server.get(id), id);
  await reopen(()=>window.renameSong("Second Light"));
  await page.getByText("You’ve changed this song").waitFor();
  assert.equal(await publish.innerText(), "Update page");
  await publish.click();
  await page.getByText(/^(Updated\.|Link selected)/).waitFor();
  assert.equal(await published.inputValue(), link, "a new name keeps the link");
  assert.deepEqual([(await pageAt("take1")).title, (await pageAt("take1")).revision, await page.evaluate(()=>window.publishes)], ["Second Light", 2, 1]);

  // Updated from another computer in the meantime: nothing is replaced without asking.
  await reopen(()=>{ window.renameSong("Third Light"); window.server.get("take1").revision=7; });
  await publish.click();
  await page.getByText("updated from somewhere else").waitFor();
  assert.equal((await pageAt("take1")).title, "Second Light");
  await page.getByTestId("publish-replace").click();
  await page.waitForFunction(()=>window.server.get("take1").title==="Third Light");

  // Taken down: say so, and only make a new page on request.
  await reopen(()=>{ window.renameSong("Fourth Light"); window.server.delete("take1"); });
  await publish.click();
  await page.getByText("may have been taken down").waitFor();
  assert.equal(await page.evaluate(()=>window.publishes), 1);
  await page.getByTestId("publish-new").click();
  await page.waitForFunction(()=>document.querySelector('[aria-label="Project link"]')?.value.endsWith("/fourth-light/take2"));

  // Published before OmniSynth kept track of pages: ask which, and never choose silently.
  await reopen(()=>window.forgetPages());
  await publish.click();
  await page.getByText("already published a song with this title").waitFor();
  assert.equal(await page.locator(".publish-choices li").count(), 1, "only this title, and no loops");
  if (process.argv[2]) await page.screenshot({path:process.argv[2]});
  await page.getByRole("button",{name:"Update this page"}).click();
  await page.waitForFunction(()=>window.server.get("take2").revision===2);
  assert.equal(await page.evaluate(()=>window.publishes), 2);

  // The Producer and the CLI get the same choices as arguments.
  const tool = page => window.publishTool(page);
  const ask = (to) => page.evaluate(tool, to);
  const same = await page.evaluate(()=>{ window.renameSong("Fifth Light"); return window.publishTool(); });
  assert.match(same, /\/fourth-light\/take2$/);
  await page.evaluate(()=>{ window.server.get("take2").revision=9; });
  assert.match(await ask(), /^Error: .*somewhere else.*page:"take2"/);
  assert.equal(await ask("take2"), same);
  await page.evaluate(()=>window.forgetPages());
  assert.match(await ask(), /^Error: You already published[^]*\ntake2 https:/);
  assert.match(await ask("take9").catch(String), /isn’t one of this song’s/);
  await page.evaluate(()=>window.server.delete("take2"));
  assert.match(await ask("new"), /\/fifth-light\/take3$/);
  await page.evaluate(()=>window.server.delete("take3"));
  assert.match(await ask(), /^Error: .*taken down.*page:"new"/);
  console.log("PASS publish, update in place, conflict, removed page, older page, browser return, cancel, version grouping, linked vs private copies and logout");
} finally {
  await Promise.all([browser?.close(), server.close()]);
}
