import { apiRequest } from './client';

export interface SignupRequest {
  name: string;
  age?: number;
  email: string;
  password: string;
}

export interface UserProfile {
  _id?: string;
  id?: string;
  name?: string;
  age?: number;
  email?: string;
  /** When the account was created (ISO date). */
  createdAt?: string;
  /** Profile photo from Google, if the account is connected to Google. */
  avatarUrl?: string | null;
  /** False for accounts made with Google that have not set a password yet. */
  hasPassword?: boolean;
  googleConnected?: boolean;
  preferences?: UserPreferences;
  usage?: {
    tokenUsed?: number;
    tokenLimit?: number;
    resetAt?: string;
    /** Tokens used since the account was created. */
    totalTokenUsed?: number;
  };
}

export type ReplyStyle = 'balanced' | 'concise' | 'detailed' | 'friendly';

/** Personalization the user writes in Edit profile. Sova uses it in every reply. */
export interface UserPreferences {
  nickname?: string | null;
  about?: string | null;
  replyStyle?: ReplyStyle;
}

export interface AccountStats {
  chatCount: number;
  messageCount: number;
}

/** Only the name and age can be edited. Send age as null to remove it. */
export interface ProfileUpdate {
  name?: string;
  age?: number | null;
  nickname?: string | null;
  about?: string | null;
  replyStyle?: ReplyStyle;
}

/** Sign-in replies include the full profile, so no extra "who am I?" request is needed. */
export interface SignInResponse {
  message?: string;
  profile?: UserProfile;
}

export function signup(data: SignupRequest) {
  return apiRequest<SignInResponse>('/api/user/signup', {
    method: 'POST',
    body: data,
  });
}

export function login(email: string, password: string) {
  return apiRequest<SignInResponse>('/api/user/login', {
    method: 'POST',
    body: { email, password },
  });
}

export function logout() {
  return apiRequest('/api/user/logout', {
    method: 'POST',
  });
}

export function getProfile() {
  return apiRequest<UserProfile | { user: UserProfile }>('/api/user/profile');
}

export function getAccountStats() {
  return apiRequest<AccountStats>('/api/user/stats');
}

export function updateProfile(update: ProfileUpdate) {
  return apiRequest<UserProfile>('/api/user/profile', {
    method: 'PATCH',
    body: update,
  });
}

/** On success the server also signs out every other device. */
export function changePassword(currentPassword: string, newPassword: string) {
  return apiRequest<{ message: string }>('/api/user/change-password', {
    method: 'POST',
    body: { currentPassword, newPassword },
  });
}

/** Ends every other session. This device gets a fresh session and stays signed in. */
export function logoutOtherDevices() {
  return apiRequest<{ message: string }>('/api/user/logout-others', {
    method: 'POST',
  });
}

/** Signs in (or creates an account) with the ID token from Google's button. */
export function googleSignIn(credential: string) {
  return apiRequest<SignInResponse>('/api/user/google', {
    method: 'POST',
    body: { credential },
  });
}

/** Connects a Google account to the signed-in account (Settings > Security). */
export function linkGoogle(credential: string) {
  return apiRequest<UserProfile>('/api/user/google/link', {
    method: 'POST',
    body: { credential },
  });
}

export function unlinkGoogle() {
  return apiRequest<UserProfile>('/api/user/google/unlink', {
    method: 'POST',
  });
}

/** "Confirm it's you" with the connected Google account; starts a fresh session on this device. */
export function confirmWithGoogle(credential: string) {
  return apiRequest<{ message: string }>('/api/user/google/reauth', {
    method: 'POST',
    body: { credential },
  });
}

/** For accounts made with Google, which have no password yet. Needs a recent sign-in. */
export function setPassword(newPassword: string) {
  return apiRequest<{ message: string }>('/api/user/set-password', {
    method: 'POST',
    body: { newPassword },
  });
}

export function deleteAccount() {
  return apiRequest('/api/user/delete', {
    method: 'POST',
  });
}

export function normalizeProfile(data: unknown): UserProfile {
  if (!data) return {};
  if (typeof data === 'object' && 'user' in data && data.user) {
    return (data as { user: UserProfile }).user;
  }
  return data as UserProfile;
}
