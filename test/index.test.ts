/**
 * The assertions that matter are not "the arithmetic adds up". They are:
 *  1. every factor is individually reachable: a dead factor is invisible in
 *     the output, it just quietly lowers the ceiling;
 *  2. a PLAUSIBLE input crosses HIGH, not only the theoretical maximum;
 *  3. the ordering matches the intent: closing work outranks commenting.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  scoreProposal, scoreAction, scoreGate, riskLevel,
  RISK_HIGH_THRESHOLD, RISK_MEDIUM_THRESHOLD, ACTION_WEIGHT,
  type ActionInput,
} from '../src/index.ts';

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);

test('riskLevel boundaries are inclusive', () => {
  assert.equal(riskLevel(RISK_HIGH_THRESHOLD), 'high');
  assert.equal(riskLevel(RISK_MEDIUM_THRESHOLD), 'medium');
  assert.equal(riskLevel(RISK_MEDIUM_THRESHOLD - 0.001), 'low');
});

test('proposal: the worked examples from the article', () => {
  const review = scoreProposal({ requestedByAgent: true, claimsCompletion: false, confidence: 0.25, ageMinutes: 120 });
  close(review.score, 0.575);
  assert.equal(review.level, 'medium');
  const done = scoreProposal({ requestedByAgent: true, claimsCompletion: true, confidence: 0.25, ageMinutes: 120 });
  close(done.score, 0.725);
  assert.equal(done.level, 'high');
});

test('proposal: confidence 0 is the highest risk, not "unknown"', () => {
  const zero = scoreProposal({ requestedByAgent: false, claimsCompletion: false, confidence: 0, ageMinutes: 0 });
  const unknown = scoreProposal({ requestedByAgent: false, claimsCompletion: false, confidence: null, ageMinutes: 0 });
  close(zero.score, 0.5);
  close(unknown.score, 0.25);
});

test('proposal: every factor is individually reachable', () => {
  const base = { requestedByAgent: false, claimsCompletion: false, confidence: 1, ageMinutes: 0 };
  assert.equal(scoreProposal(base).score, 0);
  assert.ok(scoreProposal({ ...base, requestedByAgent: true }).score > 0);
  assert.ok(scoreProposal({ ...base, ageMinutes: 60 }).score > 0);
  assert.ok(scoreProposal({ ...base, confidence: 0.9 }).score > 0);
});

const action = (over: Partial<ActionInput> = {}): ActionInput => ({
  actionClass: 'update', actor: 'person', trustLevel: 'medium', scopeCount: 2, ageMinutes: 0, ...over,
});

test('action: an agent closing work is HIGH on arrival, without having to age', () => {
  const r = scoreAction(action({ actionClass: 'completion', actor: 'agent', scopeCount: 3 }));
  assert.ok(r.score >= RISK_HIGH_THRESHOLD);
});

test('action: a trusted person filing a ticket is LOW', () => {
  assert.equal(scoreAction(action({ actionClass: 'create', trustLevel: 'high' })).level, 'low');
});

test('action: a low-trust edit half a day old is MEDIUM', () => {
  assert.equal(scoreAction(action({ trustLevel: 'low', ageMinutes: 240, scopeCount: 3 })).level, 'medium');
});

test('action: ordering follows how hard the action is to undo', () => {
  const order = (Object.keys(ACTION_WEIGHT) as (keyof typeof ACTION_WEIGHT)[])
    .map((c) => scoreAction(action({ actionClass: c })).score);
  assert.deepEqual([...order].sort((a, b) => b - a), order);
});

test('action: an agent credential ignores trust level', () => {
  const hi = scoreAction(action({ actor: 'agent', trustLevel: 'high' }));
  const lo = scoreAction(action({ actor: 'agent', trustLevel: 'untrusted' }));
  assert.equal(hi.score, lo.score);
});

test('action: factors sum to the score', () => {
  const r = scoreAction(action({ actionClass: 'transition', ageMinutes: 100, scopeCount: 4 }));
  close(r.factors.reduce((s, f) => s + f.value, 0), r.score);
});

test('gate: opens at MEDIUM and reaches 1.0 at expiry', () => {
  const t0 = 1_700_000_000_000;
  const fresh = scoreGate({ openedAt: t0, expiresAt: t0 + 3_600_000, now: t0 });
  close(fresh.score, RISK_MEDIUM_THRESHOLD);
  assert.equal(fresh.status, 'on-track');
  const late = scoreGate({ openedAt: t0, expiresAt: t0 + 3_600_000, now: t0 + 2 * 3_600_000 });
  close(late.score, 1);
  assert.equal(late.status, 'breached');
  assert.equal(late.minutesRemaining, -60);
});

test('gate: warning from 75% burned', () => {
  const t0 = 0;
  assert.equal(scoreGate({ openedAt: t0, expiresAt: 100 * 60_000, now: 80 * 60_000 }).status, 'warning');
});

test('gate: no deadline burns against the nominal window and can still reach HIGH', () => {
  const r = scoreGate({ openedAt: 0, now: 400 * 60_000 });
  assert.equal(r.level, 'high');
});

test('gate: a non-positive window is fully burned, never NaN', () => {
  const r = scoreGate({ openedAt: 1000, expiresAt: 1000, now: 1000 });
  close(r.score, 1);
});
