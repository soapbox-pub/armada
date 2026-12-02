// A form page docked in the main column (Settings, Manage community): the page and its
// top bar are one column, sharing both edges, capped at 60rem and centred beyond that.

/** The top bar's width, for a bar that keeps `mx-gutter`. */
export const FORM_BAR = "w-[calc(100%-2*var(--gutter))] max-w-[60rem] self-center";

/**
 * The scroller holding the page: a 12px scrollbar gutter on BOTH edges, so the box the
 * page centres in is symmetric and its edges are the bar's (a one-sided scrollbar
 * shifted the page 6px left of its bar).
 */
export const FORM_SCROLLER = "scrollbar-stable [scrollbar-gutter:stable_both-edges]";

/** The page: the bar's edges. Touch draws no scrollbar, so there the gutter is padding. */
export const FORM_PAGE = "mx-auto w-full max-w-[60rem] touch:max-w-[calc(60rem+2*var(--gutter))] touch:px-gutter";
