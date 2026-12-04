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
    page.getByRole("heading", { name: "Start tracking this project" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Turn on tracking" }).click();
  await expect(
    page.getByText("Saving the first versions", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("definition").filter({ hasText: "5" }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Last successful sync", { exact: false }),
  ).toBeVisible({ timeout: 12000 });
  await expect(page.getByLabel("Items checked at the last sync")).toContainText(
    "5",
  );
  expect(
    (await calls(page)).filter((entry) => entry.action === "enableTracking"),
  ).toHaveLength(1);
});

test("read-only members see tracking guidance instead of an enable action", async ({
  page,
}) => {
  await page.goto(forge + "/?fixture=member#/jira");
  await expect(
    page.getByText("A Jira project administrator can turn on tracking."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Turn on tracking" }),
  ).toHaveCount(0);
});

test("history filters entries and opens the recorded project comparison", async ({
  page,
}) => {
  await page.goto(forge + "/#/jira?view=history");
  await page
    .getByLabel("Filter history", { exact: true })
    .selectOption("automatic");
  await expect(
    page.getByText("Test payment failures (NOVA-6)", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Jira task version", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Recorded project state" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "View project at this time" }).click();
  await page.getByLabel("Compare with").selectOption("older-nova");
  await expect(
    page.getByRole("heading", { name: "Changes across the project" }),
  ).toBeVisible();
  await expect(page.getByText("1 changed", { exact: false })).toBeVisible();
  await expect(
    page.getByText("1 Jira task · 1 Confluence page", { exact: true }),
  ).toBeVisible();
  await page.getByLabel("Task or page").selectOption("confluence:3866949");
  await expect(page.locator(".kx-version-changes del")).toHaveText(
    "Shoppers must sign in before checkout.",
  );
  await expect(page.locator(".kx-version-changes ins")).toHaveText(
    "Shoppers may check out as guests.",
  );
  await expect(page.getByLabel("Task or page")).not.toContainText("3866949");
  await expect(
    page.getByText("Read both versions", { exact: true }),
  ).toHaveCount(1);
  await expect(
    page.getByText("Show both saved texts", { exact: true }),
  ).toHaveCount(0);
});

test("held evidence is read on demand and only selected eligible fields are approved", async ({
  page,
}) => {
  await page.goto(forge + "/" + proposal);
  await expect(page.getByText("1 on hold", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Approve title", { exact: true })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Read current version" }).click();
  await expect(
    page.getByText("Shoppers may check out as guests.", { exact: false }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Revise title" }).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Include in a follow-up branch")).toBeFocused();
  await page.getByRole("checkbox", { name: "Approve description" }).check();
  await expect(
    page.getByText("1 edit selected. You can publish it after approval."),
  ).toBeVisible();
  await page
    .getByLabel("Reason for approval")
    .fill("The original-order requirement still applies.");
  await page.getByRole("button", { name: "Approve selected edits" }).click();
  await expect(
    page.getByText("This edit is approved and ready to publish.", {
      exact: true,
    }),
  ).toBeVisible();
  const heldAtApproval = page.getByText(
    "1 edit was on hold when approval was recorded.",
    { exact: true },
  );
  await expect(heldAtApproval).toBeVisible();
  const approval = (await calls(page)).find(
    (entry) => entry.action === "approve",
  );
  expect(approval?.payload.selection).toEqual([
    { id: "body", evidence: "body-evidence" },
  ]);
  const publish = page.getByRole("button", {
    name: "Publish approved edit",
  });
  await publish.click();
  await expect(
    page.getByRole("heading", { name: "Published and verified" }),
  ).toBeVisible();
  const nativeLink = page
    .getByLabel("Verified records")
    .getByRole("link", { name: "Open in Jira" });
  await expect(nativeLink).toHaveAttribute("href", /\/browse\/NOVA-6$/);
  await expect(nativeLink).toHaveClass(/button-primary/);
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
    page.getByText(/A failed PayPal payment can be retried/),
  ).toBeVisible();
  await expect(heldAtApproval).toBeVisible();
  const returnToReview = page.getByRole("button", { name: "Return to review" });
  await expect(returnToReview).toHaveCount(1);
  await returnToReview.click();
  await page.getByRole("button", { name: "Revise title" }).click();
  await expect(
    page.getByRole("heading", { name: "Only the title can change" }),
  ).toBeVisible();
  expect(
    (await calls(page)).filter(({ action }) => action === "publishNext"),
  ).toHaveLength(1);
});

test("held and conflicting edits never appear ready", async ({ page }) => {
  await page.goto(forge + "/?fixture=target-conflict" + proposal);
  const title = page
    .locator(".kx-review-field")
    .filter({ has: page.getByRole("heading", { name: "Title", exact: true }) });
  const description = page.locator(".kx-review-field").filter({
    has: page.getByRole("heading", { name: "Description", exact: true }),
  });
  await expect(title.getByText("On hold", { exact: true })).toBeVisible();
  await expect(
    description.getByText("Description changed in Jira", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/ready for review/i)).toHaveCount(0);
  await expect(
    page.getByRole("checkbox", {
      name: "Approve despite the change to this description",
    }),
  ).toBeEnabled();
  for (const field of [title, description]) {
    await expect(field.locator(".kx-diff-after")).toHaveCSS(
      "background-color",
      "rgb(247, 248, 251)",
    );
  }
});

test("reviewers can compare a changed source even when the quote still matches", async ({
  page,
}) => {
  await page.goto(forge + "/?fixture=retained-quote" + proposal);
  const description = page.locator(".kx-review-field").filter({
    has: page.getByRole("heading", { name: "Description", exact: true }),
  });
  await expect(description.getByText("Quote still matches")).toBeVisible();
  await expect(
    description.getByText("The source changed since this quote was saved."),
  ).toBeVisible();
  const approve = description.getByRole("checkbox", {
    name: "Approve description",
  });
  await expect(approve).toBeEnabled();
  expect(
    (await calls(page)).filter(({ action }) => action === "compare"),
  ).toHaveLength(0);
  await description
    .getByRole("button", { name: "Compare source versions" })
    .click();
  const exception =
    "Exception: PayPal retries during a dispute must create a new order.";
  await expect(
    description.locator(".plan-added ins").filter({ hasText: exception }),
  ).toBeVisible();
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

test("repair is limited to the cited field and can open a Codex task", async ({
  page,
}) => {
  await page.goto(forge + "/" + proposal);
  await page.getByRole("button", { name: "Revise title" }).click();
  await expect(
    page.getByRole("heading", { name: "Only the title can change" }),
  ).toBeVisible();
  await page
    .getByLabel("Proposed title")
    .fill("Verify a guest can retry a failed PayPal payment");
  await expect(page.getByLabel("Proposed description")).toHaveCount(0);
  const evidence = page.getByLabel("Evidence from");
  await expect(evidence).not.toContainText("3866949");
  await expect(evidence).toHaveValue("confluence:3866949");
  const earlier = page.getByRole("heading", { name: "Earlier evidence" });
  await expect(earlier).toBeVisible();
  await expect(
    earlier.locator("..").getByText("Shoppers must sign in before checkout."),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Requirement for this repair · v7" }),
  ).toBeVisible();
  const quote = page.getByRole("button", {
    name: "Quote: Shoppers may check out as guests.",
    exact: true,
  });
  await quote.click();
  await expect(page.getByLabel("Exact quote")).toHaveValue(
    "Shoppers may check out as guests.",
  );
  await page.getByRole("button", { name: "Add evidence" }).click();
  await expect(
    page.getByRole("checkbox", { name: "Required for approval" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(
    page.getByText("Draft saved · revision 2", { exact: true }),
  ).toBeVisible();
  const change = (await calls(page)).find(
    (entry) => entry.action === "saveDraft",
  )?.payload.change;
  expect(change).toMatchObject({
    title: "Verify a guest can retry a failed PayPal payment",
    citations: {
      title: [{ quote: "Shoppers may check out as guests.", required: true }],
    },
  });
  expect(change).not.toHaveProperty("body");
  await page.getByRole("button", { name: "Give repair to Codex" }).click();
  await page
    .getByRole("textbox", { name: "What should Codex do?" })
    .fill("Use the new guest-checkout requirement.");
  await page
    .getByRole("button", { name: "Prepare Codex instructions" })
    .click();
  await page.getByText("Show instructions", { exact: true }).click();
  await expect(page.getByLabel("Codex instructions")).toHaveValue(
    /Do not edit Jira or Confluence directly/,
  );
  await expect(page.getByText("Run ID", { exact: true })).toBeHidden();
});

test("the original proposal links to the verified repair and leaves other edits reviewable", async ({
  page,
}) => {
  await page.goto(forge + "/?fixture=repair-verified" + proposal);
  const repairs = page.getByRole("region", { name: "Verified repairs" });
  await expect(repairs).toContainText(
    "Title · Verify a guest can retry a failed PayPal payment",
  );
  await expect(page.getByRole("button", { name: "Revise title" })).toHaveCount(0);
  await expect(
    page.getByRole("checkbox", { name: "Approve description" }),
  ).toBeEnabled();
  await repairs
    .getByRole("link", { name: /Open repair receipt for Title/ })
    .click();
  await expect(
    page.getByRole("heading", { name: "Published and verified" }),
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

test("a repair needs saved replacement evidence before it can be submitted", async ({
  page,
}) => {
  await page.goto(forge + "/" + repair);
  const title = page.getByLabel("Proposed title");
  const submit = page.getByRole("button", { name: "Submit proposal" });
  const save = page.getByRole("button", { name: "Save draft", exact: true });
  const missingQuote =
    "Add a quote under Replacement evidence, then save the draft.";

  await title.fill("Verify guest checkout");
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveAccessibleDescription(missingQuote);
  await save.click();
  await expect(page.getByText("Draft saved · revision 2")).toBeVisible();
  await expect(submit).toBeDisabled();
  await page.getByLabel("Proposal title").press("Enter");
  expect((await calls(page)).map(({ action }) => action)).not.toContain(
    "submitProposal",
  );

  await page.getByLabel("Evidence from").selectOption("confluence:3866949");
  await page.getByLabel("Exact quote").fill("Shoppers may check out as guests.");
  await page.getByRole("button", { name: "Add evidence" }).click();
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveAccessibleDescription(
    "Save your changes before submitting this proposal.",
  );
  await save.click();
  await expect(page.getByText("Draft saved · revision 3")).toBeVisible();
  await expect(submit).toBeEnabled();

  await page.getByRole("button", { name: "Remove evidence" }).click();
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveAccessibleDescription(missingQuote);
  await save.click();
  await expect(page.getByText("Draft saved · revision 4")).toBeVisible();
  await expect(submit).toBeDisabled();

  await page.getByLabel("Evidence from").selectOption("confluence:3866949");
  await page.getByLabel("Exact quote").fill("Shoppers may check out as guests.");
  await page.getByRole("button", { name: "Add evidence" }).click();
  await save.click();
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect
    .poll(async () =>
      (await calls(page)).find(({ action }) => action === "submitProposal"),
    )
    .toMatchObject({
      payload: { branchId: "repair", expectedRevision: 5 },
    });
});

test("the publication notice counts the remaining approved edits", async ({
  page,
}) => {
  await page.goto(
    forge +
      "/?fixture=multiple-publication-steps#/jira?view=workspace&record=publication&id=receipt",
  );
  await expect(
    page.getByText("These edits are approved and ready to publish.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("on hold when approval was recorded"),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open proposal" })).toBeVisible();
  await page.getByRole("button", { name: "Publish next edit" }).click();
  await expect(
    page.getByText("This edit is approved and ready to publish.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Publish approved edit" }),
  ).toBeVisible();
});

test("publication recovery waits for an explicit verification step", async ({
  page,
}) => {
  await page.goto(
    forge +
      "/?fixture=verify#/jira?view=workspace&record=publication&id=receipt",
  );
  await expect(
    page.getByText("Verification required", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Published and verified" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await expect(
    page.getByRole("heading", { name: "Published and verified" }),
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
      for (const section of [
        "History",
        "Branches",
        "Agents",
        "Reviews",
        "Settings",
      ]) {
        const nav = page
          .getByRole("navigation", { name: "Project navigation" })
          .getByRole("link", { name: section });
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
        page.getByRole("heading", { name: "Only the title can change" }),
      ).toBeVisible();
      const foreground = await page
        .locator(".kx-shell")
        .evaluate((element) => getComputedStyle(element).color);
      expect(foreground).toBe(
        theme === "dark" ? "rgb(234, 241, 252)" : "rgb(23, 43, 77)",
      );
      const contrast = await page.locator(".kx-shell").evaluate((shell) => {
        const colors = getComputedStyle(shell);
        const luminance = (token: string) => {
          const value = colors.getPropertyValue(token).trim().slice(1);
          const hex =
            value.length === 3
              ? value
                  .split("")
                  .map((digit) => digit.repeat(2))
                  .join("")
              : value;
          const rgb = [0, 2, 4].map(
            (index) => parseInt(hex.slice(index, index + 2), 16) / 255,
          );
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

test("the guided example completes without a Forge write or file exchange", async ({
  page,
}) => {
  await page.goto(forge + "/#/jira?view=help");
  await page.getByRole("link", { name: "Start guided example" }).click();
  await page
    .getByRole("button", { name: "See the requirement change" })
    .click();
  await page.getByRole("checkbox", { name: "Keep the retry check" }).check();
  await page
    .getByRole("button", { name: "Keep the check and repair the title" })
    .click();
  await page.getByRole("button", { name: "Use the sample title" }).click();
  await page.getByRole("button", { name: "See the result" }).click();
  await expect(page.getByText("Sample review complete.")).toBeVisible();
  expect(await calls(page)).toEqual([]);
});

test("an addition describes the existing text accurately", async ({ page }) => {
  await page.goto(forge + "/" + proposal);
  await expect(
    page.getByRole("heading", { name: "Text to add" }),
  ).toBeVisible();
  await expect(
    page.getByText("Existing description text stays as it is."),
  ).toBeVisible();
  await expect(
    page.getByText("This description is currently empty."),
  ).toHaveCount(0);

  await page.goto(forge + "/?fixture=empty-description" + proposal);
  await expect(
    page.getByRole("heading", { name: "Text to add" }),
  ).toBeVisible();
  await expect(
    page.getByText("This description is currently empty."),
  ).toBeVisible();
});

test("a new agent task starts from an existing branch", async ({ page }) => {
  await page.goto(forge + "/#/jira?view=agents");
  await page.getByRole("button", { name: "New agent task" }).click();
  await expect(
    page.getByRole("link", { name: "Describe the task" }),
  ).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "Branch", exact: true })
    .selectOption("nova-branch");
  await page.getByRole("link", { name: "Describe the task" }).click();
  await expect(page.getByLabel("What should Codex do?")).toBeVisible();

  await page.goto(forge + "/?fixture=empty#/jira?view=agents&task=new");
  await expect(
    page.getByRole("heading", { name: "Create a branch first" }),
  ).toBeVisible();
});

test("Overview discovers held edits, approvals and unfinished publications", async ({
  page,
}) => {
  await page.goto(forge + "/?fixture=overview-attention#/jira");
  const proposals = page.getByRole("list", {
    name: "Proposals and held edits",
  });
  await expect(proposals.getByText("1 edit on hold")).toBeVisible();
  await expect(proposals.getByText("Awaiting approval")).toBeVisible();
  await expect(
    proposals.getByRole("link", { name: "Order tracking proposal" }),
  ).toHaveAttribute("href", /record=proposal&id=unreviewed/);
  const publications = page.getByRole("list", {
    name: "Publications to finish",
  });
  await expect(publications.getByText("Awaiting publication")).toBeVisible();
  await expect(publications.getByRole("link")).toHaveAttribute(
    "href",
    /record=publication&id=receipt/,
  );
  await expect(page.getByText("Completed catalog proposal")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Open reviews", exact: true }),
  ).toHaveCount(1);
  await expect(
    page.getByRole("link", { name: "View reviews", exact: true }),
  ).toHaveCount(0);

  await page.goto(forge + "/?fixture=overview-error#/jira");
  await expect(
    page.getByText("Couldn’t check recent proposals and publications.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("No outstanding items in recent reviews"),
  ).toHaveCount(0);
});

test("a general draft keeps its evidence control aligned at narrow widths", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto(
    forge + "/?theme=dark#/jira?view=workspace&record=branch&id=nova-branch",
  );
  await page.getByText("Supporting evidence", { exact: true }).click();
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
  await past.getByRole("button", { name: "Compare source versions" }).click();
  await expect(past.locator("ins").filter({ hasText: "Exception: PayPal" })).toBeVisible();
  await past.getByRole("button", { name: "Start a follow-up" }).click();
  await expect.poll(async () => (await calls(page)).find(({ action }) => action === "followUpRecheck"))
    .toMatchObject({ payload: { publicationId: "receipt", step: 0 } });
});

test("a Jira task prepares Codex instructions with the confirmed requirement versions", async ({ page }) => {
  await page.goto(forge + "/?fixture=task-review");
  await expect(page.getByText("Nova Commerce — Product Requirements · Linked from this Jira task")).toBeVisible();
  await page.getByRole("button", { name: "Prepare Codex instructions" }).click();
  await expect(page.getByRole("heading", { name: "Agent review ready" })).toBeVisible();
  await page.getByText("Show instructions", { exact: true }).click();
  await expect(page.getByLabel("Codex instructions")).toHaveValue(/Review the requirements for NOVA-6/);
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
  const group = page.getByRole("region", { name: "Shared evidence" });
  const link = page.getByRole("button", { name: "Required · Read evidence 1", exact: true });
  await expect(link).toHaveCount(3);
  await link.first().focus();
  await page.keyboard.press("Enter");
  await expect(group.locator("[tabindex='-1']")).toBeFocused();
  await expect(group.getByRole("list", { name: "Edits citing this evidence" }).getByRole("listitem")).toHaveCount(3);
  await group.getByRole("button", { name: "Compare source versions" }).click();
  await expect(group.locator("del")).toContainText("Shoppers must sign in before checkout.");
  const ref = page.getByRole("checkbox", { name: "Approve description" });
  await ref.check();
  await expect(ref).toBeChecked();
  expect((await calls(page)).filter(({ action }) => action === "compare")).toHaveLength(1);
});
