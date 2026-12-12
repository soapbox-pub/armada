import { createContext } from "react";

/**
 * True where message rows are listed without day dividers (search results), so
 * a row showing message times carries the date as well as the clock time.
 */
export const UndividedRowsContext = createContext(false);
