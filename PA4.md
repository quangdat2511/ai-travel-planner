# PA4

## Promotional posts and the planning agent

The application has no promotional-post feature or post data source wired into the planning
agent. Place search reads the checked place catalog, and menu and travel lookups use the place
dataset. The remaining tools provide session-scoped interests and visit history, weather, cost
calculation, and validation. The agent has no post or feed reader.

The fake-model test in [agent-loop.test.ts](apps/api/test/unit/agent-loop.test.ts) checks the
complete set of tools exposed during schedule generation. It attempts to call a promotional-post
reader and expects an `unknown_tool` response. In the same turn, a place search returns a known
place from the checked dataset.

## Where we stop it

**Who bears the cost of a bad plan?** The member with the lowest cap has the least room for
unexpected spending. In our team eval case `t01`, the three travelers' schedule cost 40,000 VND
each (120,000 VND in total), with a lowest cap of 150,000 VND and a 700,000 VND group budget. In the
Save contract test, a member's manual edit adds an 80,000 VND meal against a 50,000 VND cap. If
the group followed that draft, the member would spend 30,000 VND more than they agreed to. A
closed venue or an unrealistic travel gap would also cost the travelers time.
[Team requests](eval/team-requests.jsonl) · [Team eval report](runs/team/report.txt)

**How do we detect a bad plan?** The backend checks that places and menu items exist, stops fit
opening hours, travel fits the gaps, spending fits the member and group limits, and outdoor stops
avoid hours with rain probability above 60% in the forecast. Our committed dev and team evals
found zero violations across 12 and 3 plans respectively. In the HTTP contract suite, Save refuses
six deliberate invalid submissions covering V1–V5. It also refuses the separately edited
80,000 VND draft with V4 when the user sends Save without a replacement schedule. A separate
case refuses Save with V5 when the latest forecast rises from 15% to 80% for an outdoor stop.
The second member still cannot see the draft after either refusal.
[Dev eval report](runs/dev/report.txt) · [Team eval report](runs/team/report.txt) ·
[Contract tests](apps/api/test/contract/plans.contract.test.ts)

**Where do we intervene?** At the place list, the creator can pin or remove places before the
agent builds any schedule. At Save, the creator has the full itinerary and spending breakdown,
including their own edits. The backend revalidates that schedule against the group's current caps
and the latest forecast, then shares it only after Save succeeds. If a draft changes during Save,
the creator reviews it again before sharing. Requiring approval for every tool call would interrupt
read-only lookups and calculations without giving the member a decision about the trip. Approval
at each stop would fragment the review because travel gaps and total spending depend on multiple
stops.
[Plan API contract](docs/contract/plans.md)
