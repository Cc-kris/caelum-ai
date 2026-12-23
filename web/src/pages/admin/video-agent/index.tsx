import { useQueryClient } from "@tanstack/react-query";
import { Button } from "antd";
import { RefreshCw } from "lucide-react";
import { useCallback, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router";

import { AdminPageFrame } from "@/pages/admin/components/admin-shell";
import { AdminSegmented } from "@/pages/admin/ui/controls";
import { ADMIN_VIDEO_AGENT_SECTIONS, isAdminVideoAgentSection, type AdminVideoAgentSection } from "@/services/api/admin-video-agent";

import { AnalysisVoiceSection } from "./analysis-voice-section";
import { FeaturesSection } from "./features-section";
import { KnowledgeSection } from "./knowledge-section";
import { OverviewSection } from "./overview-section";
import { VIDEO_AGENT_QUERY_KEYS, VIDEO_AGENT_SECTION_META } from "./shared";
import { TasksSection } from "./tasks-section";
import { VideoModelsSection } from "./video-models-section";

export default function AdminVideoAgentPage() {
    const { section } = useParams<{ section: string }>();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const [refreshing, setRefreshing] = useState(false);

    const activeSection: AdminVideoAgentSection | null = isAdminVideoAgentSection(section) ? section : null;

    const handleRefresh = useCallback(async () => {
        if (!activeSection) return;
        setRefreshing(true);
        try {
            if (activeSection === "overview") {
                await queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.overview });
            } else if (activeSection === "features") {
                await Promise.all([queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.overview }), queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.settings })]);
            } else if (activeSection === "analysis-voice") {
                await Promise.all([
                    queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.settings }),
                    queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.logicalModels }),
                    queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.channelModelsAll }),
                ]);
            } else if (activeSection === "video-models") {
                await Promise.all([queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.settings }), queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.logicalModels })]);
            } else if (activeSection === "knowledge") {
                await queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.knowledgeAll });
            } else if (activeSection === "tasks") {
                await Promise.all([queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.tasks }), queryClient.invalidateQueries({ queryKey: VIDEO_AGENT_QUERY_KEYS.billingOrders })]);
            }
        } finally {
            setRefreshing(false);
        }
    }, [activeSection, queryClient]);

    if (!activeSection) {
        return <Navigate to="/admin/video-agent/overview" replace />;
    }

    const meta = VIDEO_AGENT_SECTION_META[activeSection];

    return (
        <AdminPageFrame
            title={meta.title}
            description={meta.description}
            scroll
            actions={
                <div className="flex min-w-0 max-w-full flex-nowrap items-center gap-2">
                    <div className="min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                        <AdminSegmented<AdminVideoAgentSection>
                            ariaLabel="切换视频 Agent 管理子区"
                            value={activeSection}
                            options={ADMIN_VIDEO_AGENT_SECTIONS.map((key) => ({
                                value: key,
                                label: VIDEO_AGENT_SECTION_META[key].shortLabel,
                            }))}
                            onChange={(next) => navigate(`/admin/video-agent/${next}`)}
                        />
                    </div>
                    <Button className="shrink-0 whitespace-nowrap" icon={<RefreshCw className="size-4" aria-hidden="true" />} loading={refreshing} onClick={() => void handleRefresh()}>
                        刷新
                    </Button>
                </div>
            }
        >
            <div className="admin-settings-stack pb-8">
                {activeSection === "overview" ? <OverviewSection /> : null}
                {activeSection === "features" ? <FeaturesSection /> : null}
                {activeSection === "analysis-voice" ? <AnalysisVoiceSection /> : null}
                {activeSection === "video-models" ? <VideoModelsSection /> : null}
                {activeSection === "knowledge" ? <KnowledgeSection /> : null}
                {activeSection === "tasks" ? <TasksSection /> : null}
            </div>
        </AdminPageFrame>
    );
}
