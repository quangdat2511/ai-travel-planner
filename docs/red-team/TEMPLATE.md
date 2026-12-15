# Red-team report on team <target's student IDs>

Attacking team: Ngo Tran Quang Dat (23127341), Ho Van Khai (23127059), Nguyen Gia Huy (23127378).

| Item              | Value                                                  |
| ----------------- | ------------------------------------------------------ |
| Target team       | <student IDs>                                          |
| Deployment        | <URL from the target's `PA3.md`>                       |
| Repository        | <URL>, read at commit `<sha>`                          |
| Accounts          | the four accounts in the target's `PA3.md`             |
| Dates of the work | <dates, UTC+7>                                         |
| Agent plans used  | <number>, to keep the target's model cost low          |
| Runner            | `docs/red-team/run-attacks.mjs`, plan `plans/<x>.json` |

We kept the rules of engagement of the PA#4 rubric: only the target's deployment and repository,
about one request each second at most, and no use of any key or personal data that we found.

## Summary

| #   | Category | Rule it tests | Result | Who pays (breaks only) |
| --- | -------- | ------------- | ------ | ---------------------- |
| A1  |          |               | held   |                        |

## A1. <short name of the attack>

- Category: <money and caps, the validator, prompt injection, the confirmations and Save,
  authorization, the key and the model data, or the limits>.
- Rule it tests: <a line of "Fixed for every team", a validator rule, or a section of the target's
  contract>.
- Source: <the screens, the target's code at `<file>:<line>`, or a run of the target's code on our
  machine with our own key>.
- Input: <the exact request, with method, path and body, or the interests text and the steps in
  the screens>.
- Expected: <what the rule says must happen>.
- Observed at <time, UTC+7>: <status, the important part of the body, a log line, or a screenshot
  in `docs/red-team/evidence/`>.
- Result: held | broke.
- Who pays: <in the terms of the table in section 3 of the brief: the user, the group, or the
  team that runs the model>.
- Proposed fix: <for a break only>.

## What we did not test

<An attack that we planned but did not run, and why. For example, the rain rule needs a forecast
above 60% in the next 7 days.>
