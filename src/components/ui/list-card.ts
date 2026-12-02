// One card for a list of rows: Settings groups, a community's audit log, reports,
// invites and members, forum and project lists. Rows are parted by a 2px gap of the
// surface behind the card, not a drawn line (`.divided` in index.css).

/** The rows' gaps only, for a list inside a card that has its own header. */
export const LIST_DIVIDED = "divided";

export const LIST_CARD = `${LIST_DIVIDED} bg-chrome clip-panel overflow-hidden`;
