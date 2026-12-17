import { useCallback } from "react";

import { useAppContext } from "@/hooks/useAppContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useStableNavigate } from "@/hooks/useStableNavigate";

/**
 * Where Android back from a community's or server's channel list goes before it
 * leaves the app: Messages. Undefined where there is no Messages to go to (DMs
 * off, or signed out in an invite preview), so back leaves the app as before.
 */
export function useBackToMessages(): (() => void) | undefined {
  const { config } = useAppContext();
  const { user } = useCurrentUser();
  const navigate = useStableNavigate();
  const toMessages = useCallback(() => navigate("/dm"), [navigate]);
  return user && !config.dmsDisabled ? toMessages : undefined;
}
