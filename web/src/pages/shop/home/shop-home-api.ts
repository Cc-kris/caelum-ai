import { http } from "@/services/api/request";

import { normalizeRecentShopWorksResponse, SHOP_HOME_RECENT_WORKS_LIMIT, type ShopWorkSummary } from "./shop-home-data";

/**
 * 拉取最近 6 条电商项目摘要（后端 GET /api/shop/works?limit=6 由 CE-044 接入）。
 * 失败直接抛出以供首页局部重试卡片展示，不吞掉错误。
 */
export async function fetchRecentShopWorks(signal?: AbortSignal, limit = SHOP_HOME_RECENT_WORKS_LIMIT): Promise<ShopWorkSummary[]> {
    const data = await http.get<unknown>("/shop/works", {
        params: { limit },
        signal,
    });
    return normalizeRecentShopWorksResponse(data, limit);
}
