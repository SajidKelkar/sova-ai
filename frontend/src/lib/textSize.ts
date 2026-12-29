// Text size setting for chat messages (Settings -> General). Kept outside ThemeContext so that file
// only exports components and hooks.
export type TextSize = 'small' | 'medium' | 'large';

export const TEXT_SIZES: { id: TextSize; label: string }[] = [
  { id: 'small', label: 'Small' },
  { id: 'medium', label: 'Medium' },
  { id: 'large', label: 'Large' },
];
