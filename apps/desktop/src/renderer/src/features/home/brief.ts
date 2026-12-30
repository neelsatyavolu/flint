import { useMemo } from "react";
import { parseDigest, splitLead, type ParsedDigest } from "../ai/digestParse";
import { useAiAvailability } from "../ai/useAiRun";
import { useCatchUp } from "./catchUpStore";

export type Brief = {
  /** The sentence that says what matters most, for the top of Home. */
  lead: string | null;
  digest: ParsedDigest;
  /** Conversations the brief already covers, so Home doesn't list them again. */
  cited: ReadonlySet<number>;
};

/** The written brief as Home needs it. Null without +AI, or before the first one. */
export function useBrief(): Brief | null {
  const { ready } = useAiAvailability();
  const result = useCatchUp((s) => s.result);
  return useMemo(() => {
    if (!ready || !result) return null;
    const { lead, rest } = splitLead(result.text);
    const digest = parseDigest(rest, result.citations);
    return { lead, digest, cited: new Set(digest.groups.flatMap((g) => g.items.flatMap((i) => (i.threadId === null ? [] : [i.threadId])))) };
  }, [ready, result]);
}
