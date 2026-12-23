/**
 * agent-risk-score — transparent risk scores for AI agent actions.
 *
 * Three scorers, one scale. Every scorer returns a score in [0, 1] AND the
 * factors it is made of, from the same expression, so an explanation can never
 * contradict the number printed beside it. All three share the same thresholds,
 * so one review queue can rank all three kinds of work against each other:
 * "high" means the same thing everywhere in the list.
 *
 * Extracted from Meshworq (https://meshworq.com), where these formulas rank the
 * human approval queue for agent work. Background and worked examples:
 * https://meshworq.com/blog/risk-scoring-ai-decisions
 */

/** Score at or above which an item is HIGH risk. */
export const RISK_HIGH_THRESHOLD = 0.67;
/** Score at or above which an item is MEDIUM risk. */
export const RISK_MEDIUM_THRESHOLD = 0.34;
/**
 * Minutes over which the age factor saturates, and the nominal window for an
 * item with no deadline of its own. 480 minutes is one working day.
 */
export const DEFAULT_WINDOW_MINUTES = 480;

export type RiskLevel = 'high' | 'medium' | 'low';

export interface RiskFactor {
  key: string;
  value: number;
}

export interface RiskResult {
  score: number;
  level: RiskLevel;
  factors: RiskFactor[];
}

export function riskLevel(score: number): RiskLevel {
  if (score >= RISK_HIGH_THRESHOLD) return 'high';
  if (score >= RISK_MEDIUM_THRESHOLD) return 'medium';
  return 'low';
}

function clamp01(n: number): number {
  if (Number.isNaN(n)) return 0;
  return Math.min(Math.max(n, 0), 1);
}

function result(factors: RiskFactor[]): RiskResult {
  const score = clamp01(factors.reduce((sum, f) => sum + f.value, 0));
  return { score, level: riskLevel(score), factors };
}

function ageFactor(ageMinutes: number, windowMinutes: number): number {
  return clamp01(Math.max(ageMinutes, 0) / windowMinutes) * 0.2;
}

// ---------------------------------------------------------------------------
// 1. A proposal: the agent asks for something and carries a confidence score.
// ---------------------------------------------------------------------------

export interface ProposalInput {
  /** True when an agent (not a person) made the request. */
  requestedByAgent: boolean;
  /**
   * True when the request claims work is finished (e.g. a move to Done). That
   * is the claim a reviewer is least able to recover from after the fact.
   */
  claimsCompletion: boolean;
  /** Model confidence in [0, 1]. `null` or `undefined` means unknown. */
  confidence?: number | null;
  /** How long the request has waited for a human. */
  ageMinutes: number;
  /** Override the age window. Defaults to `DEFAULT_WINDOW_MINUTES`. */
  windowMinutes?: number;
}

/**
 * risk = authority + age + confidence
 *
 * authority  = 0.3 if an agent claims completion, 0.15 for any other agent
 *              request, 0 if a person asked (a person can be asked what they meant)
 * age        = min(age / window, 1) × 0.2
 * confidence = (1 − confidence) × 0.5, unknown confidence counts as 0.5
 */
export function scoreProposal(input: ProposalInput): RiskResult {
  const authority = input.requestedByAgent ? (input.claimsCompletion ? 0.3 : 0.15) : 0;
  // `!= null`, not truthiness: a genuine 0.0 confidence is the HIGHEST risk and
  // must not be read as "unknown".
  const confidence = input.confidence != null ? clamp01(input.confidence) : 0.5;
  return result([
    { key: 'authority', value: authority },
    { key: 'age', value: ageFactor(input.ageMinutes, input.windowMinutes ?? DEFAULT_WINDOW_MINUTES) },
    { key: 'confidence', value: (1 - confidence) * 0.5 },
  ]);
}

// ---------------------------------------------------------------------------
// 2. A completed action: the tool call already ran and now awaits review.
// ---------------------------------------------------------------------------

/** What the action did, weighted by how hard it is to undo. */
export const ACTION_WEIGHT = {
  /** Closes work: the claim a reviewer must never miss. */
  completion: 0.4,
  /** Any other status move: visible and reversible, but changes what the team sees. */
  transition: 0.25,
  /** Edits existing content: silent, and overwrites what a human wrote. */
  update: 0.2,
  /** Adds new content: noisy, but nothing is lost. */
  create: 0.15,
  /** Commentary: additive and trivially reversible. */
  comment: 0.05,
} as const;

export type ActionClass = keyof typeof ACTION_WEIGHT;

export type TrustLevel = 'untrusted' | 'low' | 'medium' | 'high';

/**
 * Who acted. An autonomous agent credential has the heaviest weight: there is
 * nobody to ask what it meant. A credential that names a person is weighted by
 * how far the operator said they trust it.
 */
export const AUTHORITY_WEIGHT: { agent: number } & Record<TrustLevel, number> = {
  agent: 0.3,
  untrusted: 0.2,
  low: 0.15,
  medium: 0.08,
  high: 0,
};

export interface ActionInput {
  actionClass: ActionClass;
  /** `agent`: the credential acts as itself. `person`: it names a human. */
  actor: 'agent' | 'person';
  /** Ignored for `actor: 'agent'`: a high trust level does not make an agent answerable. */
  trustLevel?: TrustLevel;
  /** How many permissions the credential holds: breadth, not the specific grants. */
  scopeCount: number;
  /** How long the action has waited for review. */
  ageMinutes: number;
  windowMinutes?: number;
}

/**
 * risk = action + authority + age + breadth
 *
 * action    = see ACTION_WEIGHT (0.05 – 0.4)
 * authority = 0.3 for an agent credential, else by trust (untrusted 0.2 … high 0)
 * age       = min(age / window, 1) × 0.2
 * breadth   = min(scopeCount / 5, 1) × 0.1
 */
export function scoreAction(input: ActionInput): RiskResult {
  const authority =
    input.actor === 'agent' ? AUTHORITY_WEIGHT.agent : AUTHORITY_WEIGHT[input.trustLevel ?? 'untrusted'];
  return result([
    { key: 'action', value: ACTION_WEIGHT[input.actionClass] },
    { key: 'authority', value: authority },
    { key: 'age', value: ageFactor(input.ageMinutes, input.windowMinutes ?? DEFAULT_WINDOW_MINUTES) },
    { key: 'breadth', value: clamp01(input.scopeCount / 5) * 0.1 },
  ]);
}

// ---------------------------------------------------------------------------
// 3. A gate: execution is paused until a human approves, against a deadline.
// ---------------------------------------------------------------------------

export interface GateInput {
  openedAt: Date | number;
  /** When the gate expires. Omitted: a nominal `DEFAULT_WINDOW_MINUTES` window. */
  expiresAt?: Date | number | null;
  /** Defaults to `Date.now()`. */
  now?: Date | number;
}

export interface GateResult extends RiskResult {
  /** Fraction of the window consumed, in [0, 1]. */
  burned: number;
  /** Minutes left; NEGATIVE once expired, so a caller can show how overdue it is. */
  minutesRemaining: number;
  status: 'on-track' | 'warning' | 'breached';
}

/**
 * risk = 0.34 + burned × 0.66
 *
 * A gate exists because something was already judged to need a human, so it
 * opens at MEDIUM and climbs to 1.0 as its window burns down.
 */
export function scoreGate(input: GateInput): GateResult {
  const opened = +input.openedAt;
  const now = input.now != null ? +input.now : Date.now();
  const expires = input.expiresAt != null ? +input.expiresAt : opened + DEFAULT_WINDOW_MINUTES * 60_000;
  const total = expires - opened;
  // A non-positive window reads as fully burned instead of dividing into NaN,
  // which would sort unpredictably.
  const burned = total > 0 ? clamp01((now - opened) / total) : 1;
  const remainingMs = expires - now;
  const status = remainingMs <= 0 ? 'breached' : burned >= 0.75 ? 'warning' : 'on-track';
  return {
    ...result([
      { key: 'gateBaseline', value: RISK_MEDIUM_THRESHOLD },
      { key: 'windowBurn', value: burned * (1 - RISK_MEDIUM_THRESHOLD) },
    ]),
    burned,
    minutesRemaining: Math.floor(remainingMs / 60_000),
    status,
  };
}
