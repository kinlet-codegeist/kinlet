# Full walkthrough: review a real change

In this walkthrough, an agent proposes two edits to a Jira task. You then change one requirement in Confluence, publish the edit that is still right, and fix the other one.

To see the idea first without any setup, open **Help → Try the 2-minute example** in Kinlet.

> [!IMPORTANT]
> This walkthrough changes a real Jira task. Use a test project.

## Before you start

You need:

- Kinlet [installed](../README.md#install-and-try) for both **Jira** and **Confluence** on the same site
- Codex or Claude Code [connected to Kinlet](../README.md#connect-an-agent)
- A Jira project you administer
- A Confluence space **with the same key as the Jira project**. If your project key is `SHOP`, the space key must be `SHOP`.

The steps use the task key **SHOP-1**. Replace it with your own.

## 1. Create the task and its requirements

1. In Jira, create a task.
   - Title: `Verify order lookup`
   - Description: `Check that shoppers can find their orders after checkout.`
2. In the matching Confluence space, publish a page titled `Order lookup requirements` with these two paragraphs:

   ```text
   Only signed-in shoppers can look up their orders.

   Every payment retry must reuse the original order.
   ```

3. In your Jira project, open **Kinlet → Overview** and select **Turn on tracking**. If tracking is already on, skip this step.
4. Open **History** and check that it includes both the task and the page. If one is missing, open **Settings** and select **Check for changes**.

## 2. Ask the agent for two edits

1. Open **Agents → New agent task**.
2. Under **What should the agent do?**, paste this request with your task key:

   ```text
   Propose two edits to SHOP-1 using Order lookup requirements.
   Base the title only on the sign-in rule.
   Keep the existing description and append a check based only on the payment retry rule.
   Quote the exact sentence for each edit separately.
   Submit one proposal through Kinlet for review.
   Leave Jira and Confluence unchanged.
   ```

3. Select **Copy agent instructions** and paste them into a new Codex or Claude Code session.
4. When the agent finishes, open **Reviews** and select the proposal. Both edits should say **Ready for review**, and each should quote a different sentence. Don't approve anything yet.

## 3. Change one requirement

1. On the Confluence page, replace the first sentence and publish the page. Leave the second sentence as it is.

   ```text
   Guest shoppers can look up an order using their email and order number.
   ```

2. Go back to the proposal in Kinlet and open it again. If it's still open, select **More proposal actions (…) → Check for changes**.

The title is now **On hold**, because the rule it quotes is gone. The description is still **Ready for review**.

## 4. Publish the edit that is still right

1. Under the description, read **Also changed on this page**. The only change is the lookup rule, so it doesn't affect payment retries.
2. Check **Approve description**.
3. Enter a reason, such as `The payment retry rule hasn't changed.`
4. Select **Approve and publish 1 edit**.

Kinlet updates the description in Jira, then reads the task back to confirm it. The title hasn't changed.

## 5. Fix the other edit

1. Select **Return to review**, then **Fix title**.
2. Pick the new guest lookup rule.
3. Enter the new title: `Verify guests can look up an order by email and order number`
4. Select **Send for review**.
5. In the new proposal, check **Approve title**, enter a reason, and select **Approve and publish 1 edit**.

## 6. Check the result

Select **Open in Jira**, then open **Activity → History** on the task. You should see two separate updates, one to the description and one to the summary (Jira's name for the title).

If your site has Rovo, ask the **Kinlet Decision Assistant**: “Why did we approve the last change to SHOP-1?”

## If something doesn't work

| Problem | What to do |
| --- | --- |
| The Confluence page isn't in **History** | Check that the space key matches the Jira project key and that Kinlet is installed for Confluence. Then select **Settings → Check for changes**. |
| The agent can't find Kinlet's tools | Ask a site administrator to turn them on in Atlassian Administration. See [Connect an agent](../README.md#connect-an-agent). |
| The title isn't on hold after you change the page | Check that the Confluence page was published, not just saved as a draft. Then use **Check for changes** in the proposal. |
| Publishing stops partway | Follow the message on the screen. Kinlet checks what already reached Jira before it tries again. |
