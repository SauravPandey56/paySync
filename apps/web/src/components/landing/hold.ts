import { useState } from "react";

/**
 * Holds moving content still while someone points at it or reaches it by keyboard.
 * Acting on it releases the hold, so the result of the action can play. Touch never holds, since a finger does not hover.
 */
export function useHold() {
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  return {
    held: pointed || focused,
    release: () => { setPointed(false); setFocused(false); },
    pointer: {
      onPointerEnter: (event: React.PointerEvent) => { if (event.pointerType !== "touch") setPointed(true); },
      onPointerLeave: () => setPointed(false),
    },
    focus: {
      onFocus: (event: React.FocusEvent) => { if (event.target.matches(":focus-visible")) setFocused(true); },
      onBlur: () => setFocused(false),
    },
  };
}
