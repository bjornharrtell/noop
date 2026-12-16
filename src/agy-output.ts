// Antigravity CLI (`agy --input-format stream-json --output-format stream-json`) protocol helpers.
// Docs: https://antigravity.google/docs/cli/headless.md
// Each stdin line is `{"event":"user","message":{"content":"..."}}`; stdout emits NDJSON events:
//   init → step_update (tool / subagent / agent_response text_delta) → result
// A failed turn (quota, sign-in, region) carries the reason in `result.error`, which must reach classify().

/** Encode one user prompt for `agy --input-format stream-json`. */
export function agyUserMessage(content: string): string {
  return JSON.stringify({ event: "user", message: { content } }) + "\n";
}

/** Session-only `--settings` JSON for headless `agy` runs (never written to user settings.json).
 *  Deny rules still win under `toolPermission: "always-proceed"`, mechanically enforcing Noop's hard gates. */
export function agySettingsJson(deny: string[]): string {
  return JSON.stringify({
    toolPermission: "always-proceed",
    allowNonWorkspaceAccess: true,
    artifactReviewPolicy: "always-proceed",
    ...(deny.length ? { permissions: { deny } } : {}),
  });
}

/** Model reported by `init` event, if set. */
export function agyInitModel(event: any): string | undefined {
  if (event?.event === "init" && typeof event.init?.model === "string" && event.init.model) return event.init.model;
  return undefined;
}

export type AgyToolStep = {
  id: string;
  state: string;
  name: string;
  input: any;
  isSubagent: boolean;
};

/** Tool or subagent step update from `step_update` event. */
export function agyToolStep(event: any): AgyToolStep | undefined {
  if (event?.event !== "step_update") return undefined;
  const u = event.step_update;
  if (!u || typeof u !== "object") return undefined;
  if (u.step_type === "tool" || u.tool_info || u.subagent_info) {
    const name = String(u.tool_name ?? u.tool_info?.name ?? (u.subagent_info ? "invoke_subagent" : "tool"));
    const isSubagent = !!u.subagent_info || /^(invoke_subagent|run_workflow|browser_subagent)$/.test(name);
    return {
      id: String(u.step_index ?? name),
      state: String(u.state ?? ""),
      name,
      input: u.tool_info?.parameters ?? {},
      isSubagent,
    };
  }
  return undefined;
}

/** Incremental assistant text from an `agent_response` step update. */
export function agyTextDelta(event: any): string | undefined {
  if (event?.event !== "step_update") return undefined;
  const u = event.step_update;
  if (u?.step_type === "agent_response" && typeof u.text_delta === "string") return u.text_delta;
  return undefined;
}

/** The reply of a finished turn, undefined for any other event. */
export function agyResult(event: any): string | undefined {
  if (event?.event !== "result") return;
  const text = event.result?.response;
  return typeof text === "string" ? text : "";
}

/** A turn that failed, with its reason. */
export function agyError(event: any): string | undefined {
  if (event?.event !== "result") return;
  const r = event.result ?? {};
  const err = typeof r.error === "string" ? r.error.trim() : "";
  return err || (r.status === "ERROR" ? `agy turn failed (${r.finished_reason ?? "error"})` : undefined);
}

/** Every reply and error in a whole stream, for callers that read the output after the process exits. */
export function agyMessages(raw: string): string {
  const results: string[] = [];
  let deltas = "";
  const errors: string[] = [];
  for (const line of raw.split("\n")) {
    let e: any;
    try { e = JSON.parse(line); } catch { continue; }
    const d = agyTextDelta(e);
    if (d !== undefined) deltas += d;
    const text = agyResult(e);
    if (text) results.push(text);
    const err = agyError(e);
    if (err) errors.push(`ERROR: ${err}`);
  }
  const text = results.length ? results.join("\n\n") : deltas;
  return [...(text ? [text] : []), ...errors].join("\n\n");
}
