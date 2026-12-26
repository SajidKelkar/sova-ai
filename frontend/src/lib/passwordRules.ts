// The same password rules the server checks, shown live while typing (signup and password change).
export interface PasswordRule {
  label: string;
  met: boolean;
}

export const MAX_PASSWORD_BYTES = 72;

export function getPasswordRules(password: string): PasswordRule[] {
  return [
    { label: '8+ characters', met: password.length >= 8 },
    { label: 'Uppercase letter', met: /[A-Z]/.test(password) },
    { label: 'Lowercase letter', met: /[a-z]/.test(password) },
    { label: 'A number', met: /[0-9]/.test(password) },
    { label: 'A special character', met: /[^A-Za-z0-9]/.test(password) },
  ];
}

/** A readable reason the password is not accepted yet, or null when it is fine. */
export function getPasswordProblem(password: string): string | null {
  if (password.length < 8 || new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) {
    return 'Password must be at least 8 characters and at most 72 bytes long.';
  }
  if (getPasswordRules(password).some((rule) => !rule.met)) {
    return 'Password must include uppercase, lowercase, number, and special characters.';
  }
  return null;
}