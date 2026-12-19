import { useEffect } from "react";

import { floodPolicy, setActiveFloodPolicy, type FloodPolicy } from "@/concord/lib/floodPolicy";
import { useAppConfigField } from "@/hooks/useAppConfigField";

/** The reader's flood tuning (Settings › Chat), interned so it is a stable dependency. */
export function useFloodPolicy(): FloodPolicy {
  const policy = floodPolicy(useAppConfigField("spamSensitivity"), useAppConfigField("spamExemptBridged"));
  // The remembered verdicts follow it too, for every fold that reads them.
  useEffect(() => setActiveFloodPolicy(policy), [policy]);
  return policy;
}
