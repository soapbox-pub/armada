import { useAppContext } from "@/hooks/useAppContext";
import { useIsTouch } from "@/hooks/useIsMobile";
import { useMediaQuery } from "@/hooks/useMediaQuery";

/**
 * Below this the docked roster leaves the chat wrapping at ~50 characters (1024 px) or
 * fewer, so it starts hidden there; the desktop layout itself begins at 900 px.
 */
const ROOMY_QUERY = "(min-width: 1100px)";

/**
 * Whether the desktop member roster is docked (`memberListVisible`), and its toggle. Until the
 * user toggles it on this device it follows the window: shown when there is room, never by
 * default on touch. Once toggled, the choice holds at every width.
 */
export function useMemberListVisible(): [visible: boolean, toggle: () => void] {
  const { config, updateConfig } = useAppContext();
  const isTouch = useIsTouch();
  const roomy = useMediaQuery(ROOMY_QUERY);
  const fallback = !isTouch && roomy;
  const visible = config.memberListVisible ?? fallback;
  const toggle = () => updateConfig((c) => ({ ...c, memberListVisible: !(c.memberListVisible ?? fallback) }));
  return [visible, toggle];
}
