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
