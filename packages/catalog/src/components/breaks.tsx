import * as React from "react";

/**
 * Where a long name may go on to another line: after a dot, dash, underscore, slash, bracket or
 * colon, and before a capital that starts a word, so `expressCheckoutForReturningCustomers` breaks
 * between its words rather than inside one. Anywhere else stays a last resort.
 */
const BREAKS = /([./_\-\]:])|([a-z0-9])(?=[A-Z])/g;

/** A name's parts between its breaks, without lookbehind, which older Safari cannot parse */
const split = (name: string) => name.replace(BREAKS, "$1$2\u0000").split("\u0000").filter(Boolean);

/** A name, or a path of names, with its breaks */
export const Breakable = (props: { name: string }) => (
  <>
    {split(props.name).map((part, index) => (
      <React.Fragment key={index}>
        {index > 0 && <wbr />}
        {part}
      </React.Fragment>
    ))}
  </>
);
