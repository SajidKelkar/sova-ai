import type { MouseEvent, ReactNode } from 'react';

export interface SegmentOption<T extends string> {
  id: T;
  /** Read by screen readers and used as the tooltip. */
  label: string;
  content: ReactNode;
}

interface SegmentedControlProps<T extends string> {
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T, event: MouseEvent<HTMLButtonElement>) => void;
  ariaLabel: string;
}

// One highlight that slides between the options (a GPU transform, so nothing re-lays out),
// instead of every button animating its own background.
export function SegmentedControl<T extends string>({ options, value, onChange, ariaLabel }: SegmentedControlProps<T>) {
  const index = Math.max(0, options.findIndex((option) => option.id === value));
  return (
    <div
      className="relative grid rounded-lg bg-black/[0.05] p-1 dark:bg-white/[0.06]"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      role="group"
      aria-label={ariaLabel}
    >
      <span
        aria-hidden="true"
        className="segmented-thumb pointer-events-none absolute bottom-1 left-1 top-1 rounded-md bg-white shadow-[0_1px_3px_rgba(0,0,0,0.12)] dark:bg-white/[0.14] dark:shadow-none"
        style={{
          width: `calc((100% - 8px) / ${options.length})`,
          transform: `translateX(${index * 100}%)`,
        }}
      />
      {options.map((option) => {
        const selected = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            onClick={(event) => {
              if (!selected) onChange(option.id, event);
            }}
            aria-label={option.label}
            aria-pressed={selected}
            title={option.label}
            className={`relative z-[1] flex h-7 items-center justify-center gap-1.5 rounded-md text-[12px] font-medium outline-none transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-gray-400 ${
              selected
                ? 'text-gray-900 dark:text-white'
                : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
            }`}
          >
            {option.content}
          </button>
        );
      })}
    </div>
  );
}