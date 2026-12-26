import { Check } from 'lucide-react';
import { getPasswordRules } from '@/lib/passwordRules';

/** Live checklist of the password rules, shown while a password is being typed. */
export function PasswordChecklist({ password }: { password: string }) {
  if (!password) return null;
  return (
    <ul className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1" aria-label="Password requirements">
      {getPasswordRules(password).map((rule) => (
        <li
          key={rule.label}
          className={`flex items-center gap-1.5 text-xs transition-colors ${
            rule.met ? 'text-success-600 dark:text-success-500' : 'text-gray-400 dark:text-gray-500'
          }`}
        >
          <span
            className={`flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center rounded-full border ${
              rule.met ? 'border-success-500 bg-success-500 text-white' : 'border-gray-300 dark:border-white/20'
            }`}
            aria-hidden="true"
          >
            {rule.met && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
          </span>
          <span>{rule.label}</span>
          <span className="sr-only">{rule.met ? '(done)' : '(missing)'}</span>
        </li>
      ))}
    </ul>
  );
}