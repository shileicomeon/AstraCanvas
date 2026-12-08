/**
 * 画布通道：让 AI 工具（不在编辑器组件里）能对当前打开的画布做 inspect / click。
 * 编辑器挂载时注册，卸载时注销；没打开画布时工具直接返回失败，不做无意义等待。
 */
export interface CanvasInspectData {
  tag: string;
  psId: string | null;
  id: string | null;
  className: string;
  text: string;
  rect: { x: number; y: number; w: number; h: number };
  visible: boolean;
  matches: number;
  styles: Record<string, string>;
  html: string;
}

export interface CanvasBridgeApi {
  documentId: string;
  resolveRequirement: (target: CanvasRequirementTarget) => Promise<{ ok: boolean; data?: CanvasMatch; error?: string }>;
  find: (text: string, selector?: string, includeRuntimeRemoval?: boolean) => Promise<{ ok: boolean; data?: CanvasFindData; error?: string }>;
  inspect: (selector: string) => Promise<{ ok: boolean; data?: CanvasInspectData; error?: string }>;
  click: (selector: string) => Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }>;
  mark: (marks: CanvasMark[]) => Promise<{ ok: boolean }>;
  applyEdit: (html: string, edit: CanvasOperation) => Promise<boolean>;
  waitUntilReady: () => Promise<boolean>;
}

export type CanvasOperation =
  | { kind: 'remove'; elementId: string; runtimeScript?: string; transient?: boolean }
  | { kind: 'text'; elementId: string; text: string }
  | { kind: 'style'; elementIds: string[]; css: string }
  | { kind: 'insert'; elementId?: string; position: InsertPosition; html: string; newIds: string[] };

export interface CanvasMatch {
  tag: string;
  elementId: string;
  selector: string;
  html: string;
  fingerprint?: string;
  id?: string;
  runtimeRemoval?: RuntimeRemovalTarget;
}

export interface CanvasFindData {
  matches: number;
  elements: CanvasMatch[];
}

export interface CanvasMark {
  selector: string;
  kind: 'target' | 'add' | 'update' | 'remove';
  label?: string;
}

export interface CanvasRequirementTarget {
  elementId: string;
  tag: string;
  label: string;
  selector: string;
}

export interface CanvasRequirementPick {
  target: CanvasRequirementTarget;
  match: CanvasMatch;
  point: { x: number; y: number };
}

export interface CanvasRequirement {
  id: string;
  target: CanvasRequirementTarget;
  text: string;
}

export interface PendingCanvasRequirement extends CanvasRequirement {
  projectId: string;
  pageId: string;
  pageName: string;
  documentId: string;
  draftHtml: string;
  match: CanvasMatch;
  issue?: string;
}

export type ResolvedCanvasRequirement = CanvasRequirement & { match: CanvasMatch };

let current: ((pageId: string, previewHtml?: string, sourceHtml?: string) => CanvasBridgeApi | null) | null = null;

export function registerCanvas(resolve: typeof current): void {
  current = resolve;
}

export function getCanvas(pageId: string, previewHtml?: string, sourceHtml?: string): CanvasBridgeApi | null {
  return current?.(pageId, previewHtml, sourceHtml) ?? null;
}

import type { RuntimeRemovalTarget } from './runtimeRemoval';

