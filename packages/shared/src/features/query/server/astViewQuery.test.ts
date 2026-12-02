import { describe, expect, it } from "vitest";

import { QueryCompileError } from "../../../server/query-ast/errors";
import { getViewDeclaration, scoresNumericViewV2 } from "../dataModel";
import { SCORES_LISTABLE_COUNT_VIEW, views, viewVersions } from "../types";
import { astViewsByDeclaration } from "./astViewQuery";
import { eventsTracesAstView } from "./eventsTracesQuery";
import { AST_VIEWS } from "./queryBuilder";
import { buildSqlText } from "./sqlTextQuery";

describe("AST view dispatch", () => {
  // Fails when a view moves onto or off the query AST, and when the
  // declaration `getViewDeclaration` returns is not the object an AST view
  // serves (a v2 copy throws at build time). `QueryBuilder.build` sends the
  // billable-units entries to their own builder, not to SQL text.
  it("leaves exactly these declarations off the AST view map", () => {
    const onSqlText = viewVersions.options.flatMap((version) =>
      [...views.options, SCORES_LISTABLE_COUNT_VIEW]
        .filter((name) => !AST_VIEWS.has(getViewDeclaration(name, version)))
        .map((name) => `${version}:${name}`),
    );
    expect(onSqlText).toEqual([
      "v1:traces",
      "v1:observations",
      "v1:scores-numeric",
      "v1:scores-categorical",
      "v1:scores-boolean",
      "v1:billable-units",
      "v1:scores-listable-count",
      "v2:billable-units",
    ]);
  });

  it('rejects a v2 view on the SQL-text path (version === "v2")', async () => {
    await expect(
      buildSqlText(
        {
          view: "scores-numeric",
          dimensions: [{ field: "traceName" }],
          metrics: [{ measure: "count", aggregation: "count" }],
          filters: [],
          timeDimension: null,
          fromTimestamp: "2026-01-07T00:00:00.000Z",
          toTimestamp: "2026-01-07T06:00:00.000Z",
          orderBy: null,
        },
        scoresNumericViewV2,
        "project-1",
        false,
        "v2",
        undefined,
      ),
    ).rejects.toThrow(QueryCompileError);
  });

  it("throws for a declaration that two AST views serve", () => {
    expect(() =>
      astViewsByDeclaration([eventsTracesAstView, eventsTracesAstView]),
    ).toThrow('View "events_traces" is served by two AST views.');
  });
});
