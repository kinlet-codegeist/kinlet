import { expect, test } from "@playwright/test";

const forge = "http://127.0.0.1:15176";
const proposal = "#/jira?view=workspace&record=proposal&id=proposal";
const repair = "#/jira?view=workspace&record=branch&id=repair";
async function calls(page: import("@playwright/test").Page) {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          kinletFixtureCalls: Array<{
            action: string;
            payload: Record<string, unknown>;
          }>;
        }
      ).kinletFixtureCalls,
  );
}

test("onboarding enables tracking and only shows observed coverage after the first scan", async ({
  page,
}) => {
  await page.goto(forge + "/?fixture=empty#/jira");
  await expect(
    page.getByRole("heading", { name: "Keep the agent edits that still hold." }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Try the 2-minute example" }))
    .toHaveAttribute("href", "#/jira?example=guided");
  await expect(page.locator(".kx-onboarding-steps li")).toHaveText([
    "Agent proposes edits", "Each edit quotes a requirement", "Changed requirement → edit held", "You approve the rest",
  ]);
  const example = page.getByRole("figure", { name: "Example: one rule changed" });
  await expect(example.getByRole("listitem").filter({ hasText: "Title" })).toContainText("On hold");
  await expect(example.getByRole("listitem").filter({ hasText: "Description" })).toContainText("Ready for review");
  await expect(page.getByRole("heading", { name: "Review queue" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Recent activity" })).toHaveCount(0);
  expect((await calls(page)).filter(({ action }) => action === "checkpointHistory")).toHaveLength(0);

  await page.getByRole("button", { name: "Turn on tracking for NOVA" }).click();
  await expect(
    page.getByText("Saving the first versions", { exact: false }),
  ).toBeVisible();
  const status = page.locator(".kx-overview-tracking");
  await expect(status).not.toContainText("Tracking 5 Jira tasks");
  await expect(status).toContainText("Tracking 5 Jira tasks and 3 Confluence pages", { timeout: 12000 });
  await expect(status).toContainText("checked");
  expect(
    (await calls(page)).filter((entry) => entry.action === "enableTracking"),
  ).toHaveLength(1);
});

test("read-only members see tracking guidance instead of an enable action", async ({
  page,
}) => {
  await page.goto(forge + "/?fixture=member#/jira");
  await expect(
    page.getByText("Ask a project or Jira admin to turn on tracking."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Turn on tracking" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "Project navigation" })
      .getByRole("link", { name: "Reviews", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await expect(page.getByText("A project or Jira admin can change these settings.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn on tracking" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Tasks and pages", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Review rules" })).toHaveCount(0);
  const sessions = page.locator(".kx-setting-row").filter({ hasText: "Keep attached agent sessions" });
  await expect(sessions.getByText("Until removed", { exact: true })).toBeVisible();
  await expect(sessions.getByRole("combobox")).toHaveCount(0);
  await page.goto(forge + "/?fixture=member#/jira?view=classic");
  await expect(page.getByRole("heading", { name: "Review rules" })).toBeVisible();
  const template = page.getByRole("combobox", { name: "Template", exact: true });
  await expect(template.locator("option")).not.toHaveCount(1);
  await template.selectOption({ index: 1 });
  await expect(page.getByLabel("Starting instructions")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save template" })).toHaveCount(0);
  await page.getByRole("link", { name: "History", exact: true }).click();
  await expect(page.getByText("A project or Jira admin can save snapshots.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save snapshot" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
});

test("History filters uniform rows, compares versions, and prepares an agent request from a project version", async ({ page }) => {
  await page.goto(forge + "/#/jira?view=history");
  const content = page.locator("#kinlet-content");
  const rows = content.locator(".kx-history-row");
  const show = content.getByRole("combobox", { name: "Show", exact: true });
  await expect(show.locator("option")).toHaveText(["Everything", "Whole project", "Single tasks and pages", "Snapshots"]);
  await expect(rows).toHaveCount(4);
  await show.selectOption("milestone");
  await expect(rows).toHaveCount(1);
  await expect(rows.getByText("Checkout sign-off", { exact: true })).toBeVisible();
  await expect(rows.getByRole("link", { name: /View snapshot/ })).toHaveAttribute("href", /id=launch-milestone$/);

  await show.selectOption("version");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Whole project");
  await expect(rows.first()).toContainText("2 tasks and pages");
  const openVersion = rows.first().getByRole("link", { name: /^View this version/ });
  await openVersion.focus();
  await expect(openVersion).toHaveCSS("opacity", "1");

  await show.selectOption("change");
  await expect(rows).toHaveCount(1);
  await expect(rows.getByText("NOVA-6 · Test payment failures", { exact: true })).toBeVisible();
  await rows.getByRole("link", { name: /^Compare/ }).click();
  await expect.poll(async () => (await calls(page)).find(({ action, payload }) =>
    action === "compare" && payload.baseId === "auto",
  )).toMatchObject({ payload: { source: { kind: "jira", id: "10411" } } });
  await page.getByRole("button", { name: "View project at this time" }).click();
  await expect(page).toHaveURL(/record=checkpoint&id=recorded-nova$/);
  await page.getByLabel("Compare with").selectOption("older-nova");
  await expect(page.getByRole("heading", { name: "Changes across the project" })).toBeVisible();
  await expect(page.getByText("1 changed", { exact: false })).toBeVisible();
  await expect(page.getByText(/1 Jira task · 1 Confluence page · as saved on/)).toBeVisible();
  await page.getByLabel("Task or page").selectOption("confluence:3866949");
  await expect(page.locator(".kx-version-changes del")).toHaveText("Shoppers must sign in before checkout.");
  await expect(page.locator(".kx-version-changes ins")).toHaveText("Shoppers may check out as guests.");
  await expect(page.getByLabel("Task or page")).not.toContainText("3866949");
  await expect(page.getByText("Show both", { exact: true })).toHaveCount(1);
  await expect(page.getByText("Show both saved texts", { exact: true })).toHaveCount(0);
  const handoff = content.getByRole("link", { name: "Give this version to an agent", exact: true });
  await expect(content.locator(".button-primary:visible")).toHaveCount(1);
  await handoff.click();
  const taskDialog = page.getByRole("dialog", { name: "Give this version to an agent" });
  await expect(taskDialog.getByText("As saved on Nov 26, 8:16 PM")).toBeVisible();
  await taskDialog.getByLabel("What should the agent do?").fill("Review guest checkout");
  await taskDialog.getByRole("button", { name: "Copy agent instructions" }).click();
  await expect.poll(async () => (await calls(page)).filter(({ action }) => action === "createBranch").at(-1))
    .toMatchObject({ payload: { checkpointId: "recorded-nova", name: "Review guest checkout" } });
});

for (const handoff of [
  {
    id: "auto",
    names: ["NOVA-6 · Test payment failures"],
    text: "Review NOVA-6 against its linked requirements and propose any needed edits.",
  },
  {
    id: "auto-page",
    names: ["Nova Commerce — Product Requirements"],
    text: "Review the tasks that link to Nova Commerce — Product Requirements and propose edits that follow its current wording.",
  },
  {
    id: "recorded-nova",
    names: ["NOVA-6 · Test payment failures", "Nova Commerce — Product Requirements", "NOVA-41 · Extra task 1", "NOVA-42 · Extra task 2", "NOVA-43 · Extra task 3"],
    text: "Review these tasks against their linked requirements and propose any needed edits.",
  },
]) {
  test(`version handoff suggests an editable task for ${handoff.id}`, async ({ page }) => {
    const fixture = handoff.id === "recorded-nova" ? "?fixture=long-agent-version" : "";
    await page.goto(forge + "/" + fixture + "#/jira?view=workspace&record=checkpoint&id=" + handoff.id);
    await page.getByRole("link", { name: "Give this version to an agent" }).click();
    const dialog = page.getByRole("dialog", { name: "Give this version to an agent" });
    await expect(dialog.getByText("As saved on Nov 26, 8:16 PM")).toBeVisible();
    await expect(dialog.getByRole("listitem")).toHaveText(handoff.names);
    await expect(dialog.getByText("+1 more", { exact: true })).toHaveCount(fixture ? 1 : 0);
    const objective = dialog.getByRole("textbox", { name: "What should the agent do?" });
    await expect(objective).toHaveValue(handoff.text);
    await expect(objective).toBeFocused();
    expect(await objective.evaluate((field: HTMLTextAreaElement) =>
      [field.selectionStart, field.selectionEnd])).toEqual([0, handoff.text.length]);
    await page.keyboard.insertText("Check the checkout requirements.");
    await expect(objective).toHaveValue("Check the checkout requirements.");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Ask an agent" }).click();
    await expect(page.getByRole("dialog", { name: "Ask an agent" }).getByRole("textbox")).toHaveValue("");
  });
}

test("Save snapshot prefills, adds and removes named sources before saving", async ({ page }) => {
  await page.goto(forge + "/#/jira?view=history");
  await page.getByRole("button", { name: "Save snapshot" }).click();
  const dialog = page.getByRole("dialog", { name: "Save snapshot" });
  const chips = dialog.getByRole("list", { name: "Included tasks and pages" });
  await expect(chips.getByRole("listitem")).toHaveText([
    "NOVA-6 · Test payment failures", "Nova Commerce — Product Requirements",
  ]);
  await expect(dialog.getByRole("textbox", { name: "Snapshot name" })).toBeFocused();
  await dialog.getByRole("button", { name: "Add task or page" }).click();
  const search = dialog.getByRole("searchbox", { name: "Find tasks and pages" });
  await search.fill("guest");
  await dialog.getByRole("button", { name: "Add NOVA-7 · Check guest checkout" }).click();
  await chips.getByRole("button", { name: "Remove NOVA-6 · Test payment failures" }).click();
  await expect(chips.getByRole("listitem")).toHaveText([
    "Nova Commerce — Product Requirements", "NOVA-7 · Check guest checkout",
  ]);
  await expectJudgeCopy(dialog);
  await dialog.getByRole("textbox", { name: "Snapshot name" }).fill("Before guest checkout launch");
  await dialog.getByRole("button", { name: "Save snapshot" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("“Before guest checkout launch” is saved. You'll find your snapshots in this list.")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Show", exact: true })).toHaveValue("milestone");
  const rows = page.locator(".kx-history-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Before guest checkout launch");
  await expect(rows.first()).toContainText("Saved by you");
  await page.getByRole("button", { name: "Show all history" }).click();
  await expect(rows).toHaveCount(5);
  await expect(page.getByText("is saved.", { exact: false })).toHaveCount(0);
  expect((await calls(page)).filter(({ action }) => ["saveScope", "capture"].includes(action)))
    .toEqual([
      { action: "saveScope", payload: { issues: ["10412"], pages: ["3866949"], revision: 1 } },
      { action: "capture", payload: { name: "Before guest checkout launch", scopeRevision: 2, requestId: expect.any(String) } },
    ]);
});

test("History search only filters saved versions", async ({ page }) => {
  await page.goto(forge + "/#/jira?view=history");
  const content = page.locator("#kinlet-content");
  const search = content.getByRole("searchbox", { name: "Search history" });
  await search.fill("Whole project");
  await expect(content.locator(".kx-history-row")).toHaveCount(2);
  await search.fill("NOVA-6");
  await expect(content.locator(".kx-history-row")).toHaveCount(1);
  await expect(content.getByRole("checkbox")).toHaveCount(0);
  await expect(content.getByText("approval reason", { exact: false })).toHaveCount(0);
});

test("Overview explains which rule changes put edits on hold", async ({ page }) => {
  await page.goto(forge + "/?fixture=overview-attention#/jira");
  const card = page.locator(".kx-panel").filter({
    has: page.getByRole("heading", { name: "Changed requirements", exact: true }),
  });
  const rules = card.getByRole("listitem");
  await expect(rules).toHaveCount(3);
  await expect(rules.first().locator("dd")).toHaveText([
    "Shoppers must sign in before checkout.", "Shoppers may check out as guests.",
  ]);
  await expect(rules.last().locator("dd").last()).toHaveText("Removed");
  await expect(rules.last()).toContainText("NOVA-7 · Check guest checkout");
  // One suggestion opens directly. Edits from several open the list.
  await expect(rules.first().getByRole("link", { name: /^Review 1 edit/ })).toHaveAttribute("href", /record=proposal&id=proposal$/);
  await expect(rules.nth(1).getByRole("link", { name: /^Review 2 edits/ })).toHaveAttribute("href", /view=project-reviews$/);

  await expect(rules.nth(1)).toContainText("2 edits on hold");
  // The whole block is the link, and its arrow stays on the right for any page name.
  for (const width of [1280, 400]) {
    await page.setViewportSize({ width, height: 900 });
    const gaps = await rules.evaluateAll((items) => items.map((item) => {
      const link = item.querySelector("a")!.getBoundingClientRect();
      const arrow = item.querySelector("svg")!.getBoundingClientRect();
      return { fills: link.width === item.getBoundingClientRect().width, right: Math.round(link.right - arrow.right) };
    }));
    expect(gaps.every(({ fills, right }) => fills && right === gaps[0].right)).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(card.getByText("1–3 of 6")).toBeVisible();
  await expect(card.getByRole("button", { name: "Previous requirements" })).toBeDisabled();
  await card.getByRole("button", { name: "Next requirements" }).click();
  await expect(card.getByText("4–6 of 6")).toBeVisible();
  await expect(rules.last().locator("dd").last()).toHaveText("Removed or rewritten");
  await expect(card.getByRole("button", { name: "Next requirements" })).toBeDisabled();
  await card.getByRole("button", { name: "Previous requirements" }).click();
  await expect(card.getByText("1–3 of 6")).toBeVisible();

  await rules.first().locator(".kx-rule-after").click();
  await expect(page).toHaveURL(/record=proposal&id=proposal$/);

  // A short list has no page buttons, and a new project has no empty cards.
  await page.goto(forge + "/?fixture=who-changed#/jira");
  await expect(rules).toHaveCount(1);
  await expect(card.getByRole("navigation")).toHaveCount(0);
  await page.goto(forge + "/?fixture=empty-project#/jira");
  await expect(page.getByRole("heading", { name: "Start here" })).toBeVisible();
  await expect(page.locator(".kx-edits")).toHaveCount(0);
  await expect(card).toHaveCount(0);
});

test("edit and rule cards can be hidden and stay hidden", async ({ page }) => {
  await page.goto(forge + "/?fixture=overview-attention#/jira");
  await page.getByRole("button", { name: "Hide suggested edits" }).click();
  await expect(page.locator(".kx-edits-bar")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Show suggested edits" })).toBeFocused();
  await page.getByRole("button", { name: "Hide changed requirements" }).click();
  await expect(page.locator(".kx-rule")).toHaveCount(0);

  await page.reload();
  const show = page.getByRole("button", { name: "Show changed requirements" });
  await expect(show).toBeVisible();
  await expect(page.getByRole("heading", { name: "Suggested edits" })).toBeVisible();
  await expect(page.locator(".kx-edits-bar, .kx-rule")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Hide recent activity" })).toBeVisible();
  await show.click();
  await expect(page.locator(".kx-rule")).toHaveCount(3);
});

test("Recent activity can be hidden and stays hidden", async ({ page }) => {
  await page.goto(forge + "/?fixture=overview-attention#/jira");
  const panel = page.locator(".kx-panel").filter({
    has: page.getByRole("heading", { name: "Recent activity", exact: true }),
  });
  await expect(panel.locator(".kx-history-row").first()).toBeVisible();
  await panel.getByRole("button", { name: "Hide recent activity" }).click();
  await expect(panel.locator(".kx-history-row")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Show recent activity" })).toBeFocused();

  await page.reload();
  const show = panel.getByRole("button", { name: "Show recent activity" });
  await expect(show).toBeVisible();
  expect((await calls(page)).filter(({ action }) => action === "checkpointHistory")).toEqual([]);
  await show.click();
  await expect(panel.locator(".kx-history-row").first()).toBeVisible();
  await page.reload();
  await expect(panel.getByRole("button", { name: "Hide recent activity" })).toBeVisible();
});

test("History says who changed each task and page", async ({ page }) => {
  await page.goto(forge + "/?fixture=who-changed#/jira?view=history");
  const rows = page.locator(".kx-history-row");
  await expect(rows.locator(".kx-history-who")).toHaveText([
    "Everything Kinlet had saved at this time",
    "Codex suggested a new description, you approved it",
    "Ana Torres changed the title and priority",
    "Ana Torres edited this page",
    "An agent suggested a new title, Ana Torres approved it",
    "Ana Torres created this task",
    "Ana Torres changed the status on November 3, 2026",
    "Saved by you",
    "Everything Kinlet had saved at this time",
  ]);
  await expect(rows.filter({ hasText: "Checkout sign-off" })).toContainText("2 tasks and pages");
  // A change Jira can't explain keeps its plain row.
  await expect(rows.filter({ hasText: "NOVA-8" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "NOVA-8" }).locator(".kx-history-who")).toHaveCount(0);
  expect((await calls(page)).filter(({ action }) => action === "historyChanges")).toHaveLength(1);

  await page.goto("about:blank");
  await page.goto(forge + "/?fixture=names-unavailable#/jira?view=history");
  await expect(rows).toHaveCount(10);
  await expect(page.locator(".kx-history-who")).toHaveText(Array(2).fill("Everything Kinlet had saved at this time"));
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("published edits can be found by name or approval reason", async ({ page }) => {
  await page.goto(forge + "/?fixture=overview-attention#/jira?view=project-reviews");
  const content = page.locator("#kinlet-content");
  await content.getByRole("tab", { name: "Published", exact: true }).click();
  const search = content.getByRole("searchbox", { name: "Search by name or approval reason" });
  const row = content.getByRole("tabpanel").getByRole("listitem");
  await expect(row).toHaveCount(1);

  await search.fill("catalog");
  await expect(row).toHaveCount(1);
  await expect(row).not.toContainText("Approved because");
  await search.fill("price rule");
  await expect(row).toContainText("Completed catalog proposal");
  await expect(row).toContainText("Approved because: “Product signed off the new price rule.”");
  await search.fill("no such words");
  await expect(content.getByText("No matching reviews.")).toBeVisible();
  await search.fill("price rule");
  await row.getByRole("link").click();
  await expect(page).toHaveURL(/record=publication&id=closed-receipt$/);
  const queries = (await calls(page)).filter(({ action }) => action === "searchApprovals").map(({ payload }) => payload.query);
  expect(queries).toContain("price rule");
  // Typing is grouped: partial words are never sent.
  expect(queries).not.toContain("p");
});

test("held evidence is inline and the selected edit is approved, published and verified", async ({
  page,
}) => {
  await page.goto(forge + "/" + proposal);
  await expect(page.getByText("1 on hold", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Approve title", { exact: true })).toHaveCount(
    0,
  );
  const title = page.locator(".kx-review-field").filter({
    has: page.getByRole("heading", { name: "NOVA-6 · Title", exact: true }),
  });
  await expect(page.getByText("Suggested by Codex", { exact: true })).toBeVisible();
  await expect(title.locator(".kx-rule-before dd")).toHaveText(["Shoppers must sign in before checkout.", "v6"]);
  await expect(title.locator(".kx-rule-after dd")).toHaveText(["Shoppers may check out as guests.", "v7"]);
  // The fix comes after the reason for it.
  await expect(title.locator(":scope > :last-child")).toHaveText("Fix title");
  // The title already shows this change, so it's folded under the description.
  const other = page.locator(".kx-version-changes details");
  await expect(other.locator("summary")).toHaveText("1 other change on this page");
  await expect(other).toHaveJSProperty("open", false);
  await page.getByLabel("More proposal actions").click();
  await expect(page.getByRole("button", { name: "Check for changes" })).toBeVisible();
  await page.getByLabel("More proposal actions").click();
  await expect(title.getByText("The requirement it quotes changed in v7.")).toBeVisible();
  expect((await calls(page)).filter(({ action }) => action === "compare")).toHaveLength(1);

  const follow = page.getByRole("checkbox", { name: "Send back for a new proposal" });
  await expect(follow).toHaveCount(0);
  const menu = title.locator('summary[aria-label="More actions for NOVA-6 · Title"]');
  await menu.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(follow).toBeFocused();
  await follow.check();
  await expect(page.getByRole("button", { name: "Send back for a new proposal" })).toBeVisible();
  await follow.uncheck();
  await menu.click();

  const activity = page.locator("details").filter({ has: page.getByText("Activity", { exact: true }) });
  await expect(activity).toHaveJSProperty("open", false);
  const footer = page.locator(".kx-review-footer");
  await expect(footer).toHaveCSS("position", "sticky");
  await expect(footer.getByText("Select an edit to approve.")).toBeVisible();
  await expect(footer.getByText("0 of 1 edit selected. 1 on hold won't be published.")).toBeVisible();
  await expect(page.locator(".kx-review .button-primary")).toHaveCount(1);
  await page.getByRole("checkbox", { name: "Approve description" }).check();
  await expect(footer.getByText("1 of 1 edit selected. 1 on hold won't be published.")).toBeVisible();
  const approve = footer.getByRole("button", { name: "Approve and publish 1 edit", exact: true });
  await expect(approve).toBeDisabled();
  await footer.getByLabel("Why are you approving this?").fill("The original-order requirement still applies.");
  await approve.click();
  await expect(page.getByRole("heading", { name: "Published" })).toBeVisible();
  await expect(page).toHaveURL(/record=proposal&id=proposal$/);
  await expect(page.getByRole("button", { name: "Publish 1 edit to Jira" })).toHaveCount(0);
  await expect(page.getByText("NOVA-6 · Description", { exact: true })).toBeVisible();
  const heldAtApproval = page.getByText(
    "1 edit was on hold when you approved these edits.",
    { exact: true },
  );
  await expect(heldAtApproval).toBeVisible();
  const approval = (await calls(page)).find(
    (entry) => entry.action === "approve",
  );
  expect(approval?.payload.selection).toEqual([
    { id: "body", evidence: "body-evidence" },
  ]);
  const nativeLink = page
    .getByLabel("Verified records")
    .getByRole("link", { name: "Open in Jira" });
  await expect(nativeLink).toHaveAttribute("href", /\/browse\/NOVA-6$/);
  await expect(nativeLink).toHaveClass(/text-link/);
  await expect(page.getByText("NOVA-6 · Description", { exact: true })).toBeVisible();
  await expect(page.getByText("NOVA-6 description updated in Jira.", { exact: true })).toBeVisible();
  await expect(page.getByText("See it in Jira under Activity → History.")).toBeVisible();
  await nativeLink.focus();
  await page.keyboard.press("Enter");
  await expect
    .poll(async () =>
      (await calls(page)).find(({ action }) => action === "native.open"),
    )
    .toEqual({
      action: "native.open",
      payload: { path: "/browse/NOVA-6" },
    });
  await expect(page.getByRole("link", { name: "Open in Jira" })).toHaveCount(1);
  await expect(
    page.getByText(/A failed payment can be retried/),
  ).toBeVisible();
  await expect(heldAtApproval).toBeVisible();
  const returnToReview = page.getByRole("button", { name: "Return to review" });
  await expect(returnToReview).toHaveCount(1);
  await returnToReview.click();
  await page.getByRole("button", { name: "Fix title" }).click();
  await expect(
    page.getByRole("heading", { name: "Fix title · NOVA-6" }),
  ).toBeVisible();
  expect(
    (await calls(page)).filter(({ action }) => action === "publishNext"),
  ).toHaveLength(1);
});

test("held and conflicting edits never appear ready", async ({ page }) => {
  await page.goto(forge + "/?fixture=target-conflict" + proposal);
  const title = page
    .locator(".kx-review-field")
    .filter({ has: page.getByRole("heading", { name: "NOVA-6 · Title", exact: true }) });
  const description = page.locator(".kx-review-field").filter({
    has: page.getByRole("heading", { name: "NOVA-6 · Description", exact: true }),
  });
  await expect(title.getByText("On hold", { exact: true })).toBeVisible();
  await expect(
    description.getByText("Changed in Jira", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/ready for review/i)).toHaveCount(0);
  await expect(
    page.getByRole("checkbox", {
      name: "Approve anyway",
    }),
  ).toBeEnabled();
  for (const field of [title, description]) {
    await expect(field.locator(".kx-diff-after")).toHaveCSS(
      "background-color",
      process.env.KINLET_TEST_THEME === "dark" ? "rgb(40, 51, 67)" : "rgb(247, 248, 251)",
    );
  }
});

test("an exception below an unchanged quote appears without a click", async ({
  page,
}) => {
  await page.goto(forge + "/?fixture=retained-quote" + proposal);
  const description = page.locator(".kx-review-field").filter({
    has: page.getByRole("heading", { name: "NOVA-6 · Description", exact: true }),
  });
  const preview = description.locator(".kx-version-changes");
  await expect(preview.locator("summary")).toHaveText(/other changes? on this page/);
  const exception =
    "Exception: retrying a payment during a dispute must create a new order.";
  await expect(preview.locator(".kx-rule-after").filter({ hasText: exception })).toBeVisible();
  await expect(preview).not.toContainText("Every payment retry must reuse the original order.");
  await expect(description.getByText("Quote still matches v7")).toBeVisible();
  await expect(description.locator(".kx-evidence-current")).toHaveCount(0);
  const approve = description.getByRole("checkbox", { name: "Approve description" });
  await expect(approve).toBeEnabled();
  await description.getByRole("button", { name: "Compare page versions" }).click();
  await expect(description.getByText("Show both", { exact: true })).toBeVisible();
  await expect(description.locator(".plan-added ins").filter({ hasText: exception })).toBeVisible();
  const originalQuote = description.locator(".kx-evidence blockquote");
  await expect(originalQuote).toBeVisible();
  await expect(originalQuote).toContainText(
    "Every payment retry must reuse the original order.",
  );
  await expect(approve).toBeEnabled();
  expect(
    (await calls(page)).filter(({ action }) => action === "compare"),
  ).toHaveLength(1);
});

test("different quotes from one page share one comparison per review", async ({ page }) => {
  await page.goto(forge + "/?fixture=two-quotes" + proposal);
  await expect(page.getByText(/other changes? on this page/)).toHaveCount(2);
  await page.getByRole("checkbox", { name: "Approve description" }).first().check();
  expect((await calls(page)).filter(({ action }) => action === "compare")).toHaveLength(1);
});

test("a new project explains that an agent needs a task, then finds it", async ({ page }) => {
  await page.goto(forge + "/?fixture=empty-project#/jira");
  const content = page.locator("#kinlet-content");
  await expect(content.locator(".kx-overview-tracking")).toContainText("Tracking on");
  await expect(content.getByText("0 Jira tasks", { exact: false })).toHaveCount(0);
  const start = content.locator(".kx-panel").filter({
    has: page.getByRole("heading", { name: "Start here", exact: true }),
  });
  await expect(start.getByRole("listitem")).toHaveCount(3);
  await expect(start.getByRole("link")).toHaveText([
    "Connect an agent", "Ask an agent", "Try the 2-minute example", "practice with real Jira tasks",
  ]);
  await expect(content.getByRole("heading", { name: "Review queue" })).toHaveCount(0);
  await expect(content.getByText("Kinlet saves your tasks and pages here when they're new or change.")).toBeVisible();

  await page.evaluate(() => { location.hash = "/jira?view=agents&task=new"; });
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Your Jira project is empty")).toBeVisible();
  await expect(dialog.getByText("Agents suggest edits to tasks you already have in Jira. Add one there and check again, or start with the practice, which adds two for you.")).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Practice with real Jira tasks" })).toHaveAttribute("href", "#/jira?view=practice");
  const check = dialog.getByRole("button", { name: "Check Jira again" });
  await check.click();
  await expect(check).toBeEnabled();
  await expect(dialog.getByText("Your Jira project is empty")).toBeVisible();
  await check.click();
  await expect(dialog.getByLabel("What should the agent do?")).toBeVisible();
  expect((await calls(page)).filter(({ action }) => action === "retryTracking")).toHaveLength(2);
});

test("an edit without a quoted requirement asks the reviewer to check it", async ({ page }) => {
  await page.goto(forge + "/?fixture=no-quote" + proposal);
  const note = page.getByText("No requirement quoted. Check this edit yourself.");
  const description = page.locator(".kx-review-field").filter({
    has: page.getByRole("heading", { name: "NOVA-6 · Description", exact: true }),
  });
  await expect(description.filter({ has: note })).toBeVisible();
  await expect(note).toHaveCount(1);
  await expect(description.getByRole("checkbox", { name: "Approve description" })).toBeEnabled();

  await page.goto("about:blank");
  await page.goto(forge + "/?fixture=unchanged-evidence" + proposal);
  await expect(page.getByText("Quote still matches v7")).toBeVisible();
  await expect(note).toHaveCount(0);
});

test("a failed automatic comparison leaves approval and comparison available", async ({ page }) => {
  await page.goto(forge + "/?fixture=comparison-failed" + proposal);
  const evidence = page.locator(".kx-evidence").filter({ hasText: "Every payment retry" });
  await expect(evidence.getByText("The page changed. Compare versions before you approve.")).toBeVisible();
  await expect(evidence.getByRole("button", { name: "Compare page versions" })).toBeEnabled();
  await page.getByRole("checkbox", { name: "Approve description" }).check();
  expect((await calls(page)).filter(({ action }) => action === "compare")).toHaveLength(1);
});

test("fixing one field uses two steps and can hand off to a prefilled Codex task", async ({
  page,
}) => {
  await page.goto(forge + "/" + proposal);
  await page.getByRole("button", { name: "Fix title" }).click();
  const content = page.locator("#kinlet-content");
  await expect(content.getByRole("heading", { name: "Fix title · NOVA-6" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Project navigation" }).getByRole("link", { name: /^Reviews/ })).toHaveAttribute("aria-current", "page");
  await expect(content.getByRole("link", { name: "Back to review", exact: true })).toHaveAttribute(
    "href", proposal,
  );
  await expect(content.getByText("The rule this title was based on changed.", { exact: false })).toBeVisible();
  await expect(content.locator("legend")).toHaveText([
    /Pick the rule this title should follow/,
    /Write the new title/,
  ]);
  const replacement = content.getByRole("radio", { name: /Shoppers may check out as guests/ });
  await expect(replacement).toBeChecked();
  await expect(content.getByRole("radio")).toHaveCount(4);
  await expect(content.getByText("Changed in v7")).toBeVisible();
  await expect(content.getByLabel("Quote a sentence exactly as it appears")).toBeHidden();
  await expect(content.getByLabel("New description")).toHaveCount(0);
  await expect(content.getByRole("button", { name: "Save draft", exact: true })).toHaveCount(0);
  await expect(content.getByRole("button", { name: "Refresh branch" })).toHaveCount(0);
  await expect(content.getByLabel("Proposal title")).toHaveCount(0);
  await expect(content.getByLabel("Review template")).toHaveCount(0);
  await expect(content.getByText("Draft history", { exact: true })).toHaveCount(0);
  await expect(content.locator(".button-primary")).toHaveCount(1);
  await expect(content.locator('summary[aria-label="More actions"]')).toHaveCount(0);

  await content.getByLabel("New title").fill("Verify a guest can retry a failed payment");
  await content.getByRole("button", { name: "Send for review" }).click();
  await expect(content.getByRole("heading", { name: "Fix: title for NOVA-6" })).toBeVisible();
  const requests = (await calls(page)).filter(({ action }) =>
    action === "saveDraft" || action === "submitProposal",
  );
  expect(requests.map(({ action }) => action)).toEqual(["saveDraft", "submitProposal"]);
  expect(requests[0].payload.change).toEqual({
    source: { kind: "jira", id: "10411" },
    title: "Verify a guest can retry a failed payment",
    citations: {
      title: [{ source: { kind: "confluence", id: "3866949" }, quote: "Shoppers may check out as guests.", required: true }],
    },
  });
  expect(requests[1].payload).toMatchObject({
    branchId: "repair", expectedRevision: 2, name: "Fix: title for NOVA-6",
  });

  await page.getByRole("link", { name: "Back to Reviews", exact: true }).click();
  await page.getByRole("link", { name: "Review Nova checkout — eligibility and payment retry", exact: true }).click();
  await page.getByRole("button", { name: "Fix title" }).click();
  await page.getByRole("link", { name: "Let an agent fix it instead" }).click();
  await expect(page.getByRole("navigation").getByRole("link", { name: "Agents" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("textbox", { name: "What should the agent do?" })).toHaveValue(
    "Fix only the title for NOVA-6 using the updated requirement.",
  );
  await expect(page.getByLabel("Start with (optional)")).toHaveValue("confluence:3866949");
  await page.getByRole("button", { name: "Copy agent instructions" }).click();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: forge });
  await page.getByRole("button", { name: "Copy agent instructions" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(
    /Do not edit Jira or Confluence directly/,
  );
});

test("the original proposal links to the verified repair and leaves other edits reviewable", async ({
  page,
}) => {
  await page.goto(forge + "/?fixture=repair-verified" + proposal);
  const repairs = page.getByRole("region", { name: "Published fixes" });
  await expect(repairs).toContainText(
    "Title · Verify a guest can retry a failed payment",
  );
  await expect(page.getByRole("button", { name: "Fix title" })).toHaveCount(0);
  await expect(
    page.getByRole("checkbox", { name: "Approve description" }),
  ).toBeEnabled();
  await repairs
    .getByRole("link", { name: /Open repair receipt for Title/ })
    .click();
  await expect(
    page.getByRole("heading", { name: "Published" }),
  ).toBeVisible();
  await expect(
    page
      .getByLabel("Verified records")
      .getByRole("link", { name: "Open in Jira" }),
  ).toHaveAttribute("href", /\/browse\/NOVA-6$/);
  expect(
    (await calls(page)).some(({ action }) => action === "publishNext"),
  ).toBe(false);
});

test("a fix requires exact evidence and retries a failed submission without saving again", async ({
  page,
}) => {
  await page.goto(forge + "/?fixture=repair-submit-interrupted" + repair);
  const submit = page.getByRole("button", { name: "Send for review" });
  await page.getByLabel("New title").fill("Verify guest checkout");
  await page.getByText("Quote something else…", { exact: true }).click();
  const quote = page.getByLabel("Quote a sentence exactly as it appears");
  await quote.fill("A quote that does not occur in the saved version.");
  await expect(submit).toBeDisabled();
  expect((await calls(page)).some(({ action }) => action === "saveDraft")).toBe(false);

  await quote.fill("Every payment retry must reuse the original order.");
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("Kinlet couldn't send this fix for review. Try again.");
  await submit.click();
  await expect(page.getByRole("heading", { name: "Fix: title for NOVA-6" })).toBeVisible();
  const requests = (await calls(page)).filter(({ action }) =>
    action === "saveDraft" || action === "submitProposal",
  );
  expect(requests.map(({ action }) => action)).toEqual([
    "saveDraft", "submitProposal", "submitProposal",
  ]);
  expect(requests[1].payload).toEqual(requests[2].payload);
});

test("saved fix drafts are accessible from the original review's Activity", async ({ page }) => {
  await page.goto(forge + "/?fixture=fix-activity" + proposal);
  await page.getByText("Activity", { exact: true }).click();
  await page.getByText("Saved fixes · Revise held title", { exact: true }).click();
  await page.getByRole("button", { name: /View draft saved/ }).click();
  await expect(page.getByRole("button", { name: "Create another draft from this version" })).toBeVisible();
});

async function approveTwoEdits(page: import("@playwright/test").Page) {
  await page.getByRole("checkbox", { name: "Approve description" }).check();
  await page.getByRole("checkbox", { name: "Approve title" }).check();
  await page.getByLabel("Why are you approving this?").fill("Both edits follow the current retry requirement.");
  await page.getByRole("button", { name: "Approve and publish 2 edits", exact: true }).click();
}

test("approving two edits publishes and verifies each without opening a retry page", async ({ page }) => {
  await page.goto(forge + "/?fixture=multiple-publication-steps" + proposal);
  await approveTwoEdits(page);
  await expect(page.getByRole("heading", { name: "Published" })).toBeVisible();
  await expect(page).toHaveURL(/record=proposal&id=proposal$/);
  expect((await calls(page)).filter(({ action }) => action === "publishNext")).toHaveLength(2);
});

test("an unfinished approval shows its text and only links back for other edits", async ({ page }) => {
  const receipt = "#/jira?view=workspace&record=publication&id=receipt";
  await page.goto(forge + "/?fixture=unfinished-publish" + receipt);
  const content = page.locator("#kinlet-content");
  await expect(content.getByRole("heading", { name: /^Finish publishing · / })).toBeVisible();
  await expect(content.getByRole("heading", { name: "1 edit approved, not published yet" })).toBeVisible();
  await expect(content.locator(".kx-diff-after")).toHaveText(/Will be added\s*A failed payment can be retried/);
  await expect(content.getByRole("button", { name: "Open proposal" })).toHaveCount(0);
  await content.getByRole("button", { name: "Review 1 edit on hold" }).click();
  await expect(page).toHaveURL(/record=proposal&id=proposal$/);

  await page.goto("about:blank");
  await page.goto(forge + "/?fixture=left-out-edit" + receipt);
  await expect(content.getByRole("button", { name: "See 1 other edit" })).toBeVisible();

  // Nothing else is left to review, so publishing is the only step.
  await page.goto("about:blank");
  await page.goto(forge + "/" + receipt);
  const publish = content.getByRole("button", { name: "Publish 1 edit to Jira" });
  await expect(publish).toBeVisible();
  await expect(content.getByRole("button", { name: /Open proposal|on hold|other edit/ })).toHaveCount(0);
  await publish.click();
  await expect(content.getByRole("heading", { name: "Published", exact: true })).toBeVisible();
  await expect(content.locator(".kx-diff")).toHaveCount(0);
});

test("a requirement in a Jira task is described as a task with dates", async ({ page }) => {
  await page.goto(forge + "/?fixture=task-requirement" + proposal);
  const title = page.locator(".kx-review-field").first();
  await expect(title.getByText(/^The requirement it quotes changed on Dec 8, 2026/)).toBeVisible();
  await expect(title.getByRole("button", { name: "Compare task versions" })).toBeVisible();
  await expect(title).not.toContainText("page");
});

test("each review opens its own edits", async ({ page }) => {
  await page.goto(forge + "/?fixture=overview-attention#/jira?view=project-reviews");
  await expect(page.getByText("Approved, not published yet", { exact: true }).filter({ visible: true })).toHaveCount(0);
  // An edit on hold doesn't hide the one that can be approved now.
  const tracking = page.getByRole("link", { name: "Review Order tracking proposal" });
  await expect(tracking.getByText("1 ready for review", { exact: true })).toBeVisible();
  await expect(tracking.getByText("On hold", { exact: true })).toBeVisible();
  await tracking.click();
  await expect(page.getByRole("heading", { name: "Order tracking proposal" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "NOVA-9 · Description" })).toBeVisible();
  await expect(page.getByText("Suggested by a person", { exact: true })).toBeVisible();
  await page.getByRole("checkbox", { name: "Approve description" }).check();
  await page.getByLabel("Why are you approving this?").fill("Shoppers keep asking where their order is.");
  await page.getByRole("button", { name: "Approve and publish 1 edit" }).click();
  await expect(page.getByText("NOVA-9 description updated in Jira.")).toBeVisible();
});

test("an interrupted batch pauses before writing the next approved edit", async ({ page }) => {
  await page.goto(forge + "/?fixture=interrupted-publication" + proposal);
  await approveTwoEdits(page);
  await expect(page).toHaveURL(/record=publication&id=receipt$/);
  await expect(page.getByRole("heading", { name: "Check what reached Jira" })).toBeVisible();
  expect((await calls(page)).filter(({ action }) => action === "publishNext")).toHaveLength(1);
  await page.getByRole("button", { name: "Check Jira and continue" }).click();
  await expect(page.getByRole("button", { name: "Publish 1 edit to Confluence" })).toBeVisible();
  expect((await calls(page)).filter(({ action }) => action === "publishNext")).toHaveLength(2);
});

test("Jira practice approves and publishes the description in one step", async ({ page }) => {
  await page.goto(forge + "/?fixture=practice-publication#/jira?view=practice");
  await page.getByRole("button", { name: "Create two practice tasks" }).click();
  await page.getByRole("button", { name: "Review the two suggestions" }).click();
  await page.getByRole("checkbox", { name: "Keep description change" }).check();
  await page.getByLabel("Why does this change make sense?").fill("A retry must reuse the original order.");
  await page.getByRole("button", { name: "Approve and publish 1 edit" }).click();
  await expect(page.getByRole("heading", { name: "Change saved to Jira" })).toBeVisible();
  expect((await calls(page)).filter(({ action }) => action === "publishNext")).toHaveLength(1);
});

test("publication recovery waits for an explicit verification step", async ({
  page,
}) => {
  await page.goto(
    forge +
      "/?fixture=verify#/jira?view=workspace&record=publication&id=receipt",
  );
  await expect(
    page.getByRole("heading", { name: "Check what reached Jira" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Published" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Check Jira and continue" }).click();
  await expect(
    page.getByRole("heading", { name: "Published" }),
  ).toBeVisible();
});

test("both themes fit desktop widths with keyboard access to each section", async ({
  page,
}) => {
  for (const theme of ["light", "dark"]) {
    for (const width of [390, 900, 1440]) {
      await page.setViewportSize({ width, height: 1050 });
      await page.goto(
        forge + "/?theme=" + theme + "&width=" + width + "#/jira",
      );
      await expect(
        page.getByRole("heading", { name: "Overview" }),
      ).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(
        page.getByRole("link", { name: "Skip to Kinlet content" }),
      ).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.locator("#kinlet-content")).toBeFocused();
      const tabs = page.getByRole("navigation", { name: "Project navigation" });
      await expect(tabs.getByRole("link")).toHaveText([
        "Overview",
        /^Reviews(?: \(\d+\))?$/,
        "Agents",
        "History",
      ]);
      const settings = page.locator("header").getByRole("link", { name: "Settings", exact: true });
      await expect(settings.locator("svg")).toBeVisible();
      await expect(tabs.getByRole("link", { name: "Settings" })).toHaveCount(0);
      for (const section of [
        "Reviews",
        "Agents",
        "History",
        "Settings",
      ]) {
        const nav = section === "Settings"
          ? settings
          : tabs.getByRole("link", { name: section });
        await nav.focus();
        await page.keyboard.press("Enter");
        await expect(nav).toHaveAttribute("aria-current", "page");
        await expect(
          page.getByRole("heading", { name: section, exact: true }),
        ).toBeVisible();
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
      }
      await page.goto(forge + "/?theme=" + theme + repair);
      await expect(
        page.getByRole("heading", { name: "Fix title · NOVA-6" }),
      ).toBeVisible();
      const foreground = await page
        .locator(".kx-shell")
        .evaluate((element) => getComputedStyle(element).color);
      expect(foreground).toBe(
        theme === "dark" ? "rgb(234, 241, 252)" : "rgb(23, 43, 77)",
      );
      const contrast = await page.locator(".kx-shell").evaluate((shell) => {
        const luminance = (token: string) => {
          const probe = document.createElement("span");
          probe.style.color = "var(" + token + ")";
          shell.append(probe);
          const rgb = (getComputedStyle(probe).color.match(/[0-9]+/g) ?? []).slice(0, 3)
            .map((value) => Number(value) / 255);
          probe.remove();
          const linear = rgb.map((value) =>
            value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
          );
          return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
        };
        return [
          ["--text", "--surface"],
          ["--muted", "--surface"],
          ["--blue", "--surface"],
          ["--kx-on-primary", "--kx-primary"],
          ["--amber", "--amber-soft"],
          ["--teal", "--teal-soft"],
          ["--danger", "--danger-soft"],
          ["--text", "--amber-soft"],
          ["--text", "--teal-soft"],
        ].map(([foreground, background]) => {
          const levels = [luminance(foreground), luminance(background)];
          return (Math.max(...levels) + 0.05) / (Math.min(...levels) + 0.05);
        });
      });
      expect(Math.min(...contrast)).toBeGreaterThanOrEqual(4.5);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
    }
  }
});

async function completeGuidedExample(
  page: import("@playwright/test").Page,
  inspect?: (stage: string) => Promise<void>,
) {
  const content = page.locator("#kinlet-content");
  const guide = content.getByRole("complementary", { name: "Example guide" });
  await expect(guide.getByRole("heading", { name: "Step 1 of 4" })).toBeVisible();
  await expect(content.getByRole("heading", { name: "Nova checkout — eligibility and payment retry" })).toBeVisible();
  await expect(content.getByText("2 ready for review")).toBeVisible();
  await inspect?.("draft");

  await guide.getByRole("button", { name: "See the requirement change" }).click();
  await expect(guide.getByRole("heading", { name: "Step 2 of 4" })).toBeVisible();
  await expect(content.getByText("1 on hold", { exact: true })).toBeVisible();
  await expect(content.getByText("The requirement it quotes changed in v7.")).toBeVisible();
  await expect(content.getByRole("checkbox", { name: "Approve title" })).toHaveCount(0);
  await expect(content.locator(".kx-evidence .kx-version-changes .kx-rule-after dd")).toHaveText("Shoppers may check out as guests.");
  await inspect?.("approval");

  await content.getByRole("checkbox", { name: "Approve description" }).check();
  await expect(content.getByLabel("Why are you approving this?")).toHaveValue(
    "The original-order requirement still applies.",
  );
  await content.getByRole("button", { name: "Approve and publish 1 edit", exact: true }).click();
  await expect(guide.getByRole("heading", { name: "Step 3 of 4" })).toBeVisible();
  await expect(content.getByRole("button", { name: "Fix title", exact: true })).toBeVisible();
  await inspect?.("held");
  await content.getByRole("button", { name: "Fix title", exact: true }).click();
  await expect(content.getByRole("heading", { name: "Fix title · NOVA-6" })).toBeVisible();
  await expect(content.getByRole("radio", { name: /Shoppers may check out as guests/ })).toBeChecked();
  await expect(content.getByRole("button", { name: "Send for review" })).toBeDisabled();
  await inspect?.("fix");
  await content.getByLabel("New title", { exact: true }).fill("Verify guest checkout payment retries");
  await content.getByRole("button", { name: "Send for review" }).click();

  await expect(guide.getByRole("heading", { name: "Step 4 of 4" })).toBeVisible();
  await expect(content.getByRole("heading", { name: "Sample review complete" })).toBeVisible();
  await expect(guide.getByText(
    "Nothing was written to Jira. In a real project, the new title would wait in Reviews for approval.",
    { exact: false },
  )).toBeVisible();
  await inspect?.("done");
}

test("the real Review and Fix screens complete the example entirely in memory", async ({ page }) => {
  await page.goto(forge + "/?fixture=guided-offline#/jira?example=guided");
  const content = page.locator("#kinlet-content");
  await completeGuidedExample(page, async (stage) => {
    await expect(content.getByText("Sample data in your browser. Nothing is saved to Jira.", { exact: false })).toBeVisible();
    await expect(content.locator(".kx-guided-layout")).toHaveAttribute("data-coach", stage);
    await expect(content.locator(".button-primary:visible")).toHaveCount(stage === "held" ? 0 : 1);
    await expect(content.locator('a[href*="atlassian.net"]')).toHaveCount(0);
  });
  await expect(content.getByText("1 edit kept · 1 edit fixed")).toBeVisible();
  const results = content.locator(".kx-example-edits > li");
  await expect(results.first()).toContainText("Kept");
  await expect(results.last().locator("ins")).toHaveText("Verify guest checkout payment retries");
  await expect(results.last()).toContainText("Fixed and sent for review");
  await expect(content.getByRole("link", { name: "Practice with real Jira tasks" })).toHaveAttribute("href", "#/jira?view=practice");
  await expect(content.getByRole("link", { name: "Connect an agent" })).toHaveAttribute("href", "#/jira?view=agents");
  expect(await calls(page)).toEqual([]);

  await content.getByRole("link", { name: "Exit example" }).click();
  await expect(content.getByRole("heading", { name: "Help", exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "Project navigation" }).getByRole("link", { name: "Overview" }).click();
  await expect(content.getByRole("heading", { name: "Suggested edits" })).toBeVisible();
  await expect(content.getByText("Example only", { exact: true })).toBeVisible();
  await expect(content.getByText("1 edit kept · 1 edit fixed", { exact: true })).toBeVisible();
  expect((await calls(page)).filter(({ action }) =>
    ["approve", "publishNext", "repair", "saveDraft", "submitProposal"].includes(action),
  )).toEqual([]);

  await page.evaluate(() => {
    location.hash = "/jira?view=workspace&record=publication&id=receipt";
  });
  await content.getByRole("button", { name: "Publish 1 edit to Jira" }).click();
  await expect(content.getByRole("heading", { name: "Published" })).toBeVisible();
  await page.getByRole("navigation", { name: "Project navigation" })
    .getByRole("link", { name: "Overview" }).click();
  await expect(content.locator(".kx-edits-legend")).toContainText("1 published");
  await expect(content.getByText("Example only", { exact: true })).toHaveCount(0);
});

test("the checkout example inbox has one Back link and preserves the example", async ({ page }) => {
  await page.goto(forge + "/#/jira?example=checkout");
  const content = page.locator("#kinlet-content");
  await content.getByRole("button", { name: "Publish sample plan change" }).click();
  await content.getByRole("link", { name: "Branch inbox", exact: true }).click();
  await expect(content.getByRole("heading", { name: "Branch inbox", exact: true })).toBeVisible();
  const back = content.getByRole("link", { name: /^Back to / });
  await expect(back).toHaveCount(1);
  await expect(back).toHaveText("Back to checkout example");
  await expect(content.locator(":scope > :first-child")).toHaveText("Back to checkout example");
  await back.click();
  await expect(content.getByText("Version 7 of the checkout plan allows guest purchases.")).toBeVisible();
});

test("embedding weights load only when the checkout draft needs semantic matching", async ({ page }) => {
  const weightRequests: string[] = [];
  page.on("request", (request) => {
    if (/vectors(?:\.b64|-[\w-]+\.js)/.test(request.url())) weightRequests.push(request.url());
  });
  await page.goto(forge + "/#/jira");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await page.goto(forge + "/#/jira?example=checkout");
  const content = page.locator("#kinlet-content");
  await content.getByRole("button", { name: "Publish sample plan change" }).click();
  await content.getByRole("button", { name: /NOVA-102.*Implement the checkout flow/ }).click();
  expect(weightRequests).toEqual([]);

  await content.getByRole("button", { name: "Draft ticket update" }).click();
  await expect.poll(() => weightRequests.length).toBe(1);
  await expect(content.getByText("Finding the related ticket wording…")).toHaveCount(0);
});

test("an addition describes the existing text accurately", async ({ page }) => {
  await page.goto(forge + "/" + proposal);
  await expect(
    page.getByRole("heading", { name: "Will be added" }),
  ).toBeVisible();
  await expect(
    page.getByText("The rest of the description doesn't change."),
  ).toBeVisible();
  await expect(
    page.getByText("This description is currently empty."),
  ).toHaveCount(0);

  await page.goto(forge + "/?fixture=empty-description" + proposal);
  await expect(
    page.getByRole("heading", { name: "Will be added" }),
  ).toBeVisible();
  await expect(
    page.getByText("This description is currently empty."),
  ).toBeVisible();
});

test("Agents copies the installed endpoint and prepares one version, draft and task", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: forge });
  const agents = "#/jira?view=agents";
  const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await page.goto(forge + "/?fixture=agents&env=production" + agents);
  await expect(page.locator(".page-title")).toContainText("Ask an agent to suggest edits to your Jira tasks. They wait for you in Reviews.");
  await expect(page.locator(".page-title").getByRole("link", { name: "Reviews" })).toHaveAttribute("href", /view=project-reviews/);
  await page.getByRole("button", { name: "Connect an agent" }).click();
  await expect(page.getByText("Ask Rovo: “What changed since we reviewed NOVA-42?”")).toBeVisible();
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect.poll(readClipboard).toBe("https://mcp.atlassian.com/forge/8b985948-8740-4b43-8bc1-ab1da77f5516");

  await page.goto(forge + "/?fixture=agents" + agents);
  await page.getByRole("button", { name: "Connect an agent" }).click();
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect.poll(readClipboard).toBe("https://mcp.atlassian.com/forge/be0aae42-c487-4b41-8222-0aafe4a29339");
  await expect(page.getByText("Proposal ready", { exact: true })).toBeVisible();
  await expect(page.getByText("Done", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /Review Nova checkout against the saved payment requirements.*Proposal ready/ })).toHaveAttribute("href", /record=session&id=nova-run$/);

  await page.getByRole("button", { name: "Close dialog" }).click();
  await page.getByRole("button", { name: "Ask an agent" }).click();
  const copyInstructions = page.getByRole("button", { name: "Copy agent instructions" });
  await expect(copyInstructions).toBeDisabled();
  const objective = "Draft acceptance checks for payment retry.";
  await page.getByLabel("What should the agent do?").fill(objective);
  await expect(page.getByRole("combobox", { name: "Start from", exact: true })).toHaveCount(0);
  await expect(page.getByText(/Tracking hasn.t checked since/)).toBeVisible();
  await copyInstructions.click();
  await expect(page.getByText("Copied. Paste it into Codex or Claude Code. The proposal will appear in Reviews.")).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByText("Waiting for agent", { exact: true })).toBeVisible();
  expect(await readClipboard()).toContain("Task: " + objective);
  expect(await readClipboard()).toContain("Jira project 10205 and run prepared-run");
  expect((await calls(page)).filter(({ action }) => ["openProjectState", "createBranch", "openRun"].includes(action))).toMatchObject([
    { action: "openProjectState", payload: { captureId: "auto" } },
    { action: "createBranch", payload: { checkpointId: "recorded-nova", name: objective } },
    { action: "openRun", payload: { branchId: "prepared-draft", expectedRevision: 0, objective } },
  ]);
  await expect(page.getByRole("link", { name: /Draft acceptance checks for payment retry.*Waiting for agent/ })).toBeVisible();
});

test("Agents explains how to start tracking and creates nothing when tracking is off", async ({ page }) => {
  const agents = "#/jira?view=agents&task=new";
  await page.goto(forge + "/?fixture=empty" + agents);
  await expect(page.getByText("Turn on tracking so Kinlet can save your tasks and pages first", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn on tracking", exact: true })).toBeVisible();

  await expect(page.getByRole("button", { name: "Copy agent instructions" })).toHaveCount(0);
  expect((await calls(page)).filter(({ action }) => ["openProjectState", "createBranch", "openRun"].includes(action))).toEqual([]);

  await page.goto(forge + "/?fixture=member" + agents);
  await expect(page.getByText("Ask a project or Jira admin to turn on tracking first.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn on tracking", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy agent instructions" })).toHaveCount(0);
  expect((await calls(page)).filter(({ action }) => ["openProjectState", "createBranch", "openRun"].includes(action))).toEqual([]);
});

test("Reviews separates open decisions from verified publications", async ({ page }) => {
  await page.goto(forge + "/?fixture=unfinished-publish#/jira?view=project-reviews");
  const content = page.locator("#kinlet-content");
  const open = content.getByRole("tab", { name: "To review (2)", exact: true });
  const published = content.getByRole("tab", { name: "Published", exact: true });
  await expect(open).toHaveAttribute("aria-selected", "true");
  const rows = content.getByRole("tabpanel");
  await expect(rows.getByRole("link")).toHaveCount(2);
  await expect(rows.getByText("From an agent", { exact: true }).first()).toBeVisible();
  await expect(rows.getByText("From a person", { exact: true })).toBeVisible();
  const checkout = rows.getByRole("link", { name: "Publish Nova checkout — eligibility and payment retry" });
  await expect(rows.getByText("Nova checkout — eligibility and payment retry", { exact: true })).toHaveCount(1);
  await expect(checkout.getByText("Approved, not published yet", { exact: true })).toBeVisible();
  await expect(checkout).toHaveAttribute("href", /record=publication&id=receipt$/);
  await open.focus();
  await page.keyboard.press("ArrowRight");
  await expect(published).toBeFocused();
  await expect(published).toHaveAttribute("aria-selected", "true");
  await expect(rows.getByRole("link")).toHaveCount(1);
  await expect(rows.getByRole("link", { name: "Review Completed catalog proposal" }))
    .toHaveAttribute("href", /record=publication&id=closed-receipt$/);

  await page.goto(forge + "/?fixture=empty#/jira?view=project-reviews");
  await expect(content.getByText("No proposals yet.", { exact: true })).toBeVisible();
  await expect(content.getByRole("link", { name: "Ask an agent" })).toHaveAttribute("href", /view=agents&task=new$/);
});

test("saved draft links still work and Settings and Help follow the judge layout", async ({ page }) => {
  await page.goto(forge + "/#/jira?view=workspace&record=branch&id=nova-branch");
  const content = page.locator("#kinlet-content");
  await expect(content.getByRole("heading", { name: "Draft", exact: true })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Project navigation" });
  await expect(nav.getByRole("link", { name: /^Reviews/ })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "Branches" })).toHaveCount(0);

  await page.locator(".kx-header").getByRole("link", { name: "Settings", exact: true }).click();
  await expect(content.getByRole("heading", { level: 2 })).toHaveText(["Tracking", "More"]);
  await expect(content.locator(".kx-panel .kx-panel, .card .card, .kx-panel .card, .card .kx-panel")).toHaveCount(0);
  await expect(content.locator(".kx-settings-more > .kx-setting-row")).toHaveCount(2);
  await expect(content.getByRole("heading", { name: "Review rules" })).toHaveCount(0);
  const linkedTasks = content.locator(".kx-setting-row").filter({ hasText: "Linked tasks in other projects" });
  await linkedTasks.getByRole("textbox", { name: "Jira task" }).fill("NOVA-6");
  await linkedTasks.getByRole("button", { name: "Find", exact: true }).click();
  await expect(linkedTasks.getByRole("link", { name: "OPS-4 · Check payment alerts" })).toBeVisible();
  await content.getByRole("button", { name: "Stop tracking", exact: true }).click();
  await expect(content.getByText("Stop saving new versions?", { exact: false })).toBeVisible();
  await content.getByRole("button", { name: "Keep tracking" }).click();
  expect((await calls(page)).filter(({ action }) => action === "disableTracking")).toHaveLength(0);

  await expect(content.getByRole("link", { name: /Classic ticket tools/ })).toHaveCount(0);
  await page.goto(forge + "/#/jira?view=classic");
  const rules = content.locator("section").filter({ has: page.getByRole("heading", { name: "Review rules" }) });
  await expect(rules.getByText("Agents choose what to quote. Any project editor can approve.")).toBeVisible();
  await rules.getByRole("combobox", { name: "Template", exact: true }).selectOption({ index: 1 });
  await expect(rules.getByText(/Agents must quote a requirement for .* edits/)).toBeVisible();

  await page.locator(".kx-header").getByRole("link", { name: "Help", exact: true }).click();
  await expect(content.locator("section")).toHaveCount(3);
  await expect(content.getByRole("link", { name: "Try the 2-minute example" })).toHaveClass(/button-primary/);
  await expect(content.getByRole("link", { name: "Practice with real Jira tasks" })).toHaveAttribute("href", "#/jira?view=practice");
  await expect(content.getByRole("link", { name: "Connect an agent" })).toHaveAttribute("href", "#/jira?view=agents");
  const guide = content.getByRole("link", { name: "Read the full guide" });
  await expect(guide).toHaveAttribute("href", "https://github.com/kinlet-codegeist/kinlet#readme");
  await guide.click();
  await expect.poll(async () => (await calls(page)).find(({ action }) => action === "native.open"))
    .toMatchObject({ payload: { path: "https://github.com/kinlet-codegeist/kinlet#readme" } });
  await expect(content.getByText("More examples", { exact: true })).toHaveCount(0);
});

test("session retention saves on change and only offers deletion for expired sessions", async ({ page }) => {
  await page.goto(forge + "/?fixture=expired-sessions#/jira?view=settings");
  const row = page.locator(".kx-setting-row").filter({ hasText: "Keep attached agent sessions" });
  const select = row.getByRole("combobox", { name: "Keep attached agent sessions" });
  const remove = row.getByRole("button", { name: "Delete expired sessions" });
  await expect(select).toHaveValue("keep");
  await expect(row.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expect(remove).toHaveCount(0);

  await select.selectOption("30");
  await expect(row.getByRole("status")).toHaveText("Saved");
  expect((await calls(page)).filter(({ action }) => action === "saveRetention")).toEqual([
    { action: "saveRetention", payload: { days: 30 } },
  ]);
  await expect(row.getByText("Saved", { exact: true })).toHaveCount(0);
  await expect(remove).toBeVisible();
  await remove.click();
  await expect(row.getByRole("status")).toHaveText("Removed 1 expired session.");
  await expect(remove).toHaveCount(0);
  await expect(select).toHaveValue("30");
});

test("Overview discovers held edits, approvals and unfinished publications", async ({
  page,
}) => {
  await page.goto(forge + "/?fixture=unfinished-publish#/jira");
  const decisionPanel = page.locator("section").filter({
    has: page.getByRole("heading", { name: "Review queue", exact: true }),
  });
  const decisions = decisionPanel.getByRole("list", { name: "Decisions", exact: true });
  await expect(decisions.getByText("On hold", { exact: true })).toHaveCount(2);
  await expect(decisions.getByText("1 ready for review", { exact: true })).toHaveCount(1);
  await expect(decisions.getByText("Approved, not published yet", { exact: true })).toBeVisible();
  await expect(decisions.getByRole("link", { name: "Review Order tracking proposal" }))
    .toHaveAttribute("href", /record=proposal&id=unreviewed/);
  await expect(decisions.getByText("Approved, not published yet")).toBeVisible();
  const publish = decisions.getByRole("link", { name: /^Publish / });
  await expect(publish).toHaveAttribute("href", /record=publication&id=receipt/);
  await expect(decisions.getByRole("link")).toHaveCount(2);
  await expect(page.getByText("Completed catalog proposal")).toHaveCount(0);
  const tabs = page.getByRole("navigation", { name: "Project navigation" });
  await expect(tabs.getByRole("link", { name: "Reviews (2)", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open reviews", exact: true })).toHaveCount(0);
  const workKept = page.locator(".kx-panel").filter({
    has: page.getByRole("heading", { name: "Suggested edits", exact: true }),
  });
  await expect(workKept.getByRole("listitem")).toHaveText(["6 published", "2 pending", "7 on hold"]);
  await expect(workKept.locator(".kx-edits-bar > span")).toHaveCount(3);
  const recent = page.locator(".kx-panel").filter({
    has: page.getByRole("heading", { name: "Recent activity", exact: true }),
  });
  await expect(recent.locator(".kx-timeline > li")).toHaveCount(4);
  await expect(recent.getByText("Whole project", { exact: true })).toHaveCount(0);
  const pendingBox = (await decisionPanel.boundingBox())!;
  const workBox = (await workKept.boundingBox())!;
  const recentBox = (await recent.boundingBox())!;
  expect(pendingBox.width).toBeGreaterThan(workBox.width + recentBox.width);
  expect(pendingBox.y + pendingBox.height).toBeLessThan(workBox.y);
  expect(Math.abs(workBox.y - recentBox.y)).toBeLessThan(1);
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 1000 });
    const sameLine = await recent.locator(".kx-history-row").evaluateAll((rows) => rows.every((row) => {
      const title = row.querySelector(".kx-row-title")?.getBoundingClientRect();
      const time = row.querySelector("time")?.getBoundingClientRect();
      return title && time && Math.abs(title.top - time.top) < 2;
    }));
    expect(sameLine).toBe(true);
  }

  await publish.click();
  await page.getByRole("button", { name: "Publish 1 edit to Jira" }).click();
  await expect(page.getByRole("heading", { name: "Published" })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Reviews (2)", exact: true })).toBeVisible();

  await page.goto(forge + "/?fixture=overview-error#/jira");
  await expect(
    page.getByText("Couldn't load reviews.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(decisionPanel.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("link", { name: "View history" })).toBeVisible();
  await expect(page.locator(".kx-overview-tracking")).toContainText("Tracking 5 Jira tasks");
  await page.evaluate(() => {
    (window as unknown as { kinletRestoreReviews: () => void }).kinletRestoreReviews();
  });
  await decisionPanel.getByRole("button", { name: "Try again" }).click();
  await expect(decisionPanel.getByRole("alert")).toHaveCount(0);
  await expect(decisions.getByText("On hold", { exact: true })).toBeVisible();
});

test("a general draft keeps its evidence control aligned at narrow widths", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto(
    forge + "/?theme=dark#/jira?view=workspace&record=branch&id=nova-branch",
  );
  await page.getByText("Supporting requirements", { exact: true }).click();
  const checkbox = page.getByRole("checkbox", {
    name: "Required for approval",
  });
  await expect(checkbox).toBeChecked();
  const alignment = await checkbox.evaluate((input) => {
    const label = input.closest("label")!;
    return {
      layout: getComputedStyle(label).display,
      indent:
        input.getBoundingClientRect().left - label.getBoundingClientRect().left,
    };
  });
  expect(alignment).toEqual({ layout: "flex", indent: 0 });
  await checkbox.focus();
  await page.keyboard.press("Space");
  await expect(checkbox).not.toBeChecked();
});


test("History finds a past decision, compares the changed policy and starts a follow-up", async ({ page }) => {
  await page.goto(forge + "/?fixture=past-approval#/jira?view=workspace&record=checkpoint&id=recorded-nova");
  await page.getByLabel("Task or page").selectOption("confluence:3866949");
  await page.getByRole("button", { name: "What should we recheck?" }).click();
  const past = page.getByRole("region", { name: "Past approvals" });
  await expect(past.getByText("NOVA-6 · Description · Test payment failures")).toBeVisible();
  await expect(past.getByRole("link", { name: "Open approval receipt" })).toHaveAttribute("href", /id=receipt$/);
  await past.getByRole("button", { name: "Compare page versions" }).click();
  await expect(past.locator("ins").filter({ hasText: "Exception: retrying" })).toBeVisible();
  await past.getByRole("button", { name: "Start a follow-up" }).click();
  await expect.poll(async () => (await calls(page)).find(({ action }) => action === "followUpRecheck"))
    .toMatchObject({ payload: { publicationId: "receipt", step: 0 } });
});

test("a Jira task prepares Codex instructions with the confirmed requirement versions", async ({ page }) => {
  await page.goto(forge + "/?fixture=task-review");
  await expect(page.getByText("Nova Commerce — Product Requirements · Linked from this Jira task")).toBeVisible();
  await page.getByRole("button", { name: "Copy agent instructions" }).click();
  await expect(page.getByRole("heading", { name: "Agent review ready" })).toBeVisible();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: forge });
  await page.getByRole("button", { name: "Copy agent instructions" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/Review the requirements for NOVA-6/);
  expect((await calls(page)).find(({ action }) => action === "prepareTaskReview"))
    .toMatchObject({ payload: { issueId: "10411", pages: [{ id: "3866949", version: "7" }] } });
});

test("the handoff route opens the Kinlet Reviews screen", async ({ page }) => {
  await page.goto(forge + "/?fixture=review-handoff");
  await expect(page.getByRole("heading", { name: "Reviews", exact: true })).toBeVisible();
});

test("shared evidence stays readable once while each field keeps its own review action", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 920 });
  await page.goto(forge + "/?fixture=shared-evidence" + proposal);
  const group = page.getByRole("region", { name: "Shared requirements" });
  const link = page.getByRole("button", { name: "Required · Read requirement 1", exact: true });
  await expect(link).toHaveCount(3);
  await link.first().focus();
  await page.keyboard.press("Enter");
  await expect(group.locator("[tabindex='-1']")).toBeFocused();
  await expect(group.getByRole("list", { name: "Edits quoting this requirement" }).getByRole("listitem")).toHaveCount(3);
  await group.getByRole("button", { name: "Compare page versions" }).click();
  await expect(group.locator("del")).toContainText("Shoppers must sign in before checkout.");
  const ref = page.getByRole("checkbox", { name: "Approve description" });
  await ref.check();
  await expect(ref).toBeChecked();
  expect((await calls(page)).filter(({ action }) => action === "compare")).toHaveLength(1);
});

const internalCopy = [
  /\b(fixture|uuid|resolver|SQL|Forge|undefined|null|NaN|TODO|lorem|Copilot|debug)\b/i,
  /\b(Run ID|Jira project ID|Revision\s+\d+|error invoking|TypeError|status [45]\d\d|fetch failed)\b/i,
  /\[object Object\]|\/100\b/i,
  /\bDev\b/,
];

async function expectJudgeCopy(
  content: import("@playwright/test").Locator,
  { help = false, practice = false } = {},
) {
  // This Jira title is project data and the app must display it as supplied.
  let text = (await content.innerText())
    .replaceAll("Test payment failures", "")
    .replace(/https:\/\/mcp\.atlassian\.com\/forge\/[a-f0-9-]{36}\b/gi, "");
  if (help) text = text.replace(/\bForge\b/gi, "");
  const withoutDates = text.replace(/\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?\b/g, "");
  expect(withoutDates).not.toMatch(/\d{5,}/);
  for (const internal of internalCopy) expect(text).not.toMatch(internal);
  if (!practice) expect(text).not.toMatch(/\b(sample|test)\b/i);
}

test("judge-path screens keep implementation details out of visible copy", async ({
  page,
}) => {
  const screens = [
    { url: "?fixture=empty#/jira", ready: "Keep the agent edits that still hold." },
    { url: "?fixture=member#/jira", ready: "Ask a project or Jira admin to turn on tracking." },
    { url: "?fixture=syncing#/jira", ready: /Saving the first versions/ },
    { url: "?fixture=error#/jira", ready: "Kinlet couldn't sync this project. Try again." },
    {
      url: "?fixture=unfinished-publish#/jira",
      ready: "Approved, not published yet",
    },
    {
      url: "?fixture=overview-error#/jira",
      ready: "Couldn't load reviews.",
    },
    { url: "#/jira?view=history", ready: "Changes across the project", compare: true },
    { url: "#/jira?view=workspace&record=checkpoint&id=recorded-nova", ready: /Whole project ·/ },
    { url: "#/jira?view=workspace&record=branch&id=nova-branch", ready: /View draft saved/, drafts: true },
    { url: "#/jira?view=agents", ready: "Requests" },
    { url: "#/jira?view=agents&task=new", ready: "Ask an agent" },
    { url: "#/jira?view=workspace&record=session&id=nova-run", ready: "Copy agent instructions", advanced: true },
    { url: "#/jira?view=project-reviews", ready: "Nova checkout — eligibility and payment retry" },
    { url: proposal, ready: "1 on hold" },
    { url: "?fixture=target-conflict" + proposal, ready: "Changed in Jira" },
    { url: "?fixture=retained-quote" + proposal, ready: "on this page" },
    { url: "?fixture=unchanged-evidence" + proposal, ready: "Quote still matches v7" },
    { url: "?fixture=shared-evidence" + proposal, ready: "3 on hold" },
    { url: "?fixture=empty-description" + proposal, ready: "This description is currently empty." },
    { url: "?fixture=repair-verified" + proposal, ready: "Published fixes" },
    { url: repair, ready: "Fix title · NOVA-6" },
    { url: "#/jira?view=workspace&record=publication&id=receipt", ready: "Publish 1 edit to Jira" },
    { url: "?fixture=verify#/jira?view=workspace&record=publication&id=receipt", ready: "Check Jira and continue" },
    { url: "?fixture=verified#/jira?view=workspace&record=publication&id=receipt", ready: "Published" },
    {
      url: "?fixture=multiple-publication-steps#/jira?view=workspace&record=publication&id=receipt",
      ready: "2 edits approved, not published yet",
    },
    { url: "#/jira?view=settings", ready: "Check for changes" },
    { url: "#/jira?view=help", ready: "Try the 2-minute example", help: true, practice: true },
    { url: "?fixture=task-review", ready: "Copy agent instructions" },
    { url: "?fixture=task-review-jira", ready: "Copy agent instructions" },
  ];
  for (const screen of screens) {
    await test.step(screen.url, async () => {
      await page.goto(forge + "/" + screen.url);
      const content = page.getByRole("main");
      if (screen.drafts) {
        await content.getByText("Draft history", { exact: true }).click();
      }
      if (screen.compare) {
        await content.getByRole("link", { name: /^View this version/ }).first().click();
        await content.getByLabel("Compare with").selectOption("older-nova");
        await expect(content.getByRole("heading", { name: "Changes across the project" })).toBeVisible();
      }
      await expect(content.getByText(screen.ready).first()).toBeVisible();
      if (screen.drafts) {
        await content.getByRole("button", { name: /View draft saved/ }).click();
        await expect(content.getByRole("button", { name: "Create another draft from this version" })).toBeVisible();
      }
      if (screen.advanced) {
        await content.locator('summary[aria-label="More request actions"]').click();
        await expect(content.getByRole("button", { name: "Copy reference" })).toBeVisible();
        expect(await content.innerText()).not.toMatch(/\b(10205|nova-run)\b/);
      }
      if (screen.url.endsWith("view=settings")) {
        await expect(content.getByRole("heading", { name: "More", exact: true })).toBeVisible();
      }
      await expectJudgeCopy(content, screen);
      if (screen.help) {
        await content.getByRole("link", { name: "Try the 2-minute example" }).click();
        await completeGuidedExample(page, async () => expectJudgeCopy(content, screen));
      }
    });
  }
});

test("unexpected workspace failures show a safe message, copy a reference and allow retry", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: forge });
  for (const fixture of ["unexpected-error", "reported-error"]) {
    await test.step(fixture, async () => {
      await page.goto(forge + "/?fixture=" + fixture + "#/jira?view=settings");
      const content = page.locator("#kinlet-content");
      const retry = content.getByRole("button", { name: "Check for changes" });
      await retry.click();
      const error = content.getByRole("alert").filter({ hasText: "Kinlet couldn't check for changes. Try again." });
      await expect(error).toBeVisible();
      await expectJudgeCopy(content);
      await error.getByRole("button", { name: "Copy reference" }).click();
      await expect(error.getByRole("status")).toHaveText("Reference copied.");
      const reference = await page.evaluate(() => navigator.clipboard.readText());
      expect(reference).toMatch(/^KINLET-[A-F0-9]{8}$/);
      if (fixture === "reported-error") expect(reference).toBe("KINLET-A1B2C3D4");
      await retry.click();
      await expect(retry).toBeEnabled();
      expect((await calls(page)).filter(({ action }) => action === "retryTracking")).toHaveLength(2);
      await expect(error).toHaveCount(0);
    });
  }
});

test("the agent request reference copies both identifiers", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: forge });
  await page.goto(forge + "/#/jira?view=workspace&record=session&id=nova-run");
  await expect(page.getByRole("button", { name: "Copy reference" })).toBeHidden();
  await page.locator('summary[aria-label="More request actions"]').click();
  await page.getByRole("button", { name: "Copy reference" }).click();
  await expect(page.getByText("Reference copied.", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("projectId: 10205\nrunId: nova-run");
});

test("Settings explains when automatic history reaches its storage limit", async ({
  page,
}) => {
  await page.goto(forge + "/?fixture=storage-limit#/jira?view=settings");
  const content = page.locator("#kinlet-content");
  await content.getByRole("button", { name: "Check for changes" }).click();

  const alert = content.getByRole("alert");
  await expect(alert).toHaveText(
    "Automatic history reached its storage safety limit. Tracking cannot save new versions until workspace storage is reduced.",
  );
  await expect(alert.getByRole("button", { name: "Copy reference" })).toHaveCount(0);
});

test("Classic ticket tools has its own page and the existing routes still open", async ({
  page,
}) => {
  const classic = [
    { name: "Branch inbox", view: "branches", heading: "Branch inbox" },
    { name: "Plans to review", view: "plans", heading: "Plan reviews" },
    { name: "Find a decision", view: "decisions", heading: "Find a decision" },
    { name: "Compare decision options", view: "compare-decision", heading: "Compare decision options" },
    { name: "Review priorities", view: "attention", heading: "Needs attention" },
  ];
  await page.goto(forge + "/?fixture=classic-navigation#/jira?view=help");
  const content = page.locator("#kinlet-content");
  const tabs = page.getByRole("navigation", { name: "Project navigation" });
  for (const section of ["Help", "History", "Agents", "Reviews"]) {
    if (section !== "Help") await tabs.getByRole("link", { name: section }).click();
    await expect(content.getByRole("heading", { name: section, exact: true })).toBeVisible();
    for (const { view } of classic)
      await expect(content.locator('a[href="#/jira?view=' + view + '"]')).toHaveCount(0);
    await expect(content.getByText(/Ticket checkpoint tools|Classic ticket tools|Prioritize reviews|Jira task drafts|Search ticket decisions/)).toHaveCount(0);
  }

  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(content.locator('a[href="#/jira?view=classic"]')).toHaveCount(0);
  for (const { name, view, heading } of classic) {
    await page.goto(forge + "/?fixture=classic-navigation#/jira?view=classic");
    await expect(content.locator(":scope > :first-child")).toHaveText("Back to Settings");
    await expect(content.getByRole("heading", { name: "Classic ticket tools", exact: true })).toBeVisible();
    const link = content.getByRole("link", { name, exact: true });
    await expect(link).toHaveAttribute("href", "#/jira?view=" + view);
    await link.click();
    await expect(content.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await content.getByRole("link", { name: "Back to Settings", exact: true }).click();
  }

  await page.goto(forge + "/?fixture=classic-navigation#/jira?view=classic");
  await expect(content.getByRole("heading", { name: "Jira checkpoints" })).toBeVisible();
  const ticket = content.getByRole("link", { name: /NOVA-6/ });
  await expect(ticket).toHaveAttribute("href", "#/jira?ticket=NOVA-6");
  await ticket.click();
  await expect(content.getByRole("button", { name: "View in Jira" })).toBeVisible();
});

test("project detail routes put one Back link before the page heading", async ({
  page,
}) => {
  for (const [route, section, href] of [
    [proposal, "Reviews", "#/jira?view=project-reviews"],
    ["#/jira?view=workspace&record=publication&id=receipt", "Reviews", "#/jira?view=project-reviews"],
    [repair, "review", "#/jira?view=workspace&record=proposal&id=proposal"],
    ["#/jira?view=workspace&record=session&id=nova-run", "Agents", "#/jira?view=agents"],
    ["#/jira?view=workspace&record=checkpoint&id=recorded-nova", "History", "#/jira?view=history"],
  ]) {
    await page.goto(forge + "/" + route);
    const content = page.locator("#kinlet-content");
    const back = content.getByRole("link", { name: /^Back to / });
    await expect(back).toHaveCount(1);
    await expect(content.locator(":scope > :first-child")).toHaveText("Back to " + section);
    await expect(back).toHaveAttribute("href", href);
  }
});

test("the Agents page shows which agents used Kinlet and when", async ({ page }) => {
  const agents = page.locator(".kx-panel").filter({
    has: page.getByRole("heading", { name: "Your agents", exact: true }),
  });
  await page.goto(forge + "/?fixture=agents#/jira?view=agents");
  await expect(agents.getByRole("listitem")).toHaveText([
    /^Codex\s*Last used Kinlet 2 hours ago$/, /^Claude Code\s*Last used Kinlet (yesterday|1 day ago)$/,
  ]);

  await page.goto("about:blank");
  await page.goto(forge + "/?fixture=many-agents#/jira?view=agents");
  await expect(agents).toContainText("appears here the next time it picks up a request");

  await page.goto("about:blank");
  await page.goto(forge + "/?fixture=empty-project#/jira?view=agents");
  await expect(page.getByRole("heading", { name: "Connect an agent" })).toBeVisible();
  await expect(agents).toHaveCount(0);
});

test("agent requests show five newest and expand on request", async ({ page }) => {
  await page.goto(forge + "/?fixture=many-agents#/jira?view=agents");
  const panel = page.locator("section").filter({ has: page.getByRole("heading", { name: "Requests" }) });
  const rows = panel.getByRole("listitem");
  await expect(rows).toHaveCount(5);
  await expect(rows.first()).toContainText("Task 5");
  await expect(rows.first().locator(".kx-task-title")).toHaveCSS("-webkit-line-clamp", "2");
  await panel.getByRole("button", { name: "Show more" }).click();
  await expect(rows).toHaveCount(7);
  await panel.getByLabel("Search requests").fill("Task 2");
  await expect(rows).toHaveCount(1);
});

test("agent request shows the last check and offers a stale tracking refresh", async ({ page }) => {
  await page.goto(forge + "/?fixture=fresh-agents#/jira?view=agents");
  await page.getByRole("button", { name: "Ask an agent" }).click();
  await expect(page.getByText(/Uses your tasks and pages as of the last check/)).toBeVisible();
  await page.goto(forge + "/?fixture=agents#/jira?view=agents");
  await page.getByRole("button", { name: "Ask an agent" }).click();
  await expect(page.getByText(/Tracking hasn.t checked since/)).toBeVisible();
  await page.getByRole("button", { name: "Check for changes" }).click();
  await expect.poll(async () => (await calls(page)).filter(({ action }) => action === "retryTracking").length).toBe(1);
});

test("agent dialogs close with escape and return focus", async ({ page }) => {
  await page.goto(forge + "/?fixture=agents#/jira?view=agents");
  const newTask = page.getByRole("button", { name: "Ask an agent" });
  await newTask.click();
  const dialog = page.getByRole("dialog", { name: "Ask an agent" });
  await expect(dialog.getByLabel("What should the agent do?")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(newTask).toBeFocused();
  const connect = page.getByRole("button", { name: "Connect an agent" });
  await connect.click();
  await expect(page.getByRole("dialog", { name: "Connect an agent" }).getByRole("button", { name: "Copy", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(connect).toBeFocused();
});

test("reviews search, filter and show more without new requests", async ({ page }) => {
  await page.goto(forge + "/?fixture=many-reviews#/jira?view=project-reviews");
  const results = page.getByRole("tabpanel");
  await expect(results.getByRole("link")).toHaveCount(10);
  const before = (await calls(page)).length;
  await results.getByRole("button", { name: "Show more" }).click();
  await expect(results.getByRole("link")).toHaveCount(13);
  await page.getByLabel("Search reviews").fill("Review item 3");
  await expect(results.getByRole("link")).toHaveCount(1);
  await page.getByRole("combobox", { name: /Status/ }).selectOption("Changed in Jira");
  await expect(results.getByRole("link")).toContainText("Changed in Jira");
  expect((await calls(page)).length).toBe(before);
});
