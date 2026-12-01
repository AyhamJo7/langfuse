import { describe, expect, it } from "vitest";
import { getCodeEvaluatorTargetWarning } from "./codeEvalTargetContext";
import { EvalTargetObject, TopicsTargetObject } from "./types";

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
  it("warns when code reads the context its target does not provide", () => {
    const warn = (
      sourceCode: string,
      language: "PYTHON" | "TYPESCRIPT",
      targetObject: string,
    ) => getCodeEvaluatorTargetWarning({ sourceCode, language, targetObject });

    expect(warn(OBSERVATION_TS, "TYPESCRIPT", TopicsTargetObject)).toContain(
      "reads ctx.observation",
    );
    expect(warn(OBSERVATION_PY, "PYTHON", TopicsTargetObject)).toContain(
      "reads ctx.observation",
    );
    expect(warn(TRACE_TS, "TYPESCRIPT", EvalTargetObject.EVENT)).toContain(
      "reads ctx.trace",
    );
    expect(warn(TRACE_TS, "TYPESCRIPT", EvalTargetObject.EXPERIMENT)).toContain(
      "reads ctx.trace",
    );
    expect(
      warn(
        "function evaluate(ctx) { const { observation } = ctx; return { scores: [] }; }",
        "TYPESCRIPT",
        TopicsTargetObject,
      ),
    ).toContain("reads ctx.observation");
    expect(
      warn(
        "function evaluate(context) { return context?.observation?.input; }",
        "TYPESCRIPT",
        TopicsTargetObject,
      ),
    ).toContain("reads ctx.observation");

    expect(
      warn(OBSERVATION_TS, "TYPESCRIPT", EvalTargetObject.EVENT),
    ).toBeNull();
    expect(warn(TRACE_TS, "TYPESCRIPT", TopicsTargetObject)).toBeNull();
    expect(
      warn(
        `function evaluate(ctx) {
  // ctx.observation is only set on observation rules
  const note = "ctx.observation.input";
  return { scores: [] };
}`,
        "TYPESCRIPT",
        TopicsTargetObject,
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
        TopicsTargetObject,
      ),
    ).toBeNull();
    expect(
      warn(
        "function evaluate(ctx) { const note = `ctx.trace.threads`; return { scores: [] }; }",
        "TYPESCRIPT",
        EvalTargetObject.EVENT,
      ),
    ).toBeNull();
    expect(
      warn(
        "function evaluate(ctx) { return { scores: [{ value: `${ctx.trace.threads.length}` }] }; }",
        "TYPESCRIPT",
        EvalTargetObject.EVENT,
      ),
    ).toContain("reads ctx.trace");
    expect(
      warn(
        'def evaluate(ctx):\n  comment = f"count {ctx.trace.threads}"\n  return EvaluationResult(scores=[])',
        "PYTHON",
        EvalTargetObject.EVENT,
      ),
    ).toContain("reads ctx.trace");
    expect(
      warn(
        'def evaluate(ctx):\n  comment = f"ctx.trace.threads {{x}}"\n  return EvaluationResult(scores=[])',
        "PYTHON",
        EvalTargetObject.EVENT,
      ),
    ).toBeNull();
    expect(
      warn(
        "function evaluate(ctx) { return ctx.trace ? a(ctx.trace) : b(ctx.observation); }",
        "TYPESCRIPT",
        TopicsTargetObject,
      ),
    ).toBeNull();
  });
});
