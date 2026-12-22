import { compactApiParams, http } from "@/services/api/request";

export interface MarketingPlatformRules {
    titleMinRunes: number;
    titleMaxRunes: number;
    contentMinRunes: number;
    contentMaxRunes: number;
    maxHashtags: number;
    maxImages: number;
    allowVideo: boolean;
    maxDurationSec: number;
    maxVideoSizeMB: number;
    coverRatios: string[];
    acceptedMimeTypes: string[];
    styleHint?: string;
}

export interface MarketingPlatformConfig {
    id: string;
    platformKey: string;
    name: string;
    enabled: boolean;
    sortOrder: number;
    rulesJson?: string;
    createdAt: string;
    updatedAt: string;
}

export interface MarketingModelSetting {
    id: string;
    scope: string;
    copyModelId?: string;
    coverModelId?: string;
    configJson?: string;
    updatedBy?: string;
    createdAt: string;
    updatedAt: string;
}

export type MarketingCampaignStatus = "draft" | "ready" | "archived";

export interface MarketingCampaign {
    id: string;
    userId: string;
    title: string;
    productSummary?: string;
    sourceJson?: string;
    status: MarketingCampaignStatus | string;
    createdAt: string;
    updatedAt: string;
}

export interface MarketingAsset {
    id: string;
    campaignId: string;
    userId: string;
    resourceId: string;
    kind: "image" | "video" | string;
    sortOrder: number;
    metadataJson?: string;
    createdAt: string;
}

export interface MarketingAssetInput {
    resourceId: string;
    kind: "image" | "video" | string;
    sortOrder?: number;
    metadata?: Record<string, unknown>;
    metadataJson?: string;
}

export interface MarketingPlatformDraft {
    id: string;
    campaignId: string;
    platformKey: string;
    userId: string;
    title?: string;
    content?: string;
    tagsJson?: string;
    coverResourceId?: string;
    extraJson?: string;
    version: number;
    createdAt: string;
    updatedAt: string;
}

export interface MarketingCampaignDetail extends MarketingCampaign {
    assets: MarketingAsset[];
    drafts: MarketingPlatformDraft[];
}

export interface MarketingCampaignListResult {
    items: MarketingCampaignDetail[];
    total: number;
    page: number;
    pageSize: number;
}

export interface MarketingCampaignInput {
    title?: string;
    productSummary?: string;
    source?: Record<string, unknown>;
    sourceJson?: string;
    status?: MarketingCampaignStatus | string;
    assets?: MarketingAssetInput[];
    replaceAssets?: boolean;
}

export interface MarketingDraftInput {
    title: string;
    content: string;
    tags: string[];
    coverResourceId: string;
    extra?: Record<string, unknown>;
}

export interface MarketingAdaptRequest {
    platforms: string[];
    modelId?: string;
}

export interface MarketingAdaptResult {
    campaignId: string;
    modelId?: string;
    billingOrderId?: string;
    quotedMicrocredits: number;
    actualMicrocredits: number;
    refundedMicrocredits: number;
    inputTokens: number;
    outputTokens: number;
    drafts: MarketingPlatformDraft[];
}

export type MarketingDeviceStatus = "active" | "revoked";

export interface MarketingDevice {
    id: string;
    userId: string;
    deviceName: string;
    browserInfo?: string;
    extensionVersion?: string;
    tokenExpiresAt: string;
    lastSeenAt?: string;
    status: MarketingDeviceStatus | string;
    revokedAt?: string;
    createdAt: string;
    updatedAt: string;
}

export interface MarketingPairingCodeResult {
    code: string;
    expiresAt: string;
}

export type PublishScheduleStatus = "draft" | "scheduled" | "waiting_device" | "dispatched" | "awaiting_user_confirm" | "published" | "failed" | "expired" | "canceled";

export interface PublishSchedule {
    id: string;
    userId: string;
    campaignId: string;
    draftId?: string;
    platformKey: string;
    deviceId: string;
    status: PublishScheduleStatus | string;
    scheduledAt: string;
    graceExpiresAt?: string;
    confirmExpiresAt?: string;
    publishedAt?: string;
    publishedUrl?: string;
    errorMessage?: string;
    payloadJson?: string;
    createdAt: string;
    updatedAt: string;
}

export interface PublishScheduleCreateInput {
    campaignId: string;
    draftId?: string;
    platformKey: string;
    deviceId: string;
    scheduledAt: string;
    status?: "draft" | "scheduled";
    payload?: Record<string, unknown>;
}

export interface PublishScheduleUpdateInput {
    draftId?: string;
    platformKey?: string;
    deviceId?: string;
    scheduledAt?: string;
    status?: "draft" | "scheduled" | "canceled";
    payload?: Record<string, unknown>;
}

export interface PublishScheduleListResult {
    items: PublishSchedule[];
    total: number;
    page: number;
    pageSize: number;
}

export type PublishJobStatus = "pending" | "claimed" | "publishing" | "awaiting_user_confirm" | "published" | "failed" | "expired" | "canceled";

export interface PublishJob {
    id: string;
    scheduleId: string;
    userId: string;
    deviceId: string;
    campaignId?: string;
    platformKey: string;
    status: PublishJobStatus | string;
    attempt: number;
    payloadJson?: string;
    publishedUrl?: string;
    errorMessage?: string;
    claimedAt?: string;
    completedAt?: string;
    createdAt: string;
    updatedAt: string;
}

export interface PublishJobLog {
    id: string;
    jobId: string;
    scheduleId?: string;
    level: "info" | "warn" | "error" | string;
    step?: string;
    message?: string;
    payloadJson?: string;
    createdAt: string;
}

export interface PublishScheduleJobsResult {
    schedule: PublishSchedule;
    jobs: PublishJob[];
    logs: PublishJobLog[];
}

export interface PublishJobRetryInput {
    scheduledAt?: string;
}

export interface PublishJobRetryResult {
    schedule: PublishSchedule;
    job?: PublishJob;
    mode: "dispatched" | "waiting_device" | "scheduled" | string;
}

export interface AdminMarketingPlatformPatch {
    platformKey: string;
    name?: string;
    enabled?: boolean;
    sortOrder?: number;
    rules?: MarketingPlatformRules;
}

export interface AdminMarketingSettingsView {
    setting: MarketingModelSetting;
    platforms: MarketingPlatformConfig[];
}

export interface AdminMarketingSettingsInput {
    copyModelId: string;
    coverModelId: string;
    configJson: string;
    platforms?: AdminMarketingPlatformPatch[];
}

export interface AdminMarketingDeviceListResult {
    items: MarketingDevice[];
    total: number;
    page: number;
    pageSize: number;
}

export interface ListMarketingCampaignsParams {
    status?: string;
    q?: string;
    page?: number;
    pageSize?: number;
}

export interface ListPublishSchedulesParams {
    status?: string;
    platformKey?: string;
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
}

export interface AdminListMarketingDevicesParams {
    status?: string;
    q?: string;
    page?: number;
    pageSize?: number;
}

export const MARKETING_DEVICE_ONLINE_WINDOW_MS = 2 * 60 * 1000;

export function parseMarketingPlatformRules(raw?: string): MarketingPlatformRules | null {
    if (!raw || !raw.trim()) return null;
    try {
        const parsed = JSON.parse(raw) as Partial<MarketingPlatformRules>;
        if (!parsed || typeof parsed !== "object") return null;
        return {
            titleMinRunes: Number(parsed.titleMinRunes ?? 0),
            titleMaxRunes: Number(parsed.titleMaxRunes ?? 0),
            contentMinRunes: Number(parsed.contentMinRunes ?? 0),
            contentMaxRunes: Number(parsed.contentMaxRunes ?? 0),
            maxHashtags: Number(parsed.maxHashtags ?? 0),
            maxImages: Number(parsed.maxImages ?? 9),
            allowVideo: Boolean(parsed.allowVideo),
            maxDurationSec: Number(parsed.maxDurationSec ?? 0),
            maxVideoSizeMB: Number(parsed.maxVideoSizeMB ?? 0),
            coverRatios: Array.isArray(parsed.coverRatios) ? parsed.coverRatios.map(String) : [],
            acceptedMimeTypes: Array.isArray(parsed.acceptedMimeTypes) ? parsed.acceptedMimeTypes.map(String) : [],
            styleHint: typeof parsed.styleHint === "string" ? parsed.styleHint : undefined,
        };
    } catch {
        return null;
    }
}

export function parseMarketingDraftTags(raw?: string): string[] {
    if (!raw || !raw.trim()) return [];
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) return [];
        return parsed.map((item) => String(item ?? "").trim()).filter(Boolean);
    } catch {
        return [];
    }
}

export function parseMarketingPayload(raw?: string): Record<string, unknown> | null {
    if (!raw || !raw.trim()) return null;
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
        return parsed as Record<string, unknown>;
    } catch {
        return null;
    }
}

export function isMarketingDeviceOnline(device: Pick<MarketingDevice, "status" | "lastSeenAt"> | null | undefined, nowMs = Date.now()): boolean {
    if (!device || device.status !== "active" || !device.lastSeenAt) return false;
    const seenMs = Date.parse(device.lastSeenAt);
    if (!Number.isFinite(seenMs)) return false;
    return seenMs >= nowMs - MARKETING_DEVICE_ONLINE_WINDOW_MS;
}

export function listMarketingPlatforms(options?: { includeDisabled?: boolean }, signal?: AbortSignal) {
    return http.get<{ items: MarketingPlatformConfig[] }>("/marketing/platforms", {
        params: compactApiParams({
            includeDisabled: options?.includeDisabled ? "true" : undefined,
        }),
        signal,
    });
}

export function listMarketingCampaigns(params: ListMarketingCampaignsParams = {}, signal?: AbortSignal) {
    return http.get<MarketingCampaignListResult>("/marketing/campaigns", {
        params: compactApiParams({
            status: params.status,
            q: params.q,
            page: params.page ?? 1,
            pageSize: params.pageSize ?? 20,
        }),
        signal,
    });
}

export function getMarketingCampaign(id: string, signal?: AbortSignal) {
    return http.get<MarketingCampaignDetail>(`/marketing/campaigns/${encodeURIComponent(id)}`, { signal });
}

export function createMarketingCampaign(body: MarketingCampaignInput, signal?: AbortSignal) {
    return http.post<MarketingCampaignDetail>("/marketing/campaigns", body, { signal });
}

export function updateMarketingCampaign(id: string, body: MarketingCampaignInput, signal?: AbortSignal) {
    return http.put<MarketingCampaignDetail>(`/marketing/campaigns/${encodeURIComponent(id)}`, body, { signal });
}

export function deleteMarketingCampaign(id: string) {
    return http.delete<{ deleted: boolean }>(`/marketing/campaigns/${encodeURIComponent(id)}`);
}

export function adaptMarketingCampaign(id: string, body: MarketingAdaptRequest, signal?: AbortSignal) {
    return http.post<MarketingAdaptResult>(`/marketing/campaigns/${encodeURIComponent(id)}/adapt`, body, { signal });
}

export function saveMarketingDraft(id: string, platformKey: string, body: MarketingDraftInput, signal?: AbortSignal) {
    return http.put<MarketingPlatformDraft>(`/marketing/campaigns/${encodeURIComponent(id)}/drafts/${encodeURIComponent(platformKey)}`, body, { signal });
}

export function listMarketingDevices(signal?: AbortSignal) {
    return http.get<{ items: MarketingDevice[] }>("/marketing/devices", { signal });
}

export function revokeMarketingDevice(id: string) {
    return http.delete<{ revoked: boolean }>(`/marketing/devices/${encodeURIComponent(id)}`);
}

export function createPairingCode() {
    return http.post<MarketingPairingCodeResult>("/marketing/devices/pairing-code");
}

export function downloadMarketingExtension() {
    return http.raw<Blob>({
        method: "get",
        url: "/marketing/extension/download",
        responseType: "blob",
    });
}

export function listPublishSchedules(params: ListPublishSchedulesParams = {}, signal?: AbortSignal) {
    return http.get<PublishScheduleListResult>("/marketing/schedules", {
        params: compactApiParams({
            status: params.status,
            platformKey: params.platformKey,
            from: params.from,
            to: params.to,
            page: params.page ?? 1,
            pageSize: params.pageSize ?? 100,
        }),
        signal,
    });
}

export function getPublishSchedule(id: string, signal?: AbortSignal) {
    return http.get<PublishSchedule>(`/marketing/schedules/${encodeURIComponent(id)}`, { signal });
}

export function createPublishSchedule(body: PublishScheduleCreateInput, signal?: AbortSignal) {
    return http.post<PublishSchedule>("/marketing/schedules", body, { signal });
}

export function updatePublishSchedule(id: string, body: PublishScheduleUpdateInput, signal?: AbortSignal) {
    return http.put<PublishSchedule>(`/marketing/schedules/${encodeURIComponent(id)}`, body, { signal });
}

export function deletePublishSchedule(id: string) {
    return http.delete<{ deleted: boolean }>(`/marketing/schedules/${encodeURIComponent(id)}`);
}

export function listPublishScheduleJobs(scheduleId: string, signal?: AbortSignal) {
    return http.get<PublishScheduleJobsResult>(`/marketing/schedules/${encodeURIComponent(scheduleId)}/jobs`, { signal });
}

export function retryPublishJob(jobId: string, body?: PublishJobRetryInput, signal?: AbortSignal) {
    return http.post<PublishJobRetryResult>(`/marketing/jobs/${encodeURIComponent(jobId)}/retry`, body ?? {}, { signal });
}

export function adminGetMarketingSettings(signal?: AbortSignal) {
    return http.get<AdminMarketingSettingsView>("/admin/marketing/settings", { signal });
}

export function adminUpdateMarketingSettings(body: AdminMarketingSettingsInput, signal?: AbortSignal) {
    return http.put<AdminMarketingSettingsView>("/admin/marketing/settings", body, { signal });
}

export function adminListMarketingDevices(params: AdminListMarketingDevicesParams = {}, signal?: AbortSignal) {
    return http.get<AdminMarketingDeviceListResult>("/admin/marketing/devices", {
        params: compactApiParams({
            status: params.status,
            q: params.q,
            page: params.page ?? 1,
            pageSize: params.pageSize ?? 20,
        }),
        signal,
    });
}

export function adminRevokeMarketingDevice(id: string) {
    return http.delete<{ revoked: boolean }>(`/admin/marketing/devices/${encodeURIComponent(id)}`);
}
