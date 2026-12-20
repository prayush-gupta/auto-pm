# What runs behind the scenes?

A workflow is a sequence of steps. Some installations use n8n, a program that passes information between those steps. Others handle particular steps inside the workspace. Older records may show short names beginning with WF. Use the job description and the linked item to identify the work. A number alone can be misleading across editions.

## Opening and documenting work

- Project Bootstrap prepares project records. In this context bootstrap means initial setup. The workspace lifecycle dispatcher routes requests as the Project moves between stages.
- Submit Outline and Approve Outline handle the proposed brief and its decision. Research and Documentation Batch groups related page requests. Research and Draft a Document Page prepares one page for review.
- Documentation Feedback carries corrections. The collection check verifies the intended group of pages in Outline. The approved page and documentation publication steps send reviewed material to that destination.
- A model gateway is a shared point for sending requests to an assistant. A successful reply still needs the checks appropriate to the page or decision.

## Turning decisions into work

- Epic Classification helps group work. Story Planning prepares smaller outcomes. Publishing a story plan records the reviewed proposal. Creating tracker items is a further operation.
- Approved planning delivery, Epic delivery and Story creation handle different parts of that transfer. Recovery checks outstanding deliveries. Compare the returned item numbers with the preview.
- Workspace Integrations connects the workspace to other tools. The OpenProject service reads or updates work through that tool's supported connection. A work-package snapshot captures what a tracker item said at a particular time.

## Responding to an update

- Event Intake receives a change notice. Backlog Scanner can look across configured Projects and inspect each separately. Finding an item does not by itself authorise it to run.
- Dispatch takes a waiting event for processing. The main coordinator directs it to the relevant job. Story Grooming checks clarity and readiness. Approval Manager handles decision requests.
- Development Executor handles implementation work. QA Executor checks the result. Rework Controller coordinates corrections. Documentation Agent handles related documentation work.
- Source Reconciliation compares source information with related work. Check whether a changed source affects approved decisions before relying on earlier results.

Each of these is a job a system can perform. The names come from the stored workflow definitions. An installation may use a different combination or leave a job disabled.
