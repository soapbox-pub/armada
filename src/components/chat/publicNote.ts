import { createContext } from "react";

/**
 * Set around a public note rendered inside a chat (`EmbeddedNote`): its content is the
 * open network's, never a Concord rumor, so a community emoji it claims stays text
 * (CORD-04 §11) whatever room it is shown in.
 */
export const PublicNoteContext = createContext(false);
