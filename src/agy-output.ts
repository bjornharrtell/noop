// Antigravity CLI (`agy -p … --output-format stream-json`) output. Each line is an NDJSON event; the turn ends with
//   {"event":"result","result":{"status":"OK"|"ERROR","response":"…","error":"…","finished_reason":"…"}}
// Only that final event carries the reply. A failed turn (quota, sign-in, region) has an empty response and the
// reason in `error`, which must reach classify() so the account is parked or the run fails over.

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
  return raw.split("\n").flatMap((line) => {
    try {
      const e = JSON.parse(line);
      const out: string[] = [];
      const text = agyResult(e);
      if (text) out.push(text);
      const err = agyError(e);
      if (err) out.push(`ERROR: ${err}`);
      return out;
    } catch { return []; }
  }).join("\n\n");
}

/** The short `-p` prompt: the real one is in a private file, since a task prompt can pass Linux's 128 KB limit on a
 *  single argument and agy has no way to read a `-p` prompt from stdin. */
export const agyPrompt = (file: string) =>
  `Your complete instructions are in the file ${file}. Read the whole file first, then carry them out exactly as written; reply as it asks.`;
