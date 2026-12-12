// The class a toggle's wrapping element wears: the base name plus the
// on/off and disabled state, so the visual state rides the wrapper while
// the input stays the one truth. Kept here because Checkbox and Switch
// paint the same three states.
export const toggleClass = (
  base: string,
  checked: boolean,
  disabled: boolean
): string => {
  const on = checked ? "is-checked" : "is-unchecked";
  return disabled ? `${base} ${on} is-disabled` : `${base} ${on}`;
};
