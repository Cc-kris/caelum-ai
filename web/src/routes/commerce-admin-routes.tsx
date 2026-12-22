import type { RouteObject } from "react-router";

import { lazyAdminPage } from "@/pages/admin/admin-page-loader";
import { CommerceRoutePlaceholder } from "@/routes/commerce-routes";

const EcommerceDouyinPage = lazyAdminPage(() => import("@/pages/admin/ecommerce-douyin-page"));
const EcommerceFeaturesPage = lazyAdminPage(() => import("@/pages/admin/ecommerce-features-page"));
const EcommerceWorkflowsPage = lazyAdminPage(() => import("@/pages/admin/ecommerce-workflows-page"));
const MarketingWorkbenchPage = lazyAdminPage(() => import("@/pages/admin/marketing-workbench-page"));

/** 5 条后台电商/视频 Agent/营销发布路由（展开挂载于 router.tsx /admin children）。 */
export const commerceAdminRoutes: RouteObject[] = [
    {
        path: "ecommerce/workflows",
        element: <EcommerceWorkflowsPage />,
    },
    {
        path: "ecommerce/douyin",
        element: <EcommerceDouyinPage />,
    },
    {
        path: "ecommerce/features",
        element: <EcommerceFeaturesPage />,
    },
    {
        path: "video-agent/:section",
        element: <CommerceRoutePlaceholder title="电商视频 Agent" path="/admin/video-agent" showSection />,
    },
    {
        path: "marketing-workbench",
        element: <MarketingWorkbenchPage />,
    },
];
