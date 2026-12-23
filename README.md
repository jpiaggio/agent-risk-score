# agent-risk-score

Transparent risk scores for AI agent actions, so you can decide which ones a human should look at.

Review every agent action and your team drowns. Review none and you are gambling. This package turns "should a person check this?" into a number between 0 and 1, plus the factors that produced it, using formulas short enough to read in one sitting. No model, no dependencies, no network.

```bash
npm install agent-risk-score
```

## Three situations, one scale

Agent work reaches a human in three shapes, and each needs its own formula. All three return a score on the same 0–1 scale with the same thresholds, so you can rank them in one queue and "high" means the same thing everywhere.

| Function | Use it when | Inputs |
| --- | --- | --- |
| `scoreProposal` | the agent asks to do something and gives a confidence score | who asked, whether it claims the work is done, confidence, age |
| `scoreAction` | the tool call already ran and is waiting for review | what kind of action, who acted, how much the credential could do, age |
| `scoreGate` | execution is paused until someone approves, against a deadline | when it opened, when it expires |

| Level | Score |
| --- | --- |
| high | ≥ 0.67 |
| medium | ≥ 0.34 |
| low | < 0.34 |

## Usage

```ts
import { scoreProposal, scoreAction, scoreGate } from 'agent-risk-score';

// An agent asks to close an issue. Confidence 0.25, waiting for 2 hours.
scoreProposal({ requestedByAgent: true, claimsCompletion: true, confidence: 0.25, ageMinutes: 120 });
// → { score: 0.725, level: 'high', factors: [
//      { key: 'authority', value: 0.3 },
//      { key: 'age', value: 0.05 },
//      { key: 'confidence', value: 0.375 } ] }

// An agent credential already edited a ticket.
scoreAction({ actionClass: 'update', actor: 'agent', scopeCount: 3, ageMinutes: 30 });
// → { score: 0.5725, level: 'medium', ... }

// A paused run whose approval window is 80% used.
scoreGate({ openedAt, expiresAt, now });
// → { score: 0.868, level: 'high', burned: 0.8, minutesRemaining: 12, status: 'warning', ... }
```

Every result carries `factors`, and they always sum to `score`, because both come from the same expression. Show them to the reviewer. A score nobody can explain is a score nobody trusts.

## The formulas

### `scoreProposal`

```
risk = authority + age + confidence

authority  = 0.3   an agent claims the work is finished (e.g. a move to Done)
             0.15  any other agent request
             0     a person asked (a person can be asked what they meant)
age        = min(ageMinutes / 480, 1) × 0.2
confidence = (1 − confidence) × 0.5        unknown confidence counts as 0.5
```

A confidence of `0` is the highest risk, not "unknown". The code checks `!= null` rather than truthiness so that case is never read as the neutral default.

### `scoreAction`

```
risk = action + authority + age + breadth

action    = completion 0.4 · transition 0.25 · update 0.2 · create 0.15 · comment 0.05
authority = 0.3 for an agent credential, otherwise by trust:
            untrusted 0.2 · low 0.15 · medium 0.08 · high 0
age       = min(ageMinutes / 480, 1) × 0.2
breadth   = min(scopeCount / 5, 1) × 0.1
```

Action weights follow how hard each action is to undo. An agent credential ignores trust level on purpose: the problem is that there is nobody to ask what it meant, and a high trust setting does not change that.

### `scoreGate`

```
risk = 0.34 + burned × 0.66        burned = fraction of the approval window used
```

A gate exists because something was already judged to need a human, so it opens at medium and climbs to 1.0 at its deadline. With no `expiresAt` it burns against a nominal 480-minute window, so it can still reach high. `minutesRemaining` goes negative once the gate has expired, so you can show how overdue it is.

## The bug that shaped the tests

The first version of the proposal formula had a factor worth 0.3 "if the agent closed the issue". It read a field that nothing ever wrote. It added 0 to every score, and the formula's real maximum sat below its own high threshold for months, so the queue almost never showed a high-risk item. The unit test passed because its fixture set the field that production never did.

So the tests here check three things beyond the arithmetic:

1. **Every factor can move the score on its own.** A dead factor doesn't show up in the output; it just lowers the ceiling.
2. **A realistic input reaches high,** not only the theoretical maximum. The maximum was reachable the whole time the factor was dead.
3. **The ordering matches intent.** Closing work outranks editing, which outranks commenting.

If you change a weight, keep those three passing.

## Tuning

The weights are exported (`ACTION_WEIGHT`, `AUTHORITY_WEIGHT`, `RISK_HIGH_THRESHOLD`, `RISK_MEDIUM_THRESHOLD`, `DEFAULT_WINDOW_MINUTES`). Pass `windowMinutes` to change how fast age saturates. If reviewers keep overriding the score in one direction, the weights are wrong for your team; change them and keep the tests honest.

## Background

These formulas rank the human approval queue in [Meshworq](https://meshworq.com), an issue tracker where AI agents work over MCP and risky moves wait for a person. The reasoning and worked examples are in [Risk Scoring for AI Decisions: A Practical Formula](https://meshworq.com/blog/risk-scoring-ai-decisions).

## Licence

MIT
