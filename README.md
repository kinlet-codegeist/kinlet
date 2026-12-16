# Kinlet

**Review the Jira edits your AI agents propose, before they reach Jira.**

AI agents such as Codex and Claude Code can read your requirements in Confluence and update your Jira tasks. The problem starts when a requirement changes while those edits are waiting for approval. Some of them are now wrong and others are still fine, but nothing in Jira tells you which is which.

Kinlet is a Jira app that tells you. Agents send their edits to Kinlet instead of changing the task, and quote the requirement behind each one. If a quoted requirement changes, Kinlet puts that edit on hold. You publish the edits that are still right and fix only the ones that aren't.

[Install](#install-and-try) · [Connect an agent](#connect-an-agent) · [Full walkthrough](docs/live-walkthrough.md) · [Permissions and data](#permissions-and-data)

## An example

A team keeps its checkout rules on a Confluence page. An agent reads the page and proposes two edits to the Jira task NOVA-6. Before anyone approves them, a product manager changes one rule: shoppers no longer need to sign in.

| Edit the agent proposed | Rule it quotes | After the page changes | In Kinlet |
| --- | --- | --- | --- |
| New title: “Verify payment retries after shopper sign-in” | “Shoppers must sign in before checkout.” | The rule was replaced | **On hold** |
| Added to the description: “A failed payment can be retried on the same order without a duplicate charge.” | “Every payment retry must reuse the original order.” | The rule is the same | **Ready for review** |

The reviewer sees both edits on one screen:

<img src="docs/images/review.png" width="640" alt="A Kinlet review. The title is on hold because the rule it quotes changed. The description is ready for review, with the page's other changes listed under its quote.">

They publish the description, then select **Fix title** to write a new title based on the new rule. Without Kinlet, they would have to recheck both edits by hand or ask the agent to start over.

## How it works

1. **Kinlet follows your project.** When a project or Jira admin turns on tracking, Kinlet saves a version of each of its Jira tasks and of each page in the matching Confluence space. It saves a new version whenever one changes.
2. **An agent proposes edits.** You describe the edits you want in Kinlet and give that request to your agent. The agent reads the saved versions and sends back a proposal: a set of edits to a task's title, description or priority. Kinlet's instructions ask it to quote the exact sentence each edit relies on.
3. **Kinlet checks every quote.** It looks for each quoted sentence on the current page. If the sentence is gone or has changed, the edit goes on hold and can't be approved. If the rest of the page changed, Kinlet shows you what else is different.
4. **You decide.** Select the edits you want, say why, and publish. Kinlet checks the quotes once more, updates Jira, then reads the task back to confirm the change is there.

Agents can read and propose. They have no Kinlet tool for approving or publishing.

Kinlet also keeps the record. **History** shows how tasks and pages changed, and every published edit keeps its reason and who approved it. On sites with Rovo, anyone can ask the **Kinlet Decision Assistant** “Why did we approve the last change to NOVA-6?”

## Install and try

You need to be a site administrator to install Kinlet.

1. [Install Kinlet on your Atlassian site][install]. Choose **Jira**. To use your own requirements from Confluence, install it for **Confluence** on the same site too.
2. Open a Jira project and select the **Kinlet** tab. If you don't see it, look under **More**, or select **+** at the end of the tabs and add **Kinlet** from the **Apps** section.
3. Select **Try the 2-minute example**. If the project already uses Kinlet, you'll find it under **Help**.

The example walks you through the checkout review described above. It uses sample data in your browser, so you don't need an agent or a Confluence page, and nothing is written to Jira.

## Connect an agent

Kinlet works with agents that support the Model Context Protocol (MCP), the standard way to give an AI agent access to other tools.

1. A site administrator opens **Atlassian Administration → Apps → Sites → your site → Connected apps → Kinlet → View app details** and turns on Kinlet's tools.
2. Add Kinlet to your agent.

   **Codex**

   ```sh
   codex mcp add kinlet --url https://mcp.atlassian.com/forge/8b985948-8740-4b43-8bc1-ab1da77f5516
   codex mcp login kinlet
   ```

   **Claude Code**

   ```sh
   claude mcp add --transport http kinlet https://mcp.atlassian.com/forge/8b985948-8740-4b43-8bc1-ab1da77f5516
   ```

   Then run `/mcp` in Claude Code to sign in.

3. Sign in with Atlassian and choose the site where you installed Kinlet.

Open **Agents → Ask an agent** in Kinlet, describe the edits you want, and select **Copy agent instructions**. Paste them into your agent. Its proposal appears under **Reviews**.

The [full walkthrough](docs/live-walkthrough.md) takes you through a complete review with a real Jira task and Confluence page.

| Tool | What the agent can do with it |
| --- | --- |
| `kinlet-open-project-run` | Start the request you wrote in Kinlet |
| `kinlet-read-project-context` | Read the saved tasks and pages for that request |
| `kinlet-save-project-draft` | Save a draft edit with its quotes |
| `kinlet-submit-project-proposal` | Send the draft to you for review |
| `kinlet-read-decision` | Read the latest published review of a Jira task |
| `kinlet-find-project-decisions` | Search past approval reasons |

## Permissions and data

- **Your Atlassian permissions still apply.** Kinlet checks that you can open a task or page before showing it. To publish an edit, you need permission to edit that task.
- **Tracking uses the access of the admin who turned it on.** Kinlet follows the Jira project and the Confluence space with the same key. For example, the project `SHOP` goes with the space `SHOP`.
- **Data stays with Atlassian.** Kinlet runs on Atlassian Forge and stores saved versions, proposals and approval reasons in Forge SQL. It has no servers of its own.
- **Connected agents receive what they read.** If you connect Codex, Claude Code or another agent, the text it reads goes to that provider.

See the [privacy notice](https://gist.github.com/martelaxe/9201f209af929afa740da7575320136f) for details.

## What Kinlet doesn't do

- **It doesn't judge meaning.** Kinlet checks that a quoted sentence is still on the page, not that it still applies. A rule can stay in place while someone adds an exception below it. That is why Kinlet shows the page's other changes and leaves the decision to you.
- **It can only check what was quoted.** Kinlet's instructions ask the agent to quote a sentence for every edit, but an agent can leave one out. Kinlet then has nothing to compare, so it marks the edit “No requirement quoted” and you check it yourself.
- **It doesn't block other routes into Jira.** Kinlet only reviews edits sent through Kinlet. An agent with its own write access to Jira can still change a task directly.
- **It doesn't lock the task.** Someone could edit the same task in the moment between Kinlet's last check and its update.

## Development

Kinlet is a React and TypeScript app on [Atlassian Forge](https://developer.atlassian.com/platform/forge/). It uses Forge SQL for storage, the `rovo:mcp` module for agent tools, and the `rovo:agent` module for the Decision Assistant.

You need Node.js 24.22.3, the version in `.nvmrc`.

```sh
nvm use
npm ci
npm test
npm run build:forge
```

The build goes to `dist/forge-ui`.

## Get help

[Open an issue](https://github.com/kinlet-codegeist/kinlet/issues) if something doesn't work or isn't clear.

[install]: https://developer.atlassian.com/console/install/8b985948-8740-4b43-8bc1-ab1da77f5516?signature=AYABeKyw8uo0c7MmjMqIk%2Fq%2BuIYAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB9X7SgA05cnObTkvhYN1xbQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDNEhzAe7TPWDBVqk6wIBEIA7keQSd6CapbYmtUGdkeKKsGD9awYJ3ooCpMpwMF2EDUNbpBp%2F9PeiHpLYzLpKRCnH1ToDtNvaJyOei0kAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEaeJ%2BkdCobmSDv47DLtIySAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMGEExVBpjK5bbUYmTAgEQgDvy5cWJv19sweBbrSFr5C3xdwywv%2BBv20pRtihL1aMr7o8uQnVvR9vasue1xGfDidyWyh8RzUzmiGXFBQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAWqyfoA4bYp55SbOGUdCdOkAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwmXimEV%2FsYgm0GihwCARCAO2yT52i7N%2B%2BDNBN%2F2F87pJutoitrvTBVazhVeMuRbv%2BmP8xV9sDbTccsGcHKl%2BfdohjSFjjtL%2BQGx983AgAAAAAMAAAQAAAAAAAAAAAAAAAAAEUzfaWDF%2BR7f3KDdJAxecH%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJ7fP3BwQp3PYiPP9I8y5rXzcYsHDL7nhwOmU2kvZNiUFrM11idyb2wEX6jKXIa%2FENij303FXZ59fyqpfcaCKE8Eco%3D&product=jira&product=confluence
