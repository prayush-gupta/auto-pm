# Review each document from start to finish

Use this walkthrough after the brief has been accepted. The library example uses a fictional policy. Newer journeys can include a separate review of screen behavior. Follow the stages actually offered by your Feature.

## Thesis — decide whether the problem is worth solving

Start with the original request, people affected and any evidence of the problem. Read the proposed outcome before the suggested solution. “Reduce calls for routine renewals” states an outcome. “Build a button” only names one possible solution.

- Identify who experiences the difficulty, how they handle it today and what should improve.
- Check what is excluded. The library wants routine loans only. Returning books, paying fines and changing staff permissions are separate decisions.
- Ask what would count as success and how the team would know. Mark guessed numbers as assumptions. Request a source for any claimed baseline.
- Check whether the described solution works for the intended audience. Ask who still needs help from a staff member.

Approve when the problem, audience, evidence and boundaries are clear. Keep a disputed outcome open. Later documents will otherwise describe a different product with great precision.

## Functional — decide what must happen

Read this document as a set of promises to the user. For each action, identify who may perform it, what must already be true, what changes and what stays unchanged.

- Start with an eligible loan due 10 May. One permitted weekly renewal should display 17 May and retain that date after reopening the record.
- Try a reserved book. The reader should receive an explanation and the old date should remain. Check whether a different rule applies to staff.
- Try the same action twice. Ask which date will be saved and whether a second message will be sent.
- Imagine the connection fails after the request is sent. The reader needs a way to confirm the recorded outcome before trying again.

Reject vague phrases such as “handle errors appropriately”. Ask for the visible result and the stored result. If the policy cannot answer an exception, send the question to the rule owner before accepting the promise.

## User experience — decide what people see and do

Use approved drawings and a current example of any shared screen element. Ask the designer to demonstrate the entire path from the list of loans through the confirmation and back to the updated list.

- Compare the initial date, action label, waiting indication and final date. Check that the reason for a refusal is readable without relying on color.
- Inspect an empty list, an expired sign-in, a slow reply and a phone-sized screen. Ask how a keyboard user moves through the action and returns to the list.
- If a reference changes, save the new example deliberately and compare it with what reviewers accepted. Check which work depends on the changed screen.

The decision should identify the exact screens and states accepted. Work that does not depend on these screens can have a different readiness decision.

## Technical — ask who owns each change

A technical plan explains how the product keeps the promises in the functional document. You can review it by asking the owner to describe the path of one request without asking you to read code.

- Which part knows the current due date? Which part is allowed to change it? What prevents another user from changing someone else’s loan?
- What happens if a staff member records a reservation while the reader is renewing? Ask which action takes precedence and who agreed that rule.
- What if the saved date changes but the reply is lost? Ask how the screen recovers the true value without extending the loan again.
- Which shared pieces must already work? Compare the written dependencies with the arrows in the drawing and the proposed plan.

If a diagram is missing, give the author the page and the two items you expected to be connected. Ask to see the corrected preview. Confirm the plan names the version and shared services it depends on before accepting it.

## Project Management — decide the delivery order

Read this page beside the approved commitments. Draw a line from each promise to a planned job and from each job to the evidence a reviewer will receive.

- Separate common starting work from work unique to renewals. Identify which jobs can happen together and which must wait.
- Ask who is responsible for a disputed rule, who can approve work and who confirms the result.
- Check the timeline for review time, correction time and unavailable dependencies. Treat a date that depends on an unsettled choice as provisional.
- Check that the plan includes tests for refusal, repeat requests and recovery. Confirm who will verify the eventual release.

When the plan is accepted, check the publication destination and the next required planning action. An accepted page does not itself create external work items.

## A change after publication

Suppose the owner now permits two renewals. First record a change request and assess which decisions are affected. The functional example needs a third attempt that is refused. Screen wording must reflect the remaining allowance. The technical owner must confirm how repeated actions are counted. The planner must include the revised tests and identify work already delivered.

Compare each changed page with its published copy. Recheck dependent approvals and links. Close the request only after the updated records and demonstrated result agree.
