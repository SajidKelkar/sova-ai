import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  AlertCircle,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Database,
  Eye,
  EyeOff,
  Lock,
  Moon,
  Palette,
  ShieldCheck,
  Smile,
  Sparkles,
  Sun,
  User,
  X,
} from 'lucide-react';
import {
  changePassword,
  confirmWithGoogle,
  getAccountStats,
  linkGoogle,
  logoutOtherDevices,
  setPassword,
  unlinkGoogle,
  updateProfile,
  type ProfileUpdate,
  type ReplyStyle,
  type UserProfile,
} from '@/api/auth';
import { ApiError } from '@/api/client';
import { useTheme } from '@/context/ThemeContext';
import { TEXT_SIZES } from '@/lib/textSize';
import { getPasswordProblem } from '@/lib/passwordRules';
import { PasswordChecklist } from './PasswordChecklist';
import { SegmentedControl } from './SegmentedControl';
import { GoogleButton } from './GoogleButton';

export type SettingsSection = 'general' | 'profile' | 'personalization' | 'security' | 'data';

const SECTIONS: { id: SettingsSection; label: string; summary: string; icon: typeof User }[] = [
  { id: 'general', label: 'General', summary: 'Theme and text size', icon: Palette },
  { id: 'profile', label: 'Profile', summary: 'Your name and details', icon: User },
  { id: 'personalization', label: 'Personalization', summary: 'How Sova replies to you', icon: Sparkles },
  { id: 'security', label: 'Security', summary: 'Password, Google and devices', icon: ShieldCheck },
  { id: 'data', label: 'Data & account', summary: 'Delete chats or your account', icon: Database },
];

// True on phone-sized screens (below the sm breakpoint), updated when the window is resized.
const PHONE_QUERY = '(max-width: 639px)';
function useIsPhone() {
  const [isPhone, setIsPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(PHONE_QUERY).matches);
  useEffect(() => {
    const query = window.matchMedia(PHONE_QUERY);
    const update = () => setIsPhone(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return isPhone;
}

const REPLY_STYLES: { id: ReplyStyle; label: string; hint: string }[] = [
  { id: 'balanced', label: 'Balanced', hint: 'Short by default, deeper when the question needs it.' },
  { id: 'concise', label: 'Concise', hint: 'Short, to-the-point answers.' },
  { id: 'detailed', label: 'Detailed', hint: 'Thorough answers with explanations and examples.' },
  { id: 'friendly', label: 'Friendly', hint: 'A warm, casual and encouraging tone.' },
];
const ABOUT_MAX = 400;

// Visual size of the "A" in the text size control.
const TEXT_SIZE_PREVIEW: Record<string, string> = {
  small: 'text-[11px]',
  medium: 'text-[14px]',
  large: 'text-[18px]',
};

const labelClass = 'mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300';
const optionalTag = <span className="text-xs font-normal text-gray-400 dark:text-gray-500">(optional)</span>;

function errorText(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Unable to connect to the server. Please try again.';
}

// Optional text: blank means "remove it" (null), and unchanged means "do not send".
function textChange(value: string, current: string | null | undefined): string | null | undefined {
  const next = value.trim() || null;
  return next === (current?.trim() || null) ? undefined : next;
}

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div
      className="flex items-start gap-2.5 rounded-xl border border-error-200 bg-error-50 px-3.5 py-2.5 text-sm text-error-700 dark:border-error-500/30 dark:bg-error-500/10 dark:text-error-400"
      role="alert"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
      <span>{message}</span>
    </div>
  );
}

function SectionHeader({ title, description }: { title: string; description: string }) {
  return (
    <div className="mb-5">
      {/* On phones the top bar already shows the title. */}
      <h3 className="text-[17px] font-semibold tracking-tight text-gray-900 max-sm:sr-only dark:text-white">{title}</h3>
      <p className="mt-0.5 text-sm text-gray-500 dark:text-gray-400">{description}</p>
    </div>
  );
}

/** One setting: name and explanation on the left, the control on the right (stacked on phones). */
function SettingRow({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 border-b border-gray-100 py-4 first:pt-0 last:border-0 last:pb-0 dark:border-white/[0.07] sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-sm font-medium text-gray-800 dark:text-gray-100">{title}</p>
        {description && <p className="mt-0.5 text-xs leading-relaxed text-gray-500 dark:text-gray-400">{description}</p>}
      </div>
      <div className="flex-shrink-0">{children}</div>
    </div>
  );
}

function SaveBar({ dirty, saving, saved, label = 'Save changes' }: { dirty: boolean; saving: boolean; saved: boolean; label?: string }) {
  return (
    <div className="flex items-center justify-end gap-3 pt-2">
      {saved && !dirty && (
        <span className="fade-up flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400" role="status">
          <Check className="h-3.5 w-3.5" />
          Saved
        </span>
      )}
      <button type="submit" className="btn-primary min-w-[132px]" disabled={!dirty || saving}>
        {saving ? 'Saving…' : label}
      </button>
    </div>
  );
}

function PasswordInput({
  id,
  label,
  value,
  onChange,
  placeholder,
  autoComplete,
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  autoComplete: string;
  disabled: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div>
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      <div className="relative">
        <Lock className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          className="input-field pl-10 pr-11"
          autoComplete={autoComplete}
          maxLength={72}
          disabled={disabled}
        />
        <button
          type="button"
          onClick={() => setVisible((current) => !current)}
          className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-gray-400 transition-colors hover:text-gray-700 dark:hover:text-gray-200"
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={visible}
        >
          {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- General
function GeneralSection() {
  const { theme, toggleTheme, textSize, setTextSize } = useTheme();
  return (
    <>
      <SectionHeader title="General" description="How Sova looks on this device." />
      <SettingRow title="Theme" description="Dark is easier on the eyes at night.">
        <div className="w-full sm:w-[190px]">
          <SegmentedControl
            ariaLabel="Theme"
            value={theme}
            onChange={(_, event) => toggleTheme(event)}
            options={[
              { id: 'light', label: 'Light theme', content: <><Sun className="h-3.5 w-3.5" />Light</> },
              { id: 'dark', label: 'Dark theme', content: <><Moon className="h-3.5 w-3.5" />Dark</> },
            ]}
          />
        </div>
      </SettingRow>
      <SettingRow title="Text size" description="Size of the messages in your chats.">
        <div className="w-full sm:w-[190px]">
          <SegmentedControl
            ariaLabel="Text size"
            value={textSize}
            onChange={(size) => setTextSize(size)}
            options={TEXT_SIZES.map((option) => ({
              id: option.id,
              label: `${option.label} text`,
              content: <span className={`font-semibold leading-none ${TEXT_SIZE_PREVIEW[option.id]}`}>A</span>,
            }))}
          />
        </div>
      </SettingRow>
    </>
  );
}

// ---------------------------------------------------------------- Profile
function ProfileSection({ user, onSaved }: { user: UserProfile; onSaved: (profile: UserProfile) => void }) {
  const [name, setName] = useState(user.name ?? '');
  const [age, setAge] = useState(typeof user.age === 'number' ? String(user.age) : '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const currentAge = typeof user.age === 'number' ? user.age : null;
  const ageValue = age.trim() === '' ? null : Number(age);
  const dirty = name.trim() !== (user.name ?? '') || ageValue !== currentAge;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName.length < 3 || trimmedName.length > 30) {
      setError('Name must be between 3 and 30 characters.');
      return;
    }
    if (ageValue !== null && (!Number.isInteger(ageValue) || ageValue < 10 || ageValue > 100)) {
      setError('Age must be between 10 and 100, or left empty.');
      return;
    }
    const update: ProfileUpdate = {};
    if (trimmedName !== (user.name ?? '')) update.name = trimmedName;
    if (ageValue !== currentAge) update.age = ageValue;
    if (Object.keys(update).length === 0) return;

    setError(null);
    setSaving(true);
    try {
      const profile = await updateProfile(update);
      onSaved(profile);
      setName(profile.name ?? trimmedName);
      setSaved(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} noValidate>
      <SectionHeader title="Profile" description="Your name and details." />
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_8rem]">
          <div>
            <label htmlFor="profile-name" className={labelClass}>
              Name
            </label>
            <div className="relative">
              <User className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input
                id="profile-name"
                type="text"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setSaved(false);
                }}
                placeholder="Your name"
                maxLength={30}
                className="input-field pl-10"
                autoComplete="name"
                disabled={saving}
              />
            </div>
          </div>
          <div>
            <label htmlFor="profile-age" className="mb-1.5 flex items-baseline gap-1.5 text-sm font-medium text-gray-700 dark:text-gray-300">
              Age {optionalTag}
            </label>
            <div className="relative">
              <Calendar className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input
                id="profile-age"
                type="text"
                value={age}
                onChange={(event) => {
                  setAge(event.target.value.replace(/\D/g, '').slice(0, 3));
                  setSaved(false);
                }}
                placeholder="Age"
                className="input-field pl-10"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                disabled={saving}
              />
            </div>
          </div>
        </div>
        <div>
          <p className={labelClass}>Email</p>
          <p className="truncate rounded-xl border border-dashed border-gray-200 px-4 py-2.5 text-sm text-gray-500 dark:border-white/[0.1] dark:text-gray-400">
            {user.email}
          </p>
          <p className="mt-1.5 text-xs leading-relaxed text-gray-500 dark:text-gray-400">
            You sign in with your email, so it can only be changed once we can send a confirmation code to the new
            address.
          </p>
        </div>
        <FormError message={error} />
        <SaveBar dirty={dirty} saving={saving} saved={saved} />
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- Personalization
function PersonalizationSection({ user, onSaved }: { user: UserProfile; onSaved: (profile: UserProfile) => void }) {
  const preferences = user.preferences ?? {};
  const [nickname, setNickname] = useState(preferences.nickname ?? '');
  const [about, setAbout] = useState(preferences.about ?? '');
  const [replyStyle, setReplyStyle] = useState<ReplyStyle>(preferences.replyStyle ?? 'balanced');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const update: ProfileUpdate = {};
  const nicknameChange = textChange(nickname, preferences.nickname);
  if (nicknameChange !== undefined) update.nickname = nicknameChange;
  const aboutChange = textChange(about, preferences.about);
  if (aboutChange !== undefined) update.about = aboutChange;
  if (replyStyle !== (preferences.replyStyle ?? 'balanced')) update.replyStyle = replyStyle;
  const dirty = Object.keys(update).length > 0;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!dirty) return;
    setError(null);
    setSaving(true);
    try {
      const profile = await updateProfile(update);
      onSaved(profile);
      setNickname(profile.preferences?.nickname ?? '');
      setAbout(profile.preferences?.about ?? '');
      setSaved(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const touch = () => setSaved(false);
  const styleHint = REPLY_STYLES.find((style) => style.id === replyStyle)?.hint;

  return (
    <form onSubmit={handleSubmit} noValidate>
      <SectionHeader title="Personalization" description="Sova uses this in every reply." />
      <div className="space-y-4">
        <div>
          <label htmlFor="profile-nickname" className="mb-1.5 flex items-baseline gap-1.5 text-sm font-medium text-gray-700 dark:text-gray-300">
            What should Sova call you? {optionalTag}
          </label>
          <div className="relative">
            <Smile className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              id="profile-nickname"
              type="text"
              value={nickname}
              onChange={(event) => {
                setNickname(event.target.value);
                touch();
              }}
              placeholder={user.name?.trim().split(/\s+/)[0] || 'A nickname'}
              maxLength={30}
              className="input-field pl-10"
              autoComplete="nickname"
              disabled={saving}
            />
          </div>
        </div>
        <div>
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <label htmlFor="profile-about" className="flex items-baseline gap-1.5 text-sm font-medium text-gray-700 dark:text-gray-300">
              About you {optionalTag}
            </label>
            <span className="text-[11px] tabular-nums text-gray-400 dark:text-gray-500">
              {about.length}/{ABOUT_MAX}
            </span>
          </div>
          <textarea
            id="profile-about"
            value={about}
            onChange={(event) => {
              setAbout(event.target.value.slice(0, ABOUT_MAX));
              touch();
            }}
            placeholder="For example: I'm a student in Pune. Explain things simply, with examples."
            rows={3}
            maxLength={ABOUT_MAX}
            className="input-field min-h-[88px] resize-none leading-relaxed"
            disabled={saving}
          />
        </div>
        <div>
          <p className={labelClass}>Reply style</p>
          <SegmentedControl
            ariaLabel="Reply style"
            value={replyStyle}
            onChange={(style) => {
              setReplyStyle(style);
              touch();
            }}
            options={REPLY_STYLES.map((style) => ({ id: style.id, label: `${style.label} replies`, content: style.label }))}
          />
          {styleHint && <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">{styleHint}</p>}
        </div>
        <FormError message={error} />
        <SaveBar dirty={dirty} saving={saving} saved={saved} />
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- Security
function SecuritySection({
  user,
  active,
  onPasswordChanged,
  onPasswordSet,
  onSignedOutOthers,
  onProfileSaved,
}: {
  user: UserProfile;
  active: boolean;
  onPasswordChanged: () => void;
  onPasswordSet: () => void;
  onSignedOutOthers: () => void;
  onProfileSaved: (profile: UserProfile, message?: string) => void;
}) {
  // Accounts made with Google have no password until they set one.
  const hasPassword = user.hasPassword !== false;
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [googleBusy, setGoogleBusy] = useState(false);
  // Setting a password needs a recent sign-in; then the user confirms with Google first.
  const [needsConfirm, setNeedsConfirm] = useState(false);
  const [googleError, setGoogleError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (hasPassword && !currentPassword) {
      setError('Enter your current password.');
      return;
    }
    const problem = getPasswordProblem(newPassword);
    if (problem) {
      setError(problem);
      return;
    }
    if (hasPassword && newPassword === currentPassword) {
      setError('Your new password must be different from the current one.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('The new passwords do not match.');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      if (hasPassword) {
        await changePassword(currentPassword, newPassword);
        onPasswordChanged();
      } else {
        await setPassword(newPassword);
        onPasswordSet();
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      if (err instanceof ApiError && (err.body as { code?: string } | null)?.code === 'REAUTH_REQUIRED') {
        setNeedsConfirm(true);
        setError(null);
      } else {
        setError(errorText(err));
      }
    } finally {
      setSaving(false);
    }
  };

  // After confirming with Google, finish setting the password that is already typed in.
  const handleConfirmWithGoogle = async (credential: string) => {
    setError(null);
    setSaving(true);
    try {
      await confirmWithGoogle(credential);
      await setPassword(newPassword);
      setNeedsConfirm(false);
      setNewPassword('');
      setConfirmPassword('');
      onPasswordSet();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSignOutOthers = async () => {
    setSignOutError(null);
    setSigningOut(true);
    try {
      await logoutOtherDevices();
      setConfirmSignOut(false);
      onSignedOutOthers();
    } catch (err) {
      setSignOutError(errorText(err));
    } finally {
      setSigningOut(false);
    }
  };

  const handleConnectGoogle = async (credential: string) => {
    setGoogleError(null);
    setGoogleBusy(true);
    try {
      onProfileSaved(await linkGoogle(credential), 'Google account connected');
    } catch (err) {
      setGoogleError(errorText(err));
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleDisconnectGoogle = async () => {
    setGoogleError(null);
    setGoogleBusy(true);
    try {
      onProfileSaved(await unlinkGoogle(), 'Google account disconnected');
    } catch (err) {
      setGoogleError(errorText(err));
    } finally {
      setGoogleBusy(false);
    }
  };

  const filled = Boolean(currentPassword || newPassword || confirmPassword);

  return (
    <>
      <SectionHeader title="Security" description="Keep your account safe." />
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div>
          <p className="text-sm font-medium text-gray-800 dark:text-gray-100">
            {hasPassword ? 'Change password' : 'Set a password'}
          </p>
          {!hasPassword && (
            <p className="mt-0.5 text-xs leading-relaxed text-gray-500 dark:text-gray-400">
              You sign in with Google. Add a password to also sign in with your email.
            </p>
          )}
        </div>
        {hasPassword && (
          <PasswordInput
            id="current-password"
            label="Current password"
            value={currentPassword}
            onChange={setCurrentPassword}
            placeholder="Enter your current password"
            autoComplete="current-password"
            disabled={saving}
          />
        )}
        <div>
          <PasswordInput
            id="new-password"
            label="New password"
            value={newPassword}
            onChange={setNewPassword}
            placeholder="At least 8 characters"
            autoComplete="new-password"
            disabled={saving}
          />
          <PasswordChecklist password={newPassword} />
        </div>
        <PasswordInput
          id="confirm-password"
          label="Confirm new password"
          value={confirmPassword}
          onChange={setConfirmPassword}
          placeholder="Type it again"
          autoComplete="new-password"
          disabled={saving}
        />
        {needsConfirm && !hasPassword && (
          <div className="space-y-2.5 rounded-xl border border-gray-200 p-3.5 dark:border-white/[0.1]" role="status">
            <p className="text-xs leading-relaxed text-gray-600 dark:text-gray-300">
              For your security, confirm it's you with the Google account connected to Sova. Your new password
              will be saved right after.
            </p>
            {active && <GoogleButton text="continue_with" onCredential={handleConfirmWithGoogle} disabled={saving} />}
          </div>
        )}
        <FormError message={error} />
        <SaveBar dirty={filled} saving={saving} saved={false} label={hasPassword ? 'Update password' : 'Set password'} />
      </form>

      <div className="mt-6 border-t border-gray-100 pt-5 dark:border-white/[0.07]">
        <SettingRow
          title="Google account"
          description={
            user.googleConnected
              ? hasPassword
                ? `Connected. You can also sign in with Google as ${user.email}.`
                : 'Connected. Set a password above before you can disconnect Google.'
              : `Sign in with one click using the Google account for ${user.email}.`
          }
        >
          {user.googleConnected ? (
            <div className="flex items-center gap-2">
              <span className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
                <Check className="h-3.5 w-3.5" />
                Connected
              </span>
              <button
                type="button"
                className="btn-secondary"
                onClick={handleDisconnectGoogle}
                disabled={googleBusy || !hasPassword}
              >
                {googleBusy ? 'Disconnecting…' : 'Disconnect'}
              </button>
            </div>
          ) : (
            <div className="w-full sm:w-[240px]">
              {active && <GoogleButton text="continue_with" onCredential={handleConnectGoogle} disabled={googleBusy} />}
            </div>
          )}
        </SettingRow>
        <FormError message={googleError} />
      </div>

      <div className="mt-5 border-t border-gray-100 pt-5 dark:border-white/[0.07]">
        <SettingRow
          title="Sign out of all other devices"
          description="Ends every session except this one, for example on a phone you no longer use."
        >
          {confirmSignOut ? (
            <div className="flex gap-2">
              <button type="button" className="btn-secondary" onClick={() => setConfirmSignOut(false)} disabled={signingOut}>
                Cancel
              </button>
              <button type="button" className="btn-primary" onClick={handleSignOutOthers} disabled={signingOut}>
                {signingOut ? 'Signing out…' : 'Sign out others'}
              </button>
            </div>
          ) : (
            <button type="button" className="btn-secondary" onClick={() => setConfirmSignOut(true)}>
              Sign out others
            </button>
          )}
        </SettingRow>
        <FormError message={signOutError} />
      </div>
    </>
  );
}
// ---------------------------------------------------------------- Data & account
function DataSection({
  chatCount,
  isSending,
  onDeleteAllChats,
  onDeleteAccount,
}: {
  chatCount: number;
  isSending: boolean;
  onDeleteAllChats: () => void;
  onDeleteAccount: () => void;
}) {
  // The sidebar only holds the most recent chats, so ask the server for the real number.
  const [serverCount, setServerCount] = useState<number | null>(null);
  useEffect(() => {
    let current = true;
    getAccountStats()
      .then((stats) => {
        if (current) setServerCount(stats.chatCount);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [chatCount]);
  const total = serverCount ?? chatCount;
  const chatsLabel = total === 1 ? '1 conversation' : `${total.toLocaleString()} conversations`;
  return (
    <>
      <SectionHeader title="Data & account" description="Your conversations and your account." />
      <SettingRow
        title="Delete all chats"
        description={
          total > 0
            ? `Removes ${chatsLabel} and every message in ${total === 1 ? 'it' : 'them'}. This cannot be undone.`
            : 'You have no conversations yet.'
        }
      >
        <button
          type="button"
          className="btn-secondary"
          onClick={onDeleteAllChats}
          disabled={total === 0 || isSending}
          title={isSending ? 'Wait for the current reply to finish' : undefined}
        >
          Delete all
        </button>
      </SettingRow>
      <SettingRow
        title="Delete account"
        description="Permanently deletes your account, your chats and your settings."
      >
        <button type="button" className="btn-danger" onClick={onDeleteAccount}>
          Delete account
        </button>
      </SettingRow>
    </>
  );
}

// ---------------------------------------------------------------- Dialog
interface SettingsDialogProps {
  user: UserProfile;
  initialSection?: SettingsSection;
  chatCount: number;
  isSending: boolean;
  onClose: () => void;
  onProfileSaved: (profile: UserProfile, message?: string) => void;
  onPasswordChanged: () => void;
  onPasswordSet: () => void;
  onSignedOutOthers: () => void;
  onDeleteAllChats: () => void;
  onDeleteAccount: () => void;
}

export function SettingsDialog({
  user,
  initialSection,
  chatCount,
  isSending,
  onClose,
  onProfileSaved,
  onPasswordChanged,
  onPasswordSet,
  onSignedOutOthers,
  onDeleteAllChats,
  onDeleteAccount,
}: SettingsDialogProps) {
  const isPhone = useIsPhone();
  const [section, setSection] = useState<SettingsSection>(initialSection ?? 'general');
  // Phones show the list of sections first (unless a section was asked for), then one section at a
  // time with a back button, like the settings app on a phone.
  const [phoneView, setPhoneView] = useState<'list' | 'section'>(initialSection ? 'section' : 'list');
  const showList = isPhone && phoneView === 'list';
  const current = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];

  const openSection = (id: SettingsSection) => {
    setSection(id);
    setPhoneView('section');
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // On a phone, Escape (or a keyboard's back) first returns to the list.
      if (isPhone && phoneView === 'section') setPhoneView('list');
      else onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, isPhone, phoneView]);

  // Every section stays mounted (only hidden), so switching sections never loses typed changes.
  const panels: Record<SettingsSection, ReactNode> = {
    general: <GeneralSection />,
    profile: <ProfileSection user={user} onSaved={onProfileSaved} />,
    personalization: <PersonalizationSection user={user} onSaved={onProfileSaved} />,
    security: (
      <SecuritySection
        user={user}
        active={section === 'security' && !showList}
        onPasswordChanged={onPasswordChanged}
        onPasswordSet={onPasswordSet}
        onSignedOutOthers={onSignedOutOthers}
        onProfileSaved={onProfileSaved}
      />
    ),
    data: (
      <DataSection
        chatCount={chatCount}
        isSending={isSending}
        onDeleteAllChats={onDeleteAllChats}
        onDeleteAccount={onDeleteAccount}
      />
    ),
  };

  const closeButton = (
    <button type="button" onClick={onClose} className="settings-icon-btn" aria-label="Close settings">
      <X className="h-[18px] w-[18px]" />
    </button>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label="Settings">
      <div className="overlay-in absolute inset-0 bg-black/45 backdrop-blur-[10px]" onClick={onClose} />
      <div className="dialog-in relative flex h-[100dvh] w-full flex-col overflow-hidden border-gray-200/80 bg-white shadow-[0_28px_90px_rgba(0,0,0,0.25)] dark:border-white/[0.1] dark:bg-[#1c1c1f] sm:h-[min(620px,calc(100dvh-2rem))] sm:max-w-[780px] sm:flex-row sm:rounded-[26px] sm:border">
        {/* Phones: a top bar with the title (and a back button inside a section). */}
        {isPhone && (
          <div className="settings-phone-bar">
            {phoneView === 'section' ? (
              <button type="button" onClick={() => setPhoneView('list')} className="settings-icon-btn -ml-2" aria-label="Back to settings">
                <ChevronLeft className="h-5 w-5" />
              </button>
            ) : (
              <span className="w-1" aria-hidden="true" />
            )}
            <h2 id="settings-title" className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-tight text-gray-900 dark:text-white">
              {phoneView === 'section' ? current.label : 'Settings'}
            </h2>
            {closeButton}
          </div>
        )}

        {/* The list of sections: a side column on larger screens, a full page on phones. */}
        {(!isPhone || showList) && (
          <div
            className={
              isPhone
                ? 'settings-phone-list min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-8 pt-2'
                : 'w-[210px] flex-shrink-0 border-r border-gray-100 bg-black/[0.015] dark:border-white/[0.07] dark:bg-white/[0.015]'
            }
          >
            {!isPhone && (
              <div className="px-5 pb-4 pt-6">
                <h2 id="settings-title" className="text-[19px] font-semibold tracking-tight text-gray-900 dark:text-white">
                  Settings
                </h2>
              </div>
            )}
            {isPhone && (
              <div className="mb-4 flex items-center gap-3 rounded-2xl bg-black/[0.03] p-3.5 dark:bg-white/[0.04]">
                <span className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-gray-900 text-[15px] font-semibold text-white dark:bg-white dark:text-gray-900">
                  {(user.name || user.email || '?').trim().charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[15px] font-semibold text-gray-900 dark:text-white">{user.name}</span>
                  <span className="block truncate text-[13px] text-gray-500 dark:text-gray-400">{user.email}</span>
                </span>
              </div>
            )}
            <nav aria-label="Settings sections" className={isPhone ? 'settings-phone-group' : 'flex flex-col gap-1 px-3 pb-3'}>
              {SECTIONS.map(({ id, label, summary, icon: Icon }) => {
                const active = !isPhone && section === id;
                return isPhone ? (
                  <button key={id} type="button" onClick={() => openSection(id)} className="settings-phone-row">
                    <span className="settings-phone-icon" aria-hidden="true">
                      <Icon className="h-[18px] w-[18px]" />
                    </span>
                    <span className="min-w-0 flex-1 text-left">
                      <span className="block text-[15px] font-medium text-gray-900 dark:text-white">{label}</span>
                      <span className="block truncate text-[12.5px] text-gray-500 dark:text-gray-400">{summary}</span>
                    </span>
                    <ChevronRight className="h-4 w-4 flex-shrink-0 text-gray-400" aria-hidden="true" />
                  </button>
                ) : (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSection(id)}
                    aria-current={active ? 'page' : undefined}
                    className={`flex items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2 text-[13.5px] transition-colors ${
                      active
                        ? 'bg-black/[0.06] font-medium text-gray-900 dark:bg-white/[0.08] dark:text-white'
                        : 'text-gray-600 hover:bg-black/[0.04] hover:text-gray-900 dark:text-gray-400 dark:hover:bg-white/[0.05] dark:hover:text-white'
                    }`}
                  >
                    <Icon className="h-4 w-4 flex-shrink-0" />
                    {label}
                  </button>
                );
              })}
            </nav>
          </div>
        )}

        {/* The open section. Hidden (not unmounted) behind the list on phones, so nothing typed is lost. */}
        <div
          key={isPhone ? `${section}-${phoneView}` : 'panel'}
          hidden={showList}
          className={`relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-10 pt-4 sm:px-8 sm:pb-8 sm:pt-7 ${isPhone ? 'settings-slide-in' : ''}`}
        >
          {!isPhone && <div className="absolute right-4 top-4">{closeButton}</div>}
          {SECTIONS.map(({ id, label }) => (
            <section key={id} hidden={section !== id} aria-label={label}>
              {panels[id]}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
