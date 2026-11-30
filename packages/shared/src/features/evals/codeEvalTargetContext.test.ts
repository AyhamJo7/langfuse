import { describe, expect, it } from "vitest";
import { getCodeEvaluatorTargetWarning } from "./codeEvalTargetContext";

const OBSERVATION_TS = `function evaluate(ctx: EvaluationContext): EvaluationResult {
  const input = ctx.observation.input;
  return { scores: [] };
}`;
const TRACE_TS = `function evaluate(ctx) {
  return { scores: [{ name: "n", value: ctx.trace.threads.length, dataType: "NUMERIC" }] };
}`;
const OBSERVATION_PY = `def evaluate(ctx: EvaluationContext) -> EvaluationResult:
  input = ctx.observation.input
  return EvaluationResult(scores=[])`;

describe("getCodeEvaluatorTargetWarning", () => {
  it("warns when code reads the context its rule target does not provide", () => {
    const warn = (
      sourceCode: string,
      language: "PYTHON" | "TYPESCRIPT",
      ruleTarget: "trace" | "observation",
    ) => getCodeEvaluatorTargetWarning({ sourceCode, language, ruleTarget });

    expect(warn(OBSERVATION_TS, "TYPESCRIPT", "trace")).toContain(
      "reads ctx.observation",
    );
    expect(warn(OBSERVATION_PY, "PYTHON", "trace")).toContain(
      "reads ctx.observation",
    );
    expect(warn(TRACE_TS, "TYPESCRIPT", "observation")).toContain(
      "reads ctx.trace",
    );
    expect(
      warn(
        "function evaluate(ctx) { const { observation } = ctx; return { scores: [] }; }",
        "TYPESCRIPT",
        "trace",
      ),
    ).toContain("reads ctx.observation");
    expect(
      warn(
        "function evaluate(context) { return context?.observation?.input; }",
        "TYPESCRIPT",
        "trace",
      ),
    ).toContain("reads ctx.observation");

    expect(warn(OBSERVATION_TS, "TYPESCRIPT", "observation")).toBeNull();
    expect(warn(TRACE_TS, "TYPESCRIPT", "trace")).toBeNull();
    expect(
      warn(
        `function evaluate(ctx) {
  // ctx.observation is only set on observation rules
  const note = "ctx.observation.input";
  return { scores: [] };
}`,
        "TYPESCRIPT",
        "trace",
      ),
    ).toBeNull();
    expect(
      warn(
        `def evaluate(ctx):
  # ctx.observation is not available on trace rules
  if ctx.target_type == "trace":
    return EvaluationResult(scores=[])
  return EvaluationResult(scores=[Score(name="n", value=ctx.observation.input)])`,
        "PYTHON",
        "trace",
      ),
    ).toBeNull();
    expect(
      warn(
        "function evaluate(ctx) { const note = `ctx.trace.threads`; return { scores: [] }; }",
        "TYPESCRIPT",
        "observation",
      ),
    ).toBeNull();
    expect(
      warn(
        "function evaluate(ctx) { return { scores: [{ value: `${ctx.trace.threads.length}` }] }; }",
        "TYPESCRIPT",
        "observation",
      ),
    ).toContain("reads ctx.trace");
    expect(
      warn(
        'def evaluate(ctx):\n  comment = f"count {ctx.trace.threads}"\n  return EvaluationResult(scores=[])',
        "PYTHON",
        "observation",
      ),
    ).toContain("reads ctx.trace");
    expect(
      warn(
        'def evaluate(ctx):\n  comment = f"ctx.trace.threads {{x}}"\n  return EvaluationResult(scores=[])',
        "PYTHON",
        "observation",
      ),
    ).toBeNull();
    expect(
      warn(
        "function evaluate(ctx) { return ctx.trace ? a(ctx.trace) : b(ctx.observation); }",
        "TYPESCRIPT",
        "trace",
      ),
    ).toBeNull();
  });
});
