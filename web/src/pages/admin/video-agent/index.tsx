import { useQueryClient } from "@tanstack/react-query";
import { Button } from "antd";
import { RefreshCw } from "lucide-react";
import { useCallback, useState } from "react";
import { Navigate, useParams } from "react-router";

import { AdminPageFrame } from "@/pages/admin/components/admin-shell";
import { isAdminVideoAgentSection, type AdminVideoAgentSection } from "@/services/api/admin-video-agent";

import { AnalysisVoiceSection } from "./analysis-voice-section";
import { FeaturesSection } from "./features-section";
import { KnowledgeSection } from "./knowledge-section";
import { OverviewSection } from "./overview-section";
import { VIDEO_AGENT_QUERY_KEYS, VIDEO_AGENT_SECTION_META } from "./shared";
import { TasksSection } from "./tasks-section";
import { VideoModelsSection } from "./video-models-section";

function resolveVideoAgentSection(raw: string | undefined): AdminVideoAgentSection | null {
    if (raw === "models") return "video-models";
    return isAdminVideoAgentSection(raw) ? raw : null;
}

export default function AdminVideoAgentPage() {
    const { section } = useParams<{ section: string }>();
    const queryClient = useQueryClient();
    const [refreshing, setRefreshing] = useState(false);

    const activeSection = resolveVideoAgentSection(section);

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
                <Button className="shrink-0 whitespace-nowrap" icon={<RefreshCw className="size-4" aria-hidden="true" />} loading={refreshing} onClick={() => void handleRefresh()}>
                    刷新
                </Button>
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
