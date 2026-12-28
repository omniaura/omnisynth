/** New profiles open on the simple view; most QA drives the full studio. */
export async function openStudio(page) {
  await page.getByTestId("app").waitFor();
  const studio = page.getByTestId("mode-studio");
  if (await studio.isVisible()) await studio.click();
  await page.getByTestId("transport").waitFor();
}

/** Open a studio menu ("project-menu", "song-setup" or "more-menu"); choosing an item closes it. */
export async function openMenu(page, id) {
  const trigger = page.getByTestId(id);
  const panel = trigger.locator("xpath=following-sibling::*[1]");
  if (!(await panel.isVisible())) await trigger.click();
  await panel.waitFor();
}

/** Switch between the Tone DAW and Strudel the way a person does. */
export async function chooseEngine(page, engine) {
  await openMenu(page, "song-setup");
  await page.getByTestId("music-engine").selectOption(engine);
  await page.keyboard.press("Escape");
}

/** The loaded frame whose address contains `path`, or undefined if it has not appeared in time. */
export async function findFrame(page, path, timeout = 15000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const found = page.frames().find((frame) => frame.url().includes(path));
    if (found || Date.now() > deadline) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
