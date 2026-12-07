import type { Side } from '../shared/diff';
import type { ContextResponse, FileTokens, QaMessage, SessionData, WalkthroughState } from '../shared/types';

/**
 * Data access for the viewer. A live page talks to the local `crh view`
 * server; an exported page reads everything from a JSON block embedded in the
 * HTML and never makes a request.
 */

const embeddedEl = document.getElementById('crh-data');
const embedded: SessionData | null = embeddedEl ? (JSON.parse(embeddedEl.textContent ?? 'null') as SessionData | null) : null;

export const isExport = embedded !== null;

let token = '';
if (!isExport) {
  const params = new URLSearchParams(location.search);
  const fromUrl = params.get('token');
  token = fromUrl ?? sessionStorage.getItem('crh-token') ?? '';
  if (fromUrl) {
    // Keep the token out of the address bar and history once it is stored.
    sessionStorage.setItem('crh-token', fromUrl);
    history.replaceState(null, '', location.pathname);
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { 'x-crh-token': token, 'content-type': 'application/json', ...(init?.headers ?? {}) } });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, body.error ?? `Request failed (${res.status})`);
  return body as T;
}

const localKey = (sha: string) => `crh-progress-${sha}`;

export async function fetchSession(reload = false): Promise<SessionData> {
  if (embedded) {
    const sha = embedded.walkthrough?.meta.head.sha ?? 'none';
    try {
      const saved = localStorage.getItem(localKey(sha));
      if (saved) return { ...embedded, state: JSON.parse(saved) as WalkthroughState };
    } catch {
      // Private browsing or file:// restrictions: progress simply is not kept.
    }
    return embedded;
  }
  return request<SessionData>(`/api/session${reload ? '?reload=1' : ''}`);
}

/** `flush` is for the moment the page goes away: the request must outlive the document. */
export async function persistState(sha: string, state: WalkthroughState, flush = false): Promise<void> {
  if (isExport) {
    try {
      localStorage.setItem(localKey(sha), JSON.stringify(state));
    } catch {
      // ignore
    }
    return;
  }
  await request('/api/state', { method: 'PUT', body: JSON.stringify(state), ...(flush ? { keepalive: true } : {}) });
}

const tokenCache = new Map<string, Promise<FileTokens | null>>();

export function fetchTokens(file: string): Promise<FileTokens | null> {
  if (embedded) return Promise.resolve(embedded.tokens?.[file] ?? null);
  let p = tokenCache.get(file);
  if (!p) {
    p = request<{ tokens: FileTokens | null }>(`/api/tokens?file=${encodeURIComponent(file)}`)
      .then((r) => r.tokens)
      .catch(() => null);
    tokenCache.set(file, p);
  }
  return p;
}

export function clearTokenCache(): void {
  tokenCache.clear();
}

export function fetchContext(file: string, side: Side, start: number, end: number): Promise<ContextResponse> {
  return request<ContextResponse>(`/api/context?file=${encodeURIComponent(file)}&side=${side}&start=${start}&end=${end}`);
}

export function askQuestion(stepId: string, question: string): Promise<QaMessage> {
  return request<QaMessage>('/api/questions', { method: 'POST', body: JSON.stringify({ stepId, question }) });
}

export interface ServerEvents {
  onQa(message: QaMessage): void;
  onReload(): void;
}

export function subscribe(handlers: ServerEvents): () => void {
  if (isExport) return () => undefined;
  const source = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
  source.addEventListener('qa', (e) => handlers.onQa(JSON.parse((e as MessageEvent<string>).data) as QaMessage));
  source.addEventListener('reload', () => handlers.onReload());
  return () => source.close();
}
