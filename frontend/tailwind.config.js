import colors from 'tailwindcss/colors';

// The whole product is strictly grey and black. Every color family the app might use is mapped
// to the neutral greys, so a stray class can never introduce a hue.
const neutral = colors.neutral;

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  // hover: styles only apply on devices that can really hover (a mouse). On touch screens they
  // would stick after a tap (a card staying lifted, a menu item staying highlighted).
  future: {
    hoverOnlyWhenSupported: true,
  },
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        gray: neutral,
        slate: neutral,
        zinc: neutral,
        primary: neutral,
        accent: neutral,
        // Every other color family is grey too, so a stray red-50 or blue-500 can never add a hue.
        red: neutral,
        rose: neutral,
        pink: neutral,
        orange: neutral,
        amber: neutral,
        yellow: neutral,
        green: neutral,
        emerald: neutral,
        blue: neutral,
        indigo: neutral,
        violet: neutral,
        purple: neutral,
        // Theme-aware ink: near-black in the light theme, near-white in the dark theme.
        // The values come from CSS variables (see index.css).
        brand: {
          1: 'rgb(var(--brand-1) / <alpha-value>)',
          2: 'rgb(var(--brand-2) / <alpha-value>)',
          on: 'rgb(var(--brand-on) / <alpha-value>)',
        },
        // Status colors are greys too: status is shown with icons and weight, not hue.
        success: { 50: neutral[50], 100: neutral[100], 500: neutral[500], 600: neutral[600], 700: neutral[700] },
        warning: { 50: neutral[50], 100: neutral[100], 500: neutral[500], 600: neutral[600], 700: neutral[700] },
        error: { 50: neutral[50], 100: neutral[100], 200: neutral[300], 400: neutral[400], 500: neutral[500], 600: neutral[700], 700: neutral[800] },
      },
    },
  },
  plugins: [],
};
