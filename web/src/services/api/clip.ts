import { compactApiParams, http } from "@/services/api/request";

export const DOUYIN_MAX_CLIPS = 10;
export const DOUYIN_MAX_TOTAL_DURATION_MS = 180_000;
export const DEFAULT_AI_COMPLIANCE_TEXT = "内容由 AI 生成";

export type ShopClipAspectMode = "crop" | "blur_bg" | "solid_title";
export type ShopClipAttemptStatus = "queued" | "running" | "succeeded" | "failed" | "canceled";
export type ShopClipFlowerPosition = "top" | "center" | "bottom" | "title" | "subtitle";

export interface ShopClipSubtitleCue {
    startMs: number;
    endMs: number;
    text: string;
    style?: string;
}

export interface ShopClipFlowerTextOverlay {
    text: string;
    startMs: number;
    endMs: number;
    position?: ShopClipFlowerPosition;
    fontSize?: number;
    fontColor?: string;
    boxColor?: string;
    strokeWidth?: number;
    strokeColor?: string;
    marginY?: number;
}

export interface ShopClipRenderConfig {
    aspectMode?: ShopClipAspectMode;
    subtitles?: ShopClipSubtitleCue[];
    flowerTexts?: ShopClipFlowerTextOverlay[];
    voiceVolume?: number;
    bgmVolume?: number;
    aiComplianceEnabled?: boolean;
    aiComplianceText?: string;
    bgmResourceId?: string;
    clearBgm?: boolean;
}

export interface ShopClipProject {
    id: string;
    userId: string;
    title: string;
    bgmResourceId?: string;
    outputResourceId?: string;
    subtitlesJson?: string;
    configJson?: string;
    totalDurationMs: number;
    status: string;
    createdAt: string;
    updatedAt: string;
}

export interface ShopClipResource {
    id: string;
    projectId: string;
    userId: string;
    resourceId: string;
    kind: string;
    sortOrder: number;
    trimStartMs: number;
    trimEndMs: number;
    durationMs: number;
    captionText?: string;
    paramsJson?: string;
    createdAt: string;
    updatedAt: string;
}

export interface ShopClipAttempt {
    id: string;
    projectId: string;
    userId: string;
    status: ShopClipAttemptStatus;
    progress: number;
    outputResourceId?: string;
    configSnapshotJson?: string;
    errorCode?: string;
    errorMessage?: string;
    createdAt: string;
    updatedAt: string;
    finishedAt?: string;
}

export interface ShopClipProjectDetail {
    project: ShopClipProject;
    resources: ShopClipResource[];
    latestAttempt?: ShopClipAttempt;
}

export interface ShopClipProjectListResult {
    items: ShopClipProject[];
    total: number;
    page: number;
    pageSize: number;
}

export interface ShopClipResourceInput {
    resourceId: string;
    kind?: string;
    sortOrder?: number;
    trimStartMs?: number;
    trimEndMs?: number;
    durationMs?: number;
    captionText?: string;
    paramsJson?: string;
}

export interface ShopClipProjectInput {
    title: string;
    bgmResourceId?: string;
    clearBgm?: boolean;
    subtitlesJson?: string;
    configJson?: string;
    resources: ShopClipResourceInput[];
}

export interface ShopClipTranscribeRequest {
    resourceId?: string;
    language?: string;
}

export interface ShopClipTranscribeSegment {
    startMs: number;
    endMs: number;
    text: string;
}

export interface ShopClipTranscribeResult {
    segments: ShopClipTranscribeSegment[];
    srt: string;
    language: string;
}

export function listShopClipProjects(params?: { page?: number; pageSize?: number }, signal?: AbortSignal): Promise<ShopClipProjectListResult> {
    return http.get<ShopClipProjectListResult>("/shop/clips", {
        params: compactApiParams({ page: params?.page, pageSize: params?.pageSize }),
        signal,
    });
}

export function getShopClipProject(id: string, signal?: AbortSignal): Promise<ShopClipProjectDetail> {
    return http.get<ShopClipProjectDetail>(`/shop/clips/${encodeURIComponent(id)}`, { signal });
}

export function createShopClipProject(input: ShopClipProjectInput): Promise<ShopClipProjectDetail> {
    return http.post<ShopClipProjectDetail>("/shop/clips", input);
}

export function updateShopClipProject(id: string, input: ShopClipProjectInput): Promise<ShopClipProjectDetail> {
    return http.put<ShopClipProjectDetail>(`/shop/clips/${encodeURIComponent(id)}`, input);
}

export function deleteShopClipProject(id: string): Promise<{ deleted: boolean }> {
    return http.delete<{ deleted: boolean }>(`/shop/clips/${encodeURIComponent(id)}`);
}

export function transcribeShopClip(id: string, req?: ShopClipTranscribeRequest): Promise<ShopClipTranscribeResult> {
    return http.post<ShopClipTranscribeResult>(`/shop/clips/${encodeURIComponent(id)}/transcribe`, req ?? {});
}

export function renderShopClip(id: string, config?: ShopClipRenderConfig): Promise<ShopClipAttempt> {
    return http.post<ShopClipAttempt>(`/shop/clips/${encodeURIComponent(id)}/render`, config ?? {});
}

export function getShopClipAttempt(projectId: string, attemptId: string, signal?: AbortSignal): Promise<ShopClipAttempt> {
    return http.get<ShopClipAttempt>(`/shop/clips/${encodeURIComponent(projectId)}/attempts/${encodeURIComponent(attemptId)}`, { signal });
}

export function cancelShopClipAttempt(projectId: string, attemptId: string): Promise<ShopClipAttempt> {
    return http.post<ShopClipAttempt>(`/shop/clips/${encodeURIComponent(projectId)}/attempts/${encodeURIComponent(attemptId)}/cancel`);
}
