# Kinlet

[Try a review in your browser](https://ricardo-lopez-engineering.vercel.app/#kinlet) · [Install on Jira](#install-and-try)

In the standalone example, change the title requirement and see which proposed edit still qualifies for review. The example uses sample data and never connects to Jira. To try the full integration, follow the Forge installation steps below.

## How it works

Kinlet saves your Jira tasks and Confluence pages as they change. Describe a task in **Agents** and copy the instructions for your agent. The agent works from the version Kinlet saved and sends you a proposal in **Reviews**.

If an agent suggests two edits and the rule behind one changes, a reviewer can hold that field, publish the independent edit, and repair the held field using the current requirement. The final changes appear in Jira’s own history.

## Install and try

**Judge build · Kinlet 3.2.0 on Forge.** Use the installation link below for both walkthroughs.

The walkthroughs show the combined **Approve and publish 1 edit** button available on Kinlet Dev. On production 3.2.0, select **Approve 1 edit**, then **Publish 1 edit in example** in the guided example or **Publish 1 edit to Jira** in a Jira review.

1. [Install Kinlet on your Atlassian site](https://developer.atlassian.com/console/install/8b985948-8740-4b43-8bc1-ab1da77f5516?signature=AYABeKyw8uo0c7MmjMqIk%2Fq%2BuIYAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB9X7SgA05cnObTkvhYN1xbQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDNEhzAe7TPWDBVqk6wIBEIA7keQSd6CapbYmtUGdkeKKsGD9awYJ3ooCpMpwMF2EDUNbpBp%2F9PeiHpLYzLpKRCnH1ToDtNvaJyOei0kAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEaeJ%2BkdCobmSDv47DLtIySAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMGEExVBpjK5bbUYmTAgEQgDvy5cWJv19sweBbrSFr5C3xdwywv%2BBv20pRtihL1aMr7o8uQnVvR9vasue1xGfDidyWyh8RzUzmiGXFBQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAWqyfoA4bYp55SbOGUdCdOkAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwmXimEV%2FsYgm0GihwCARCAO2yT52i7N%2B%2BDNBN%2F2F87pJutoitrvTBVazhVeMuRbv%2BmP8xV9sDbTccsGcHKl%2BfdohjSFjjtL%2BQGx983AgAAAAAMAAAQAAAAAAAAAAAAAAAAAEUzfaWDF%2BR7f3KDdJAxecH%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJ7fP3BwQp3PYiPP9I8y5rXzcYsHDL7nhwOmU2kvZNiUFrM11idyb2wEX6jKXIa%2FENij303FXZ59fyqpfcaCKE8Eco%3D&product=jira&product=confluence). Sign in as a site administrator. Choose Jira, and select Confluence too if you want to review edits against a Confluence page.
2. Open any Jira project on that site. If **Kinlet** is missing from the project navigation, select **+ (Add to navigation)**, scroll past **Views** to **Apps**, select **Kinlet**, then select **Add to navigation**. Look under **More** if the new tab is outside the visible tabs.
3. In Kinlet, open **Help → Try the 2-minute example**. Select **See the requirement change**, then select **Approve description**, then select **Approve and publish 1 edit**. Select **Fix title**, choose the new requirement, write a replacement title, and select **Send for review**. The example uses sample data and requires no agent account.

## Try the same review with Codex

Use the Kinlet 3.2.0 installation from [Install and try](#install-and-try).

1. Use a Jira test project connected to Confluence. In Confluence, publish a requirements page in the project’s matching space with these sentences in separate paragraphs.

   > Only signed-in shoppers can look up their orders.
   >
   > Every payment retry must reuse the original order.

2. Create a Jira task named **Verify order lookup**. As a project administrator, open **Overview** and select **Turn on tracking for [project key]**. If tracking is already on, open the **Settings** gear and select **Check for changes** under **Tracking**. Wait for the check to finish and confirm that the task and page appear in **History**.
3. Open **Agents → Connect an agent**. Follow the site administrator instructions there to turn on Kinlet’s tools. Use **Copy** to get the MCP address shown by Kinlet. For this installation, run these commands in a terminal and select the same Atlassian site when prompted.

   ```sh
   codex mcp add kinlet --url https://mcp.atlassian.com/forge/8b985948-8740-4b43-8bc1-ab1da77f5516
   codex mcp login kinlet
   ```

4. In **Agents**, select **New agent task**. In **What should the agent do?**, ask Codex to propose a title for **Verify order lookup** based on the sign-in rule and a description based on the retry rule. Ask it to quote the exact requirement for each edit and submit the proposal through Kinlet. Select **Copy agent instructions** and paste them into Codex. To start from a specific saved version instead, open it in **History** and select **Give this version to an agent**.
5. When the proposal appears in **Reviews → To review**, replace the first Confluence sentence with “Guest shoppers can look up an order using their email and order number.” Leave the retry rule in place. Open the proposal and select **Check for updates** if it was already open. The title should be on hold, while the description should still be eligible for approval.
6. Select **Approve description**, enter a reason in **Why are you approving this?**, and select **Approve and publish 1 edit**. Wait for **Published**. If publication stops, follow the retry instructions.
7. Reopen the original proposal and select **Fix title** on the held edit. Choose the current requirement quote, write a replacement title and select **Send for review**. Open the repair proposal in **Reviews**, then approve and publish it the same way.
8. Open the Jira task from a verified result and check **Activity → History** in Jira. The description and title changes appear separately.

The active sources and actions depend on your site’s permissions. Quote matching checks the cited wording. A reviewer should read the surrounding requirement before approval. Kinlet rechecks targets and evidence before publication and reads the result back. A Jira edit made in the interval between the final check and the write can still race.

## About this project

Kinlet runs in Jira on Atlassian Forge. Forge SQL stores project versions and review records. Jira and Confluence provide the work and requirements. Forge’s Rovo MCP module exposes the tools for reading saved project versions and submitting proposals. A reviewer approves and publishes the edits in Jira.

For local development, use Node.js 24.22.3 with `nvm use`, then run `npm ci` and `npm run build:forge`. The Forge build is written to `dist/forge-ui`.

[Atlassian MCP setup](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/#connect-tools-to-third-party-ai-clients-preview) · [Privacy notice](https://gist.github.com/martelaxe/9201f209af929afa740da7575320136f)
