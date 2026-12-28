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
    import Publish from "/src/components/Publish.tsx";
    import {createSignal} from "solid-js";
    import {store} from "/src/stores/app.ts";
    import {LOOP, PROJECT} from "/shared/loops.ts";
    let state = "idle";
    let failOnce = true;
    const pages = new Map();
    window.omnisynth = {projects:{page:async id=>pages.get(id)??null,setPage:async(id,page)=>{pages.set(id,page);}},artifacts:async ({action})=>{
      if(action==="begin") state="waiting";
      if(action==="logout") state="idle";
      if(action==="status") return state==="connected";
      if(action==="progress" && state==="connected" && failOnce) {
        failOnce=false;
        throw Error("Temporary status failure");
      }
      if(action==="progress") return state;
      if(action==="publish") { window.publishes=(window.publishes??0)+1; return {handle:"artist",title:"Night Relay",shareId:"take"+window.publishes}; }
      if(action==="edition") return {handle:"artist",title:"Night Relay"};
      if(action==="handle") return "artist";
      if(action==="list") return ["one","two","three"].map((id,i)=>({
        title:"Night Relay",id,format:PROJECT,shareId:i<2?id:undefined,
      })).concat({title:"Night Relay",id:"four",format:LOOP,shareId:"loop"});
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
  // Publish signs in when needed, keeps the link while the song is unchanged and offers a new version after an edit.
  await button("Close").click();
  await page.evaluate(()=>window.openPublish());
  const publish = page.getByTestId("publish-send");
  await publish.click();
  await page.getByText("Approve OmniSynth in your browser").waitFor();
  assert.equal(await page.evaluate(()=>window.publishes), undefined);
  await page.evaluate(()=>window.complete());
  const published = page.getByLabel("Project link");
  await published.waitFor();
  assert.match(await published.inputValue(), /\/project\/@artist\/night-relay\/take1$/);
  assert.equal(await publish.count(), 0);
  await page.getByTestId("publish").getByRole("button",{name:"Close"}).click();
  await page.evaluate(()=>{ window.renameSong("Night Relay II"); window.openPublish(); });
  await page.getByText("You’ve changed this song").waitFor();
  assert.equal(await publish.innerText(), "Publish new version");
  await publish.click();
  await page.waitForFunction(()=>document.querySelector('[aria-label="Project link"]')?.value.endsWith("/take2"));
  assert.equal(await page.evaluate(()=>window.publishes), 2);
  console.log("PASS publish, republish, browser return, cancel, version grouping, linked vs private copies and logout");
} finally {
  await Promise.all([browser?.close(), server.close()]);
}
