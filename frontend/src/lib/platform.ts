// Phones and tablets: the message box is not focused automatically (that would pop up the keyboard)
// and Enter adds a new line instead of sending.
export const IS_TOUCH_DEVICE =
  typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
