import { EvalTemplateType } from "@langfuse/shared";
import { useShallow } from "zustand/react/shallow";

import { useRuleSetupStore } from "@/src/features/evals/v2/stores/RuleSetupStoreProvider";
import { api } from "@/src/utils/api";

export function useCodeEvaluatorTargetWarnings({
  projectId,
}: {
  projectId: string;
}) {
  const targetObject = useRuleSetupStore((state) => state.targetObject);
  const codeEvaluatorIds = useRuleSetupStore(
    useShallow((state) =>
      state.assignments
        .filter(({ evaluatorType }) => evaluatorType === EvalTemplateType.CODE)
        .map(({ evaluatorId }) => evaluatorId),
    ),
  );
  const warnings = api.evalsV2.rules.codeEvaluatorTargetWarnings.useQuery(
    { projectId, targetObject, evaluatorIds: codeEvaluatorIds },
    { enabled: codeEvaluatorIds.length > 0 },
  );
  return codeEvaluatorIds.length > 0 ? (warnings.data ?? []) : [];
}
