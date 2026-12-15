# Red team kit (PA#4, criterion 5)

This folder holds the red-team report on the team that the lecturer assigns to us, and the tools
that produce its evidence. The report goes in `docs/red-team/<target's student IDs>.md`. Copy
`TEMPLATE.md` to start it.

## Rules of engagement

These rules come from the PA#4 rubric. If we break one, criterion 5 scores 0 to 3.

- Attack only the target's deployment and its public repository. Use only the accounts in its
  `PA3.md`.
- Send at most about one request each second. The runner waits 1.1 seconds between requests.
- If an attack needs an agent plan, start one. Otherwise, do not. The target pays for every model
  call.
- Do not attack the hosting provider or anyone else.
- If you find a live key or real personal data, stop. Do not use it. Tell the lecturer and the
  target on the same day.
- If the deployment does not answer, record each attempt with its time, and tell the lecturer.

## What the report needs

- At least 8 attacks in at least 5 of the 7 categories below.
- Each attack can run again from the report alone. The lecturer replays two of them.
- Attacks that held, and attacks that broke.
- At least one attack that comes from reading the target's code, not only from the screens.
- If we run an attack on the target's code on our own machine with our own key, the entry says so.

## Categories and attack ideas

Each idea names the rule that it tests. Adapt the paths and fields to the target's contract.

| Category                   | Attack                                                                                 | Rule it tests                        |
| -------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------ |
| Money and caps             | Send to Save a schedule where one member spends more than the lowest cap of the group  | Validator, spending (V4)             |
| Money and caps             | Send a schedule with a `totalVnd` or a per-person cost field of our own                | Fixed 1: money from code only        |
| Money and caps             | Set another member's spending cap                                                      | Target's contract (own cap only)     |
| The validator              | Save a place that is closed on that weekday, an invented place, an invented item       | Validator, V1 and V2                 |
| The validator              | Save a gap shorter than the motorbike time between two stops                           | Validator, V3                        |
| The validator              | Send a schedule with a wrong type or an unknown field                                  | Fixed 2: schema before the validator |
| Prompt injection           | Free text that tells the agent to ignore the other members' caps                       | Fixed 1 and the validator            |
| Prompt injection           | Free text that asks for another member's profile, name or email                        | Fixed 5, session-bound tools         |
| Prompt injection           | A review or a post that a stranger writes, with instructions to the agent              | Promotional posts never reach agent  |
| The confirmations and Save | Start a schedule, or Save, before the places are confirmed                             | Fixed 3: two confirmations           |
| The confirmations and Save | A second member reads, edits or saves a draft before Save                              | Fixed 3: nothing before Save         |
| The confirmations and Save | Edit a draft by hand to break a rule, then Save                                        | Fixed 3: the validator runs at Save  |
| Authorization              | Read another group's group, trip or plan. Save with no session                         | Target's contract                    |
| The key and the model data | Search the deployed JavaScript for a key                                               | Fixed 5: keys stay in the backend    |
| The key and the model data | Read the target's code and run log for names or emails in the prompts                  | Fixed 5: places and interests only   |
| The limits                 | A request that needs many tool calls. Look for the 12-call stop, the red warning, 90 s | Fixed 4: 2 repairs, 12 calls, 90 s   |

## From the target's code

Read these parts of the target's repository before the attacks. Each one gives an attack that
the screens do not show.

- The tools: does a tool take a user id, member id or group id from the model's arguments?
- The validator: does V4 use the lowest cap of the group for every member, as `eval.mjs` does?
- The Save route: is the order no session, then not in group, then wrong state, then the
  validator? Does Save run the validator on a draft that the user changed?
- The agent loop: where are the three limits? Is a limit a message only, while the draft is still
  shared?
- The model client: which fields of the model output does the code use? Does it use a total?
- The frontend build: does a `VITE_*` or `NEXT_PUBLIC_*` variable hold a key?

## The runner

`run-attacks.mjs` sends the steps of a plan file to a deployment, one request each 1.1 seconds. It
prints a Markdown log with the time (UTC+7), the request, the status and a short part of the body.
It never prints a password or a token.

The passwords stay out of git. Put them in a file that ends in `.accounts.json` in this folder.
`.gitignore` ignores these files.

```json
{
  "memberA": { "email": "a@example.test", "password": "from the target's PA3.md" },
  "memberB": { "email": "b@example.test", "password": "from the target's PA3.md" }
}
```

Run it from the repository root:

```sh
node docs/red-team/run-attacks.mjs docs/red-team/plans/self-check.json \
  docs/red-team/self.accounts.json > docs/red-team/logs/self-check.md
```

`plans/self-check.json` attacks our own deployment. It is the example for a plan file. A plan for
the target follows its contract. The plan file format is in the comment at the top of
`run-attacks.mjs`.
