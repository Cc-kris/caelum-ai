const STORAGE_KEY = "caelum:last-workspace-route";

export function isSafeWorkspaceReturnRoute(raw: string): boolean {
    if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return false;
    const pathOnly = raw.split(/[?#]/, 1)[0];
    if (pathOnly === "/admin" || pathOnly.startsWith("/admin/")) return false;
    if (raw.startsWith("/login") || raw.startsWith("/register") || raw.startsWith("/forgot-password")) return false;
    return true;
}

export function recordLastWorkspaceRoute(route: string): void {
    if (!isSafeWorkspaceReturnRoute(route)) return;
    if (typeof window === "undefined") return;
    try {
        window.sessionStorage.setItem(STORAGE_KEY, route);
    } catch {
        // sessionStorage may be unavailable in restricted browsing contexts.
    }
}

export function readSafeLastWorkspaceRoute(fallback = "/"): string {
    const safeFallback = isSafeWorkspaceReturnRoute(fallback) ? fallback : "/";
    if (typeof window === "undefined") return safeFallback;
    try {
        const stored = window.sessionStorage.getItem(STORAGE_KEY);
        if (stored && isSafeWorkspaceReturnRoute(stored)) return stored;
    } catch {
        // Ignore storage read failures and fall back safely.
    }
    return safeFallback;
}
