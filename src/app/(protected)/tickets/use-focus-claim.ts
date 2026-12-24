import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

const NON_TEXT_INPUTS = ["button", "checkbox", "radio", "reset", "submit"];

function isEntryField(element: Element | null): boolean {
  if (element instanceof HTMLInputElement)
    return !NON_TEXT_INPUTS.includes(element.type);
  return (
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement ||
    (element instanceof HTMLElement && element.isContentEditable)
  );
}

/**
 * Moves focus to the result of an action without interrupting the user.
 *
 * Call `claimFocus()` when the action starts, then pass the target to the
 * returned function after setting the state that renders it. Focus moves in
 * that commit, so there is no later frame that could run mid-typing. It does
 * not move if the user has since gone to another entry field or typed.
 */
export function useFocusClaim() {
  const inputCount = useRef(0);
  const pending = useRef<{
    target: RefObject<HTMLElement | null>;
    origin: Element | null;
    inputsAtStart: number;
  } | null>(null);

  useEffect(() => {
    const count = () => {
      inputCount.current += 1;
    };
    document.addEventListener("input", count, true);
    return () => document.removeEventListener("input", count, true);
  }, []);

  useLayoutEffect(() => {
    const claim = pending.current;
    if (!claim) return;
    pending.current = null;
    const active = document.activeElement;
    const userIsBusy =
      isEntryField(active) &&
      (active !== claim.origin || inputCount.current !== claim.inputsAtStart);
    if (!userIsBusy) claim.target.current?.focus();
  });

  return function claimFocus() {
    const origin = document.activeElement;
    const inputsAtStart = inputCount.current;
    return (target: RefObject<HTMLElement | null>) => {
      pending.current = { target, origin, inputsAtStart };
    };
  };
}
