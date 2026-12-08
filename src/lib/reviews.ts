import type { SharedSnapshot } from './shareSnapshot';

export interface ReviewComment {
  id: string;
  pageId: string;
  author: string;
  content: string;
  createdAt: string;
  status?: 'Open' | 'Resolved';
  releaseId?: string;
  version?: string;
}

export interface ReviewLink {
  id: string;
  owner: string;
  ready: boolean;
}

export function randomReviewKey(length: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), byte => byte.toString(16).padStart(2, '0')).join('');
}

const storageKey = (releaseId: string) => 'productspace.review.' + releaseId;

export function savedReview(releaseId: string): ReviewLink | null {
  try {
    return JSON.parse(localStorage.getItem(storageKey(releaseId)) ?? 'null');
  } catch {
    return null;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch('/api/reviews' + path, { ...init, cache: 'no-store' });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('当前站点尚未运行评审服务，可生成只读分享链接。');
  }
  const body = await response.json();
  if (!response.ok) throw new Error(typeof body === 'string' ? body : '评审服务暂时不可用');
  return body as T;
}

export async function createReview(snapshot: SharedSnapshot): Promise<ReviewLink> {
  const key = storageKey(snapshot.release.id);
  const link = savedReview(snapshot.release.id) ?? { id: randomReviewKey(24), owner: randomReviewKey(24), ready: false };
  localStorage.setItem(key, JSON.stringify(link));
  await request('/' + link.id, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-review-owner': link.owner },
    body: JSON.stringify(snapshot)
  });
  link.ready = true;
  localStorage.setItem(key, JSON.stringify(link));
  return link;
}

export async function revokeReview(releaseId: string, link: ReviewLink) {
  await request('/' + link.id, { method: 'DELETE', headers: { 'x-review-owner': link.owner } });
  localStorage.removeItem(storageKey(releaseId));
}

export function loadReview(id: string) {
  return request<SharedSnapshot>('/' + encodeURIComponent(id));
}

function commentsPath(id: string, pageId: string) {
  return '/' + encodeURIComponent(id) + '/comments?' + new URLSearchParams({ page: pageId });
}

export function loadReviewComments(id: string, pageId: string, signal: AbortSignal) {
  return request<ReviewComment[]>(commentsPath(id, pageId), { signal });
}

export function postReviewComment(id: string, pageId: string, comment: Pick<ReviewComment, 'id' | 'author' | 'content'>) {
  return request<ReviewComment>(commentsPath(id, pageId), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(comment)
  });
}

const latestStorageKey = (projectId: string) => 'productspace.latest-review.' + projectId;
export function savedLatestReview(projectId: string): ReviewLink | null {
  try { return JSON.parse(localStorage.getItem(latestStorageKey(projectId)) ?? 'null'); } catch { return null; }
}
export async function updateLatestReview(projectId: string, review: ReviewLink): Promise<ReviewLink> {
  const key = latestStorageKey(projectId);
  const link = savedLatestReview(projectId) ?? {id:randomReviewKey(24),owner:randomReviewKey(24),ready:false};
  localStorage.setItem(key,JSON.stringify(link));
  await request('/' + link.id + '/latest', {method:'PUT',headers:{'content-type':'application/json','x-review-owner':link.owner},body:JSON.stringify({target:review.id,targetOwner:review.owner})});
  link.ready = true;
  localStorage.setItem(key,JSON.stringify(link));
  return link;
}
export function loadLatestReview(id: string) { return request<{reviewId:string}>('/' + encodeURIComponent(id) + '/latest'); }
export function resolveReviewComment(review: ReviewLink, pageId: string, commentId: string, status: 'Open' | 'Resolved') {
  return request<ReviewComment>(commentsPath(review.id,pageId), {method:'PATCH',headers:{'content-type':'application/json','x-review-owner':review.owner},body:JSON.stringify({id:commentId,status})});
}

export async function revokeLatestReview(projectId: string, link: ReviewLink) {
  await request('/' + link.id + '/latest', { method: 'DELETE', headers: { 'x-review-owner': link.owner } });
  localStorage.removeItem(latestStorageKey(projectId));
}
