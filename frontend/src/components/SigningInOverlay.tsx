import { GoogleMark } from './GoogleMark';

/** Shown over a sign-in dialog right after Google hands over the account, until Sova is ready. */
export function SigningInOverlay({ label = 'Signing you in with Google…' }: { label?: string }) {
  return (
    <div
      className="overlay-in absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 rounded-[inherit] bg-white/95 dark:bg-[#1c1c1f]/95"
      role="status"
      aria-live="polite"
    >
      <div className="relative flex h-14 w-14 items-center justify-center">
        <span className="absolute inset-0 animate-spin rounded-full border-2 border-gray-200 border-t-gray-900 dark:border-white/15 dark:border-t-white" />
        <GoogleMark className="h-6 w-6" />
      </div>
      <p className="text-sm font-medium text-gray-700 dark:text-gray-200">{label}</p>
    </div>
  );
}