import JSZip from 'jszip';
import type { Release, ReleasePage } from '@/types';

export interface SharedSnapshot {
  format: 'productspace-share-v1';
  release: Pick<Release, 'id' | 'name' | 'version' | 'createdAt'>;
  projectName: string;
  pages: ReleasePage[];
}

export async function encodeSharedSnapshot(snapshot: SharedSnapshot): Promise<string> {
  const zip = new JSZip();
  zip.file('snapshot.json', JSON.stringify(snapshot));
  return zip.generateAsync({ type: 'base64', compression: 'DEFLATE' });
}

export async function decodeSharedSnapshot(encoded: string, releaseId: string): Promise<SharedSnapshot> {
  const zip = await JSZip.loadAsync(encoded, { base64: true });
  const file = zip.file('snapshot.json');
  if (!file) throw new Error('分享链接缺少快照');
  const snapshot = JSON.parse(await file.async('string')) as SharedSnapshot;
  if (snapshot.format !== 'productspace-share-v1' || snapshot.release?.id !== releaseId ||
    typeof snapshot.projectName !== 'string' || !Array.isArray(snapshot.pages) ||
    snapshot.pages.some(page => typeof page.html !== 'string' || typeof page.pageId !== 'string' ||
      typeof page.pageName !== 'string' || page.releaseId !== releaseId ||
      (page.documentation !== undefined && typeof page.documentation !== 'string') ||
      (page.documentBindings !== undefined && (!Array.isArray(page.documentBindings) || page.documentBindings.some(binding =>
        !binding || ['sectionId', 'elementId', 'selector', 'label'].some(key => typeof binding[key as keyof typeof binding] !== 'string')))))) {
    throw new Error('分享快照格式不正确');
  }
  return snapshot;
}
