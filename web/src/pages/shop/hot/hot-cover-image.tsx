import { ImageOff } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { resolveDouyinCoverCandidates, type DouyinHotItem } from "@/services/api/douyin";

export interface HotCoverImageProps {
    item: Pick<DouyinHotItem, "title" | "coverResourceId" | "coverUrl">;
    className?: string;
    iconSize?: number;
}

/**
 * 爆款视频封面图：优先尝试本地缓存资源，加载失败时自动回退至远程封面地址，
 * 全部不可用时展示统一占位图标，避免裂图。
 */
export function HotCoverImage({ item, className, iconSize = 24 }: HotCoverImageProps) {
    const candidates = useMemo(() => resolveDouyinCoverCandidates(item), [item.coverResourceId, item.coverUrl]);
    const key = candidates.join("|");
    const [attemptIndex, setAttemptIndex] = useState(0);

    useEffect(() => {
        setAttemptIndex(0);
    }, [key]);

    const src = candidates[attemptIndex];
    if (!src) {
        return (
            <div className={className ? `shop-hot-cover-fallback ${className}` : "shop-hot-cover-fallback"} aria-hidden="true">
                <ImageOff size={iconSize} strokeWidth={1.6} />
            </div>
        );
    }

    return <img src={src} alt={item.title || "爆款视频封面"} loading="lazy" decoding="async" referrerPolicy="no-referrer" className={className} onError={() => setAttemptIndex((prev) => prev + 1)} />;
}
