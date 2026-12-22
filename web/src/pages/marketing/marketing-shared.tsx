import { getMarketingPlatformMeta, getScheduleStatusMeta } from "@/lib/marketing-navigation";

export function countRunes(text: string): number {
    return Array.from(text || "").length;
}

export function formatMarketingDateTime(value?: string): string {
    if (!value) return "-";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    const yyyy = parsed.getFullYear();
    const mm = String(parsed.getMonth() + 1).padStart(2, "0");
    const dd = String(parsed.getDate()).padStart(2, "0");
    const hh = String(parsed.getHours()).padStart(2, "0");
    const min = String(parsed.getMinutes()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

export function formatMarketingShortTime(value?: string): string {
    if (!value) return "";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return "";
    const hh = String(parsed.getHours()).padStart(2, "0");
    const min = String(parsed.getMinutes()).padStart(2, "0");
    return `${hh}:${min}`;
}

export function toLocalDateKey(date: Date): string {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, "0");
    const dd = String(date.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
}

export function MarketingStatusPill({ status }: { status: string }) {
    const meta = getScheduleStatusMeta(status);
    return (
        <span
            className="mkt-status-pill"
            title={meta.description || meta.label}
            style={{
                borderColor: `color-mix(in srgb, ${meta.colorHex} 40%, var(--border))`,
                background: `color-mix(in srgb, ${meta.colorHex} 11%, var(--surface-card))`,
                color: meta.colorHex,
            }}
        >
            <span className="mkt-status-dot" style={{ backgroundColor: meta.colorHex }} aria-hidden="true" />
            {meta.label}
        </span>
    );
}

export function MarketingPlatformBadge({ platformKey, label }: { platformKey: string; label?: string }) {
    const meta = getMarketingPlatformMeta(platformKey);
    return (
        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-foreground">
            <span className="mkt-platform-dot" style={{ backgroundColor: meta.accentColor }} aria-hidden="true">
                {meta.shortLabel}
            </span>
            <span>{label || meta.label}</span>
        </span>
    );
}

export function isValidSafeExternalUrl(raw?: string): boolean {
    if (!raw || !raw.trim()) return false;
    try {
        const parsed = new URL(raw.trim());
        return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
        return false;
    }
}
