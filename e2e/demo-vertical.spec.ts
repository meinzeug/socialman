import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const MP4_FIXTURE_BASE64 =
  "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";

async function expectNoSeriousAccessibilityViolations(
  page: Page,
): Promise<void> {
  const scan = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const violations = scan.violations.filter(
    (violation) =>
      violation.impact === "critical" || violation.impact === "serious",
  );
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
}

async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await expect(
    page.getByRole("heading", { name: "Bei Social MAN anmelden" }),
  ).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);
  await page.getByLabel("E-Mail-Adresse").fill("demo@socialman.local");
  await page.getByLabel("Passwort").fill("socialman-demo-only");
  await page.getByRole("button", { name: /Anmelden/u }).click();
  await expect(page).toHaveURL(/\/dashboard$/u);
  await expect(page.getByRole("heading", { name: /Guten Tag/u })).toBeVisible();
}

test("unknown routes use the accessible Social MAN recovery surface", async ({
  page,
}) => {
  const response = await page.goto("/this-route-does-not-exist");

  expect(response?.status()).toBe(404);
  await expect(
    page.getByRole("heading", { name: "Diese Ansicht existiert nicht." }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Dashboard öffnen" }),
  ).toHaveAttribute("href", "/dashboard");
  await expectNoSeriousAccessibilityViolations(page);
});

test("credential-free video flow publishes and queues a human reply", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));

  await login(page);
  await expectNoSeriousAccessibilityViolations(page);

  await page.keyboard.press("Control+K");
  await expect(
    page.getByRole("dialog", { name: "Globale Suche" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await page.goto("/create");
  await expect(
    page.getByRole("heading", { name: "Content erstellen" }),
  ).toBeVisible();
  const title = `Playwright vertical flow ${String(Date.now())}`;
  await page.getByLabel("Titel", { exact: true }).fill(title);
  await page
    .getByPlaceholder("Erzähle deine Geschichte …")
    .fill("Credential-free, capability-aware E2E publication.");
  await page.locator('input[type="file"][accept*="video/mp4"]').setInputFiles({
    name: "social-man-e2e.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.from(MP4_FIXTURE_BASE64, "base64"),
  });
  await page.getByRole("button", { name: "Hochladen", exact: true }).click();
  await expect(page.getByText(/Sicher geprüft/u)).toBeVisible({
    timeout: 90_000,
  });
  const targetAccount = page
    .locator(".account-picker label:not(.disabled)")
    .first();
  await targetAccount.click();
  await expect(targetAccount.locator('input[type="checkbox"]')).toBeChecked();
  await page.getByRole("button", { name: /Als Entwurf speichern/u }).click();

  await expect(page).toHaveURL(/\/content$/u);
  const contentRow = page
    .locator("article.content-row")
    .filter({ hasText: title });
  await expect(contentRow).toBeVisible();
  const publishingResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/api\/v1\/workspaces\/[^/]+\/content\/[^/]+\/publish$/u.test(
        new URL(response.url()).pathname,
      ),
  );
  await contentRow.getByRole("button", { name: "Publish" }).click();
  const publishingResponse = await publishingResponsePromise;
  expect(publishingResponse.ok()).toBe(true);
  const publishingBody = (await publishingResponse.json()) as {
    readonly data: { readonly id: string };
  };
  const job = page
    .locator("article.publishing-job-card")
    .filter({ hasText: `Job ${publishingBody.data.id.slice(0, 8)}` });
  await expect(job).toBeVisible();
  await expect(job.getByText("PUBLISHED", { exact: true })).toBeVisible({
    timeout: 30_000,
  });

  await page.goto("/inbox");
  await expect(
    page.getByRole("heading", { name: "Unified Inbox" }),
  ).toBeVisible();
  await expect(page.locator(".comment-body")).toBeVisible();
  const reply = `Human confirmed E2E reply ${String(Date.now())}`;
  await page.getByLabel("Antwort", { exact: true }).fill(reply);
  const moderationResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/api\/v1\/workspaces\/[^/]+\/comments\/[^/]+\/moderation$/u.test(
        new URL(response.url()).pathname,
      ),
  );
  await page.getByRole("button", { name: "Antworten" }).click();
  const moderationResponse = await moderationResponsePromise;
  expect(moderationResponse.ok()).toBe(true);
  await expect(page.locator(".success-banner")).toContainText(
    "Antwort wurde geprüft",
  );

  expect(browserErrors).toEqual([]);
});

test("workspace shell remains usable at a narrow desktop viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await login(page);
  for (const path of [
    "/dashboard",
    "/content",
    "/calendar",
    "/inbox",
    "/moderation",
    "/accounts",
    "/analytics",
    "/ai",
    "/automations",
    "/settings",
    "/system",
  ]) {
    await page.goto(path);
    await expect(page.locator("main")).toBeVisible();
    const hasHorizontalOverflow = await page.evaluate<boolean>(
      "document.documentElement.scrollWidth > window.innerWidth + 1",
    );
    expect(hasHorizontalOverflow, `${path} overflows horizontally`).toBe(false);
  }
});
