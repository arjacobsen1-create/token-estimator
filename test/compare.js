/**
 * compare.js — golden tests for Assess ("Compare my agents").
 *
 * The expected figures are computed from FIRST PRINCIPLES inside this
 * file (explicit per-step context sums priced from the shared table),
 * the same independent computation as video/wf-check/compare-golden.py.
 * The actual figures come through the exact path the pages use:
 * reply prediction from the task type, then core.estimateWorkflow(),
 * tokens = input + output (+ summary-call tokens in summarised mode).
 * If the two ever disagree, the Compare maths has drifted from the
 * Workflows engine — which is the one thing Assess must never do.
 *
 * Run: node test/compare.js
 */

const core = require("../src/token-core.js");

let pass = 0;
let fail = 0;
function check(label, actual, expected, dp = 2) {
  const a = Number(actual.toFixed(dp));
  const e = Number(expected.toFixed(dp));
  if (a === e) pass++;
  else { fail++; console.log(`FAIL ${label}: got ${actual} (rounds to ${a}), expected ${e}`); }
}

// --- First principles (no estimateWorkflow) --------------------------------
const FAST = core.MODELS["claude-haiku-5-5"];
function price(inTok, outTok, m) {
  return (inTok / 1e6) * m.inputPerMillion + (outTok / 1e6) * m.outputPerMillion;
}
function firstPrinciples({ modelId, steps, startContext, growthPerStep, replyTokens, mode, retryRate, runsPerDay, daysPerMonth }) {
  const m = core.MODELS[modelId];
  const attempts = 1 / (1 - retryRate);
  const S = 0.3 * growthPerStep;
  let inSum = 0;
  let cost = 0;
  for (let k = 0; k < steps; k++) {
    const ctx = mode === "full" ? startContext + growthPerStep * k
      : mode === "windowed" ? startContext + growthPerStep * Math.min(k, 2)
      : startContext + S * k;
    inSum += ctx;
    cost += price(ctx, replyTokens, m);
  }
  cost *= attempts;
  let tokens = inSum * attempts + replyTokens * steps * attempts;
  if (mode === "summarised") {
    for (let j = 1; j <= steps - 1; j++) {
      const inJ = S * (j - 1) + growthPerStep;
      const outJ = S * j;
      cost += price(inJ, outJ, FAST);
      tokens += inJ + outJ;
    }
  }
  return { tokens, costPerRun: cost, costPerMonth: cost * runsPerDay * daysPerMonth };
}

// --- The page path ----------------------------------------------------------
function pagePath({ taskType, runsPerDay, daysPerMonth, agent }) {
  const task = core.TASK_TYPES[taskType];
  const reply = task.fixedOutput ? task.fixedOutput : Math.round(agent.startContext * task.outputRatio);
  const r = core.estimateWorkflow({
    modelId: agent.modelId, steps: agent.steps, startContext: agent.startContext,
    growthPerStep: agent.growthPerStep, replyTokens: reply,
    retryRate: agent.retryRate, runsPerDay, daysPerMonth,
  });
  const m = r.modes[agent.mode];
  let tokens = m.inputTokens + m.outputTokens;
  if (agent.mode === "summarised") tokens += m.summaryInputTokens + m.summaryOutputTokens;
  return { tokens, costPerRun: m.costPerRun, costPerMonth: m.costPerMonth };
}

function compareCase(label, taskType, runsPerDay, daysPerMonth, agent) {
  const task = core.TASK_TYPES[taskType];
  const reply = task.fixedOutput ? task.fixedOutput : Math.round(agent.startContext * task.outputRatio);
  const expected = firstPrinciples({ ...agent, replyTokens: reply, runsPerDay, daysPerMonth });
  const actual = pagePath({ taskType, runsPerDay, daysPerMonth, agent });
  check(label + " tokens", actual.tokens, expected.tokens, 0);
  check(label + " cost/run", actual.costPerRun, expected.costPerRun, 6);
  check(label + " monthly", actual.costPerMonth, expected.costPerMonth, 2);
  return actual;
}

// --- The three default agents at first open (task "chat", 200/day, 30d) ----
const A = compareCase("default A", "chat", 200, 30,
  { modelId: "claude-opus-5", steps: 6, startContext: 6000, growthPerStep: 1500, mode: "full", retryRate: 0.10 });
const B = compareCase("default B", "chat", 200, 30,
  { modelId: "gpt-6", steps: 5, startContext: 4000, growthPerStep: 1000, mode: "summarised", retryRate: 0.10 });
const C = compareCase("default C", "chat", 200, 30,
  { modelId: "claude-haiku-5-5", steps: 8, startContext: 6000, growthPerStep: 1500, mode: "windowed", retryRate: 0.10 });

// Golden constants (from compare-golden.py, computed independently in Python):
check("golden A tokens", A.tokens, 67000, 0);
check("golden A cost/run", A.costPerRun, 0.30, 2);
check("golden A monthly", A.costPerMonth, 1800.00, 2);
check("golden B tokens", B.tokens, 36022, 0);
check("golden B cost/run", B.costPerRun, 0.07, 2);
check("golden B monthly", B.costPerMonth, 419.15, 2);
check("golden C tokens", C.tokens, 77667, 0);
check("golden C cost/run", C.costPerRun, 0.01, 2);
check("golden C monthly", C.costPerMonth, 53.00, 2);
// Agent C burns the most tokens and costs the least — the
// tokens ranking and the dollars ranking are different rankings.
check("C has most tokens", C.tokens > A.tokens && C.tokens > B.tokens ? 1 : 0, 1, 0);
check("C is cheapest", C.costPerRun < B.costPerRun && B.costPerRun < A.costPerRun ? 1 : 0, 1, 0);

// --- Variants: ratio-predicted replies, other modes/models ------------------
compareCase("variant summarise-task", "summarise", 50, 20,
  { modelId: "gpt-6-astra", steps: 9, startContext: 8000, growthPerStep: 2000, mode: "full", retryRate: 0.2 });
compareCase("variant draft-task summarised", "draft", 10, 30,
  { modelId: "gemini-4-carbon", steps: 7, startContext: 3000, growthPerStep: 1200, mode: "summarised", retryRate: 0 });
compareCase("variant code-task windowed", "code", 500, 30,
  { modelId: "mercury-3", steps: 15, startContext: 10000, growthPerStep: 2500, mode: "windowed", retryRate: 0.1 });

console.log(`compare: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
