# Kinlet

Kinlet helps software teams review Jira edits proposed by AI agents. When a Confluence rule changes, you can keep the edits that still apply and fix only the affected fields.

[Install on Jira](#install-and-try) · [Review with Codex](#try-the-same-review-with-codex)

## How it works

Kinlet saves versions of tracked Jira tasks and Confluence pages. An agent reads a saved version and proposes edits with a separate quote for each field. Kinlet checks each quote against the current page. If a required quote changes, Kinlet puts that edit on hold. A reviewer decides which edits to publish.

## Install and try

1. [Install Kinlet on your Atlassian site][install] as a site administrator. Choose **Jira** for the guided example. To run the live Codex walkthrough too, select **Confluence** on the same site.
2. Open a Jira project and select **Kinlet**. Check **More** if the tab is hidden. If you also see **Kinlet Dev**, choose **Kinlet**.

If the tab is missing, select **+ (Add to navigation)**, scroll past **Views** to **Apps**, then select **Kinlet → Add to navigation**.

### Guided example in Jira

Open **Help → Try the 2-minute example**. This walkthrough uses sample ticket **NOVA-6** in your browser. It requires no tracking, Confluence connection or agent account. Nothing is written to Jira.

1. Select **See the requirement change**. Guest checkout is now allowed. The sign-in title goes on hold, but the payment retry rule still matches.
2. Check **Approve description**, review the prefilled reason, then select **Approve and publish 1 edit**.
3. Select **Fix title**. Confirm the selected rule reads “Shoppers may check out as guests.” In **New title**, enter *Verify guest checkout payment retries* and select **Send for review**.

**Sample review complete** shows **1 edit kept · 1 edit fixed**. The example ends when you send the repair for review.

## Try the same review with Codex

**This walkthrough changes a real Jira task.** Use a test project where you can edit tasks and publish pages in the matching Confluence space. Install Kinlet for both products. Replace **SHOP-1** with your own task key.

### Prepare the sources

1. Create a Jira task titled **Verify order lookup** with the description “Check that shoppers can find their orders after checkout.”
2. Publish a Confluence page titled **Order lookup requirements** with these sentences in separate paragraphs.

   > Only signed-in shoppers can look up their orders.
   >
   > Every payment retry must reuse the original order.

3. Ask a **Jira project administrator** to open **Kinlet → Overview** and select **Turn on tracking** for the project. A site administrator may still need project permissions. If tracking is already on, use **Settings → Tracking → Check for changes**. Wait until **History** shows both the task and the page.

### Connect Codex and submit a proposal

1. Ask a **site administrator** to open **Atlassian Administration → Apps → Sites → your site → Connected apps → Kinlet → View app details** and enable Kinlet’s tools.
2. In Kinlet, open **Agents → Connect an agent** and check the MCP address. For the [production installation][install], run these commands with the [Codex CLI](https://developers.openai.com/codex/mcp/). If another connection already uses `kinlet`, choose a different name in both commands.

   ```sh
   codex mcp add kinlet --url https://mcp.atlassian.com/forge/8b985948-8740-4b43-8bc1-ab1da77f5516
   codex mcp login kinlet
   ```

   For Claude Code, use the same MCP address.

   ```sh
   claude mcp add --transport http kinlet https://mcp.atlassian.com/forge/8b985948-8740-4b43-8bc1-ab1da77f5516
   ```

3. When prompted, authorize the same Atlassian site with an account that can read both sources.
4. In **Agents → New agent task**, enter this request in **What should the agent do?** Replace SHOP-1 with your task key.

   > Propose two edits to SHOP-1 using Order lookup requirements. Base the title only on the sign-in rule. Keep the existing description and append a check based only on the payment retry rule. Quote the exact sentence for each edit separately. Submit one proposal through Kinlet for review. Leave Jira and Confluence unchanged.

5. Select **Copy agent instructions** and paste them into a new Codex session. Wait for the proposal in **Reviews → To review**. Confirm that each field cites its own sentence before changing the page.

### Change one rule and check the result

1. Replace only the first sentence in Confluence with “Guest shoppers can look up an order using their email and order number.” Publish the page. Keep the retry sentence unchanged.
2. Reopen the proposal. If it is already open, use **More proposal actions (…) → Check for changes**. The title should be **On hold** and the description **Ready for review**. If the change is missing, check the published page, run **Settings → Tracking → Check for changes**, and refresh the review.
3. Under the description, read **Also changed on this page**. It shows what else was edited, so you can check that the payment retry rule still applies. Select **Compare page versions** for the full comparison.

   > “Quote still matches” means the cited wording still occurs on the page. The sentence might sit under “Archived rules” or have a new exception. Read the surrounding text before you approve.

4. Check **Approve description**. In **Why are you approving this?**, enter “The payment retry rule hasn’t changed.” Select **Approve and publish 1 edit**. Wait for **Published** and **1 verified change**.
5. Select **Return to review** or reopen the original proposal. Select **Fix title**, choose the new guest lookup quote, and enter *Verify guests can look up an order by email and order number*. Select **Send for review**.
6. In the repair proposal, check **Approve title** and enter “Matches the new guest lookup rule.” Select **Approve and publish 1 edit**. Wait for the verified result.
7. Select **Open in Jira** and look under **Activity → History**. You should see separate updates to **Description** and **Summary** (the task title).

If Rovo is available, ask **Kinlet Decision Assistant** “Why was the last change to SHOP-1 approved?” using your own task key.

**If publication stops**, follow the recovery prompt to check what reached Jira before retrying. Kinlet rechecks the evidence and target fields before publishing and reads the result back. Another person can still edit Jira between the final check and the write.

## About this project

Kinlet runs in Jira on Atlassian Forge. Forge SQL stores project versions and review records. Forge’s `rovo:mcp` module lets agents read saved context, save drafts and submit proposals through Atlassian MCP. Reviewers approve and publish in Jira.

### Local development

Use Node.js 24.22.3 from `.nvmrc`. Run these commands from the repository root.

```sh
nvm use
npm ci
npm test
npm run build:forge
```

The Forge build is written to `dist/forge-ui`.

[Atlassian MCP setup](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/#connect-tools-to-third-party-ai-clients-preview) · [Privacy notice](https://gist.github.com/martelaxe/9201f209af929afa740da7575320136f)

[install]: https://developer.atlassian.com/console/install/8b985948-8740-4b43-8bc1-ab1da77f5516?signature=AYABeKyw8uo0c7MmjMqIk%2Fq%2BuIYAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB9X7SgA05cnObTkvhYN1xbQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDNEhzAe7TPWDBVqk6wIBEIA7keQSd6CapbYmtUGdkeKKsGD9awYJ3ooCpMpwMF2EDUNbpBp%2F9PeiHpLYzLpKRCnH1ToDtNvaJyOei0kAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEaeJ%2BkdCobmSDv47DLtIySAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMGEExVBpjK5bbUYmTAgEQgDvy5cWJv19sweBbrSFr5C3xdwywv%2BBv20pRtihL1aMr7o8uQnVvR9vasue1xGfDidyWyh8RzUzmiGXFBQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAWqyfoA4bYp55SbOGUdCdOkAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwmXimEV%2FsYgm0GihwCARCAO2yT52i7N%2B%2BDNBN%2F2F87pJutoitrvTBVazhVeMuRbv%2BmP8xV9sDbTccsGcHKl%2BfdohjSFjjtL%2BQGx983AgAAAAAMAAAQAAAAAAAAAAAAAAAAAEUzfaWDF%2BR7f3KDdJAxecH%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJ7fP3BwQp3PYiPP9I8y5rXzcYsHDL7nhwOmU2kvZNiUFrM11idyb2wEX6jKXIa%2FENij303FXZ59fyqpfcaCKE8Eco%3D&product=jira&product=confluence
