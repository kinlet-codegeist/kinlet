import { expect, test, type Page } from "@playwright/test";

const forge = "http://127.0.0.1:15176/";
const proposal = "#/jira?view=workspace&record=proposal&id=proposal";
const fix = "#/jira?view=workspace&record=branch&id=repair&from=review";
const publish = "#/jira?view=workspace&record=publication&id=receipt";

const screens = [
  ["?fixture=empty#/jira", "Keep the agent edits that still hold."],
  ["?fixture=member#/jira", "Ask a project or Jira admin to turn on tracking."],
  ["?fixture=syncing#/jira", /Saving the first versions/],
  ["#/jira", "Overview"],
  ["?fixture=overview-attention#/jira", "Changed requirements"],
  ["?fixture=unfinished-publish#/jira", "Approved, not published yet"],
  ["?fixture=overview-error#/jira", "Couldn't load reviews."],
  ["?fixture=guided-offline#/jira?example=guided", "Step 1 of 4"],
  ["?fixture=overview-attention#/jira?view=project-reviews", "To review (2)"],
  [proposal, "1 on hold"],
  ["?fixture=target-conflict" + proposal, "Changed in Jira"],
  ["?fixture=no-quote" + proposal, "No requirement quoted. Check this edit yourself."],
  ["?fixture=shared-evidence" + proposal, "Shared requirements"],
  ["?fixture=repair-verified" + proposal, "Published fixes"],
  [fix, "Fix title · NOVA-6"],
  ["?fixture=agents#/jira?view=agents", "Requests"],
  ["#/jira?view=workspace&record=session&id=nova-run", "Give this to your agent"],
  ["#/jira?view=workspace&record=branch&id=nova-branch", "Draft"],
  ["?fixture=empty#/jira?view=agents&task=new", "Turn on tracking so Kinlet can save your tasks and pages first"],
  ["?fixture=empty-project#/jira", "Start here"],
  ["?fixture=empty-project#/jira?view=agents&task=new", "Your Jira project is empty"],
  ["?fixture=member#/jira?view=agents&task=new", "Ask a project or Jira admin to turn on tracking first."],
  ["#/jira?view=history", "Checkout sign-off"],
  ["?fixture=unreadable-history#/jira?view=history", "1 changes to tasks or pages you can't open are hidden."],
  ["#/jira?view=workspace&record=checkpoint&id=recorded-nova", /Whole project ·/],
  ["#/jira?view=settings", "Check for changes"],
  ["?fixture=member#/jira?view=settings", "A project or Jira admin can change these settings."],
  ["#/jira?view=help", "Try the 2-minute example"],
  [publish, "1 edit approved, not published yet"],
  ["?fixture=unfinished-publish" + publish, "Review 1 edit on hold"],
  ["?fixture=verify" + publish, "Check what reached Jira"],
  ["?fixture=verified" + publish, "NOVA-6 description updated in Jira."],
  ["?fixture=task-review", "Copy agent instructions"],
  ["?fixture=task-review-jira", "Copy agent instructions"],
] as const;

function route(path: string, theme: string) {
  const url = new URL(path, forge);
  url.searchParams.set("theme", theme);
  return url.href;
}

async function inspect(page: Page) {
  return page.locator(".kx-shell").evaluate((shell) => {
    const banned = /\b(?:sources?|recorded|project state|exports?|retention|runs?|context|evidence|tickets?|revisions?|branch(?:es)?|MCP)\b/i;
    const allowedRadii = new Set(["0px", "6px", "10px", "50%"]);
    const failures = new Set<string>();
    for (const el of shell.querySelectorAll("*")) {
      if (!el.getClientRects().length) continue;
      const style = getComputedStyle(el);
      if (style.visibility !== "visible" || style.opacity === "0") continue;
      const description = el.tagName + "." + (el.getAttribute("class") ?? "");
      for (const radius of [style.borderTopLeftRadius, style.borderTopRightRadius,
        style.borderBottomLeftRadius, style.borderBottomRightRadius]) {
        if (!allowedRadii.has(radius)) failures.add(description + " radius: " + radius);
      }
      for (const node of el.childNodes) {
        const copy = node.nodeType === Node.TEXT_NODE ? node.textContent?.trim() : undefined;
        if (!copy) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        if (!range.getClientRects().length) continue;
        if (parseFloat(style.fontSize) < 12) failures.add(copy + " font: " + style.fontSize);
        if (el.closest('[aria-hidden="true"]')) continue;
        const word = copy.match(banned)?.[0];
        if (word && !(word.toUpperCase() === "MCP" && el.closest(".kx-connect-agent")))
          failures.add("Wording: " + copy);
        if (/^·\s*\S/.test(copy)) failures.add("Leading dot: " + copy);
      }
      if (/^H[1-6]$/.test(el.tagName) && /\bpublication\b/i.test(el.textContent ?? ""))
        failures.add("Heading: " + el.textContent);
      if (el.matches(".kx-status, .badge") &&
        (el.textContent?.trim().startsWith("·") || getComputedStyle(el, "::before").content.includes("·")))
        failures.add("Badge starts with a dot: " + el.textContent);
      if (el.matches('[role="alert"]') && /\bTry again\b[\s\S]*\bTry again\b/i.test(el.textContent ?? ""))
        failures.add("Repeated retry: " + el.textContent);
    }
    for (const list of shell.querySelectorAll("ul, ol")) {
        for (const row of list.querySelectorAll(":scope > li")) {
        const action = row.querySelector(".kx-row-action");
        if (!action || !action.getClientRects().length) continue;
        const label = action.textContent?.trim();
        if (!label) continue;
        failures.add("Text row action: " + label);
      }
    }
    return [...failures];
  });
}

for (const theme of ["light", "dark"]) {
  test("judge screen styling and wording · " + theme, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    const failures: string[] = [];
    for (const [path, ready] of screens) {
      await test.step(path, async () => {
        await page.goto(route(path, theme));
        try {
          await expect(page.getByText(ready, { exact: typeof ready === "string" }).first()).toBeVisible({ timeout: 2500 });
        } catch {
          failures.push(path + " did not display " + ready);
          return;
        }
        const shell = page.locator(".kx-shell");
        await expect(page.locator("html")).toHaveAttribute("data-color-mode", theme);
        expect(await shell.locator(".button-primary:visible").count()).toBeLessThanOrEqual(1);
        await shell.locator("details").evaluateAll((items) =>
          items.forEach((item) => {
            (item as HTMLDetailsElement).open = true;
          }),
        );
        expect(await shell.locator(".button-primary:visible").count()).toBeLessThanOrEqual(1);
        failures.push(...(await inspect(page)).map((problem) => path + " " + problem));
      });
    }
    expect(failures).toEqual([]);
  });

  test("approval dock clears the last edit card · " + theme, async ({ page }) => {
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(route(proposal, theme));
      const dock = page.locator(".kx-approval-dock");
      const lastEdit = page.locator(".kx-review-field").last();
      await expect(dock).toBeVisible();
      await expect(dock).toHaveCSS("position", "sticky");
      await lastEdit.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await expect.poll(async () => {
        const [card, bar] = await Promise.all([lastEdit.boundingBox(), dock.boundingBox()]);
        return !!card && !!bar && card.y >= 0 && card.y + card.height <= bar.y + 1 && bar.height <= 84;
      }).toBe(true);
      await page.setViewportSize({ width, height: 699 });
      await expect(dock).toHaveCSS("position", "static");
    }
  });
}
