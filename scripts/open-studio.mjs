/** New profiles open on the simple view; most QA drives the full studio. */
export async function openStudio(page) {
  await page.getByTestId("app").waitFor();
  const studio = page.getByTestId("mode-studio");
  if (await studio.isVisible()) await studio.click();
  await page.getByTestId("transport").waitFor();
}
