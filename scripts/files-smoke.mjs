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
    let state = "idle";
    window.omnisynth = {artifacts:async ({action})=>{
      if(action==="begin") state="waiting";
      if(action==="logout") state="idle";
      if(action==="status") return state==="connected";
      if(action==="progress") return state;
      if(action==="edition") return {handle:"artist",title:"Night Relay"};
      if(action==="handle") return "artist";
      if(action==="list") return ["one","two","three"].map((id,i)=>({
        title:"Night Relay",id,format:"project",shareId:i<2?id:undefined,
      }));
    }};
    window.complete=()=>state="connected";
    render(Files,document.getElementById("root"));
    `; },
  }], server:{host:"127.0.0.1",port:0},
});
await server.listen();
const browser = await chromium.launch({executablePath:process.env.CHROME_PATH}).catch(async error => { await server.close(); throw error; });
try {
  const page = await browser.newPage({viewport:{width:980,height:640}});
  page.on("pageerror", error => console.error(error.message));
  await page.route("**/files-fixture", route => route.fulfill({contentType:"text/html",body:'<div id="root"></div><script type="module" src="/files-entry.js"></script>'}));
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
  assert.equal(await page.getByRole("button",{name:"Revoke"}).count(),2);
  assert.equal(await page.locator(".entry").count(),3);
  assert.ok(await page.locator("dialog").evaluate(d=>d.scrollWidth <= d.clientWidth));
  const box = await page.locator("dialog").boundingBox();
  assert.ok(Math.abs(box.x * 2 + box.width - 980) < 2);
  assert.ok(Math.abs(box.y * 2 + box.height - 640) < 2);
  await page.getByRole("button",{name:"Link", exact:true}).first().click();
  const field = page.getByLabel("Share link",{exact:true});
  await field.waitFor();
  assert.ok(await field.evaluate(input=>document.activeElement === input && input.selectionEnd === input.value.length));
  await button("Sign out of Files").click();
  await button("Sign in with Ditto").waitFor();
  console.log("PASS browser return, cancel, version grouping, linked vs private copies and logout");
} finally {
  await browser.close();
  await server.close();
}
