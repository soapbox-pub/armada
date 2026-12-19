import { createContext, useContext } from "react";

import { inkOf, type TextInk } from "@/lib/textSpans/paint";
import { builtinThemes } from "@/themes";

/**
 * The active theme's background and text, which coloured message text is floored
 * against. Provided by `AppProvider` from the colours it paints the theme with.
 */
export const TextInkContext = createContext<TextInk>(inkOf(builtinThemes.dark));

export function useTextInk(): TextInk {
  return useContext(TextInkContext);
}
