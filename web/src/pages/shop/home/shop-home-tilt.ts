import type { PointerEvent as ReactPointerEvent } from "react";

function prefersReducedMotion(): boolean {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 轻量 3D 卡片倾角交互：仅更新当前元素的 CSS 变量，不触发 React 重渲染。 */
export function createCardTiltHandlers(maxDeg = 6) {
    return {
        onPointerMove(event: ReactPointerEvent<HTMLElement>) {
            if (event.pointerType === "touch" || prefersReducedMotion()) return;
            const el = event.currentTarget;
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            const px = (event.clientX - rect.left) / rect.width;
            const py = (event.clientY - rect.top) / rect.height;
            const tiltX = ((0.5 - py) * 2 * maxDeg).toFixed(2);
            const tiltY = ((px - 0.5) * 2 * maxDeg).toFixed(2);
            el.style.setProperty("--shop-tilt-x", `${tiltX}deg`);
            el.style.setProperty("--shop-tilt-y", `${tiltY}deg`);
            el.style.setProperty("--shop-glare-x", `${(px * 100).toFixed(1)}%`);
            el.style.setProperty("--shop-glare-y", `${(py * 100).toFixed(1)}%`);
            el.dataset.tilting = "true";
        },
        onPointerLeave(event: ReactPointerEvent<HTMLElement>) {
            const el = event.currentTarget;
            el.style.removeProperty("--shop-tilt-x");
            el.style.removeProperty("--shop-tilt-y");
            el.style.removeProperty("--shop-glare-x");
            el.style.removeProperty("--shop-glare-y");
            delete el.dataset.tilting;
        },
    };
}
