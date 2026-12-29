/** Let tests of the working desktop explicitly skip first-run onboarding.
 * Never pass a personal profile; the welcome-tour harness exercises the tour itself.
 */
export async function openTestDesktop(page) {
  await page.waitForSelector('.welcome-tour, [data-fonts-ready="true"]');
  const tour = page.locator(".welcome-tour");
  if (await tour.count()) {
    await tour.getByRole("button", { name: "Skip tour", exact: false }).click();
  }
  await page.waitForSelector('[data-fonts-ready="true"]');
}
