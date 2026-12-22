import type { RouteObject } from "react-router";

import { CommerceRoutePlaceholder } from "@/routes/commerce-routes";

/** 5 条后台电商/视频 Agent/营销发布路由（展开挂载于 router.tsx /admin children）。 */
export const commerceAdminRoutes: RouteObject[] = [
    {
        path: "ecommerce/workflows",
        element: <CommerceRoutePlaceholder title="电商工作流" path="/admin/ecommerce/workflows" />,
    },
    {
        path: "ecommerce/douyin",
        element: <CommerceRoutePlaceholder title="抖音爆款中心" path="/admin/ecommerce/douyin" />,
    },
    {
        path: "ecommerce/features",
        element: <CommerceRoutePlaceholder title="电商功能开关" path="/admin/ecommerce/features" />,
    },
    {
        path: "video-agent/:section",
        element: <CommerceRoutePlaceholder title="电商视频 Agent" path="/admin/video-agent" showSection />,
    },
    {
        path: "marketing-workbench",
        element: <CommerceRoutePlaceholder title="营销发布工作台" path="/admin/marketing-workbench" />,
    },
];
