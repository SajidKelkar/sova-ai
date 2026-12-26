import { createElement, lazy } from 'react';

// The reply formatter (Markdown, tables, code) is the biggest part of the app and the home screen does
// not need it. It is split out of the first download so the page shows up faster, then fetched quietly
// once the page is idle, so it is ready before the first reply arrives.

type MarkdownModule = typeof import('@/components/MarkdownRenderer');

const RELOAD_KEY = 'sova-reloaded-for-update';

/** Call once the app has loaded fine, so a later update can reload again. */
export function clearUpdateReloadFlag() {
  try {
    sessionStorage.removeItem(RELOAD_KEY);
  } catch {
    // Ignore.
  }
}

// After a new deploy, a tab that was already open still asks for the old file names, which no longer
// exist. That only explains the failure if the site itself is reachable; when the connection is down,
// reloading would just lose the open chat.
async function isNewVersionLikely(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  try {
    const response = await fetch('/', { cache: 'no-store', method: 'HEAD' });
    return response.ok;
  } catch {
    return false;
  }
}

function reloadOnce(): boolean {
  try {
    if (sessionStorage.getItem(RELOAD_KEY) === '1') return false;
    sessionStorage.setItem(RELOAD_KEY, '1');
  } catch {
    return false; // Storage blocked: never risk a reload loop.
  }
  window.location.reload();
  return true;
}

// Shown if the formatter cannot be downloaded at all: the reply stays readable as plain text.
function PlainTextReply({ content }: { content: string; highlight?: boolean }) {
  return createElement('div', { className: 'markdown-body whitespace-pre-wrap text-sm leading-relaxed' }, content);
}

async function loadMarkdown(): Promise<MarkdownModule> {
  try {
    return await import('@/components/MarkdownRenderer');
  } catch (error) {
    if ((await isNewVersionLikely()) && reloadOnce()) {
      return new Promise<MarkdownModule>(() => undefined);
    }
    console.warn('Reply formatting could not be loaded; showing plain text.', error);
    return { MarkdownRenderer: PlainTextReply } as unknown as MarkdownModule;
  }
}

export const LazyMarkdownRenderer = lazy(() =>
  loadMarkdown().then((module) => ({ default: module.MarkdownRenderer })),
);

let prefetch: Promise<unknown> | null = null;

/** Downloads the reply formatter in the background. A failed download is tried again next time. */
export function prefetchLazyParts() {
  if (prefetch) return;
  prefetch = import('@/components/MarkdownRenderer').catch(() => {
    prefetch = null;
  });
}
