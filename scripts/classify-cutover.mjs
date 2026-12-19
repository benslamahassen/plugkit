#!/usr/bin/env node
// Offline sample for the public classifier walkthrough. No network and no model.
import { classifyIssue } from "../packages/examples/github-triage/src/classify.ts";

const title = "Documentation for crash recovery during a rolling cutover";
const result = classifyIssue({ title });
console.log(`title: ${title}`);
console.log(`kind ${result.kind}`);
console.log(`priority ${result.priority}`);
console.log(`rationale: ${result.rationale.join("; ")}`);
if (result.kind !== "bug") {
  console.error("Expected the cutover documentation title to classify as bug.");
  process.exit(1);
}
