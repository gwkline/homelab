# Console reference pages

The same fixture shows three different questions. Use the question to choose a layout. These links show fixture data only.

| Question | Desktop | Phone | Decision |
| --- | --- | --- | --- |
| What needs my attention? | [Overview](light-1280-overview.png) | [Overview](dark-390-overview.png) | Lead with ready counts and trends that keep their size while feeds load. Count confirmed exceptions in the list heading below them. Put unknown readings under a separate heading when both are present. Link the entire row to the affected resource and name the next step. |
| Which apps are ready? | [Apps](../apps/workloads-dark-1280.png) | [Apps](../apps/workloads-light-390.png) | Align counts and segments for comparison. Name the unit. On phones put the outcome below the name and keep the graphic beside the count. |
| Why is this instance struggling? | [Issues](../issues/inspector-dark-1280.png) | [Issues](../issues/inspector-light-390.png) | Count each instance once. Let the chart filter the queue. Open one inspector and return focus to the row on dismissal. |

## What to carry forward

- Use the shared page header and layout. Keep a dashboard free of collection filters. On a collection, keep the toolbar above the results and preserve its URL state across inspection.
- Reuse the same interpretation of the evidence. In the fixture, knowledge-ingest reports low availability and omits the ready count. Overview surfaces the availability warning. Apps adds the unknown count. Neither screen can infer zero ready instances.
- Keep the scope of each number visible. Overview checks observed deployments, the latest observed automation runs and machines. Issues counts affected instances, so its total can differ. The six-hour plots weight readings by capacity, leave gaps for missed samples and name the busiest machine.
- Keep routine information quiet. Reserve visual emphasis for the exception and keep raw reasons one step away. Use a short empty message when there is nothing to compare.

## Overview comparisons

| Width | Theme | Before | After |
| --- | --- | --- | --- |
| 390 | Light | [Baseline](../baseline/light-390-overview.png) | [Overview](light-390-overview.png) |
| 390 | Dark | [Baseline](../baseline/dark-390-overview.png) | [Overview](dark-390-overview.png) |
| 1280 | Light | [Baseline](../baseline/light-1280-overview.png) | [Overview](light-1280-overview.png) |
| 1280 | Dark | [Baseline](../baseline/dark-1280-overview.png) | [Overview](dark-1280-overview.png) |
