export type IssueKind = "security" | "bug" | "feature" | "docs" | "question" | "other";
export type IssuePriority = "p0" | "p1" | "p2" | "p3";

export interface Classification {
  priority: IssuePriority;
  kind: IssueKind;
  suggestedLabels: string[];
  needsReproduction: boolean;
  rationale: string[];
}

const SECURITY = ["cve-", "vulnerability", "xss", "rce", "credential", "leaked secret", "security"];
const OUTAGE = ["data loss", "outage", "production down", "all users"];
const BUG = ["bug", "crash", "exception", "regression", "stack trace"];
const DOCS = ["typo", "readme", "documentation"];
const FEATURE = ["feature request", "enhancement", "proposal"];
const QUESTION = ["how do i", "how do we", "question:"];

export function classifyIssue(input: { title: string; body?: string }): Classification {
  const title = input.title.slice(0, 300);
  const body = (input.body ?? "").slice(0, 20_000);
  const haystack = `${title}\n${body}`.toLowerCase();
  const rationale: string[] = [];
  const hit = (needles: string[]) => needles.filter((needle) => haystack.includes(needle));

  const security = hit(SECURITY);
  const outage = hit(OUTAGE);
  const bug = hit(BUG);
  const docs = hit(DOCS);
  const feature = hit(FEATURE);
  const question = hit(QUESTION);
  if (title.trim().endsWith("?")) question.push("question mark title");

  let kind: IssueKind = "other";
  let priority: IssuePriority = "p3";
  if (security.length > 0) {
    kind = "security";
    priority = "p0";
    rationale.push(`Security signal: ${security.join(", ")}`);
  } else if (outage.length > 0) {
    kind = "bug";
    priority = "p1";
    rationale.push(`Outage signal: ${outage.join(", ")}`);
  } else if (bug.length > 0) {
    kind = "bug";
    priority = "p2";
    rationale.push(`Bug signal: ${bug.join(", ")}`);
  } else if (docs.length > 0) {
    kind = "docs";
    rationale.push(`Docs signal: ${docs.join(", ")}`);
  } else if (feature.length > 0) {
    kind = "feature";
    rationale.push(`Feature signal: ${feature.join(", ")}`);
  } else if (question.length > 0) {
    kind = "question";
    rationale.push(`Question signal: ${question.join(", ")}`);
  } else {
    rationale.push("No keyword signal matched");
  }

  const needsReproduction = (kind === "bug" || kind === "security") && !hasReproduction(haystack);
  if (needsReproduction) rationale.push("No reproduction steps found");

  const labels = new Set<string>();
  if (kind === "security") labels.add("security");
  if (kind === "bug") labels.add("bug");
  if (kind === "feature") labels.add("enhancement");
  if (kind === "docs") labels.add("documentation");
  if (kind === "question") labels.add("question");
  if (needsReproduction) labels.add("needs-repro");

  return {
    priority,
    kind,
    suggestedLabels: [...labels],
    needsReproduction,
    rationale,
  };
}

function hasReproduction(haystack: string): boolean {
  if (haystack.includes("steps to reproduce") || haystack.includes("```")) return true;
  return haystack.includes("expected") && haystack.includes("actual");
}
