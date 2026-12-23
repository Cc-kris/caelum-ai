import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Dropdown, Input, InputNumber, Pagination, Select, Tag, Tooltip, type MenuProps } from "antd";
import { AlertTriangle, ArrowRight, Check, Clapperboard, Download, FileText, History, LayoutGrid, LoaderCircle, Lock, Plus, Printer, Save, Search, Send, Sparkles, Square, Trash2, UserRound, Video, Wand2 } from "lucide-react";
import { nanoid } from "nanoid";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";

import { WorkspacePage } from "@/components/layout/workspace-page";
import { AppDrawer } from "@/components/ui/product/app-drawer";
import { EmptyState } from "@/components/ui/product/empty-state";
import { createShopClipProject } from "@/services/api/clip";
import { getDouyinAnalysis, parseDouyinAnalysis } from "@/services/api/douyin";
import { listVoiceProfiles } from "@/services/api/projects";
import { applyRemoteCanvasOperations } from "@/services/api/user-data";
import { listVideoReplicationVoices } from "@/services/api/video-replication";
import {
    calculateTotalDurationSec,
    createEmptyShot,
    createShopScriptProject,
    deleteShopScriptProject,
    getShopScriptCatalog,
    getShopScriptProject,
    listShopScriptCharacters,
    listShopScriptProjects,
    normalizeShot,
    parseShopScriptProductInfo,
    parseShopScriptSelectedSkills,
    parseShopScriptShots,
    reindexShots,
    streamShopScript,
    updateShopScriptProject,
    type ShopScriptCharacter,
    type ShopScriptProductInfo,
    type ShopScriptProject,
    type ShopScriptShot,
    type ShopScriptTokenUsage,
} from "@/services/api/viral-plan";
import {
    filterSkills,
    listSelectableScriptModels,
    pickDefaultScriptModel,
    readPreferredScriptModel,
    recommendSkillsForMethod,
    resolveScriptModelSelection,
    savePreferredScriptModel,
    SKILL_CATEGORIES,
    type SkillCategoryKey,
} from "@/services/script-model-library";
import { useEffectiveConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { CanvasNodeType } from "@/types/canvas";

import { CharacterModal, type ScriptVoiceOption } from "./character-modal";
import { buildCanvasOverviewContent, buildCanvasShotNodeContent, downloadScriptMarkdown, extractPartialShotsFromStream, extractPolishedShotFromStream, printScriptAsPdf, type ScriptExportContext } from "./script-exporters";
import { StoryboardTable } from "./storyboard-table";
import "./shop-script.css";

const ASPECT_RATIO_OPTIONS = [
    { value: "9:16", label: "9:16 竖屏" },
    { value: "16:9", label: "16:9 横屏" },
    { value: "3:4", label: "3:4 图文" },
    { value: "1:1", label: "1:1 方形" },
];

const LANGUAGE_OPTIONS = [
    { value: "zh-CN", label: "简体中文" },
    { value: "en-US", label: "English" },
];

const HISTORY_PAGE_SIZE = 12;

function isAbortError(error: unknown): boolean {
    return error instanceof DOMException && error.name === "AbortError";
}

function parseSellingPointsText(raw: string): string[] {
    return raw
        .split(/[\n；;]+/)
        .map((line) => line.trim())
        .filter(Boolean);
}

function formatUpdatedAt(iso?: string): string {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export default function ShopScriptPage() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const [searchParams] = useSearchParams();
    const config = useEffectiveConfig();
    const userId = useUserStore((state) => state.user?.id || "");
    const ecommerceVideoEnabled = useUserStore((state) => state.features.ecommerceVideoEnabled);
    const readOnly = !ecommerceVideoEnabled;

    const douyinItemIdParam = (searchParams.get("douyinItemId") || "").trim();
    const projectIdParam = (searchParams.get("projectId") || "").trim();
    const presetParam = (searchParams.get("preset") || "").trim();

    // Project state
    const [activeProject, setActiveProject] = useState<ShopScriptProject | null>(null);
    const [title, setTitle] = useState("新电商带货剧本");
    const [productName, setProductName] = useState("");
    const [productCategory, setProductCategory] = useState("");
    const [targetAudience, setTargetAudience] = useState("");
    const [priceOrPromo, setPriceOrPromo] = useState("");
    const [sellingPointsText, setSellingPointsText] = useState("");
    const [productNotes, setProductNotes] = useState("");
    const [instruction, setInstruction] = useState("");
    const [targetDurationSec, setTargetDurationSec] = useState(30);
    const [aspectRatio, setAspectRatio] = useState("9:16");
    const [language, setLanguage] = useState("zh-CN");
    const [directorMethod, setDirectorMethod] = useState<string>("");
    const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
    const [selectedCharacterId, setSelectedCharacterId] = useState<string>("");
    const [shots, setShots] = useState<ShopScriptShot[]>([]);
    const [dirty, setDirty] = useState(false);

    // UI filter & modal state
    const [skillQuery, setSkillQuery] = useState("");
    const [skillCategory, setSkillCategory] = useState<SkillCategoryKey>("all");
    const [characterModalOpen, setCharacterModalOpen] = useState(false);
    const [historyDrawerOpen, setHistoryDrawerOpen] = useState(false);
    const [historyPage, setHistoryPage] = useState(1);
    const [confirmDeleteProjectId, setConfirmDeleteProjectId] = useState<string | null>(null);
    const [douyinBanner, setDouyinBanner] = useState<string>("");

    // Model selection
    const modelOptions = useMemo(() => listSelectableScriptModels(config), [config]);
    const [selectedModelValue, setSelectedModelValue] = useState<string>(() => pickDefaultScriptModel(modelOptions, readPreferredScriptModel()));

    useEffect(() => {
        if (!selectedModelValue && modelOptions.length > 0) {
            setSelectedModelValue(pickDefaultScriptModel(modelOptions, readPreferredScriptModel()));
        } else if (selectedModelValue && modelOptions.length > 0 && !modelOptions.some((opt) => opt.value === selectedModelValue)) {
            setSelectedModelValue(pickDefaultScriptModel(modelOptions, readPreferredScriptModel()));
        }
    }, [modelOptions, selectedModelValue]);

    // Streaming & busy state
    const [generating, setGenerating] = useState(false);
    const [streamText, setStreamText] = useState("");
    const [polishingIndex, setPolishingIndex] = useState<number | null>(null);
    const [saving, setSaving] = useState(false);
    const [handoffBusy, setHandoffBusy] = useState<"canvas" | "video" | "clip" | null>(null);
    const [lastUsage, setLastUsage] = useState<ShopScriptTokenUsage | null>(null);

    const generateAbortRef = useRef<AbortController | null>(null);
    const polishAbortRef = useRef<AbortController | null>(null);
    const entryHandledRef = useRef<string>("");

    useEffect(() => {
        return () => {
            generateAbortRef.current?.abort();
            polishAbortRef.current?.abort();
        };
    }, []);

    // Queries
    const catalogQuery = useQuery({
        queryKey: ["shop-script-catalog"],
        queryFn: ({ signal }) => getShopScriptCatalog(signal),
        staleTime: 60_000,
    });

    const charactersQuery = useQuery({
        queryKey: ["shop-script-characters", userId],
        queryFn: ({ signal }) => listShopScriptCharacters(signal),
        enabled: Boolean(userId),
        staleTime: 30_000,
    });

    const projectsQuery = useQuery({
        queryKey: ["shop-script-projects", userId, historyPage],
        queryFn: ({ signal }) => listShopScriptProjects({ page: historyPage, pageSize: HISTORY_PAGE_SIZE }, signal),
        enabled: Boolean(userId),
        staleTime: 15_000,
    });

    const voiceProfilesQuery = useQuery({
        queryKey: ["voice-profiles"],
        queryFn: () => listVoiceProfiles().then((res) => res.profiles || []),
        staleTime: 60_000,
    });

    const clonedVoicesQuery = useQuery({
        queryKey: ["video-replication-voices", userId],
        queryFn: ({ signal }) => listVideoReplicationVoices(signal).catch(() => []),
        enabled: Boolean(userId),
        staleTime: 60_000,
    });

    const skills = catalogQuery.data?.skills ?? [];
    const directorMethods = catalogQuery.data?.directorMethods ?? [];
    const characters = charactersQuery.data ?? [];
    const totalSkillsCount = catalogQuery.data?.totalSkills ?? skills.length;

    const voiceOptions = useMemo<ScriptVoiceOption[]>(() => {
        const list: ScriptVoiceOption[] = [];
        for (const v of clonedVoicesQuery.data ?? []) {
            list.push({ id: v.id, label: v.name, sourceLabel: "已克隆" });
        }
        for (const p of voiceProfilesQuery.data ?? []) {
            if (!list.some((item) => item.id === p.id)) {
                list.push({ id: p.id, label: p.name, sourceLabel: p.timbre || "系统音色" });
            }
        }
        return list;
    }, [clonedVoicesQuery.data, voiceProfilesQuery.data]);

    const voiceLabelMap = useMemo(() => new Map(voiceOptions.map((item) => [item.id, item.label])), [voiceOptions]);

    const filteredSkills = useMemo(() => filterSkills(skills, skillQuery, skillCategory), [skills, skillQuery, skillCategory]);

    const activeDirectorMethod = useMemo(() => directorMethods.find((m) => m.id === directorMethod) ?? null, [directorMethods, directorMethod]);

    const activeCharacter = useMemo(() => characters.find((c) => c.id === selectedCharacterId) ?? null, [characters, selectedCharacterId]);

    const currentProductInfo = useMemo<ShopScriptProductInfo>(
        () => ({
            name: productName.trim() || undefined,
            category: productCategory.trim() || undefined,
            targetAudience: targetAudience.trim() || undefined,
            priceOrPromo: priceOrPromo.trim() || undefined,
            sellingPoints: parseSellingPointsText(sellingPointsText),
            notes: productNotes.trim() || undefined,
        }),
        [productName, productCategory, targetAudience, priceOrPromo, sellingPointsText, productNotes],
    );

    const applyProjectToEditor = useCallback((project: ShopScriptProject) => {
        setActiveProject(project);
        setTitle(project.title || "未命名剧本");
        const pInfo = parseShopScriptProductInfo(project.productInfoJson);
        setProductName(pInfo.name || "");
        setProductCategory(pInfo.category || "");
        setTargetAudience(pInfo.targetAudience || "");
        setPriceOrPromo(pInfo.priceOrPromo || "");
        setSellingPointsText((pInfo.sellingPoints || []).join("\n"));
        setProductNotes(pInfo.notes || pInfo.rawText || "");
        setDirectorMethod(project.directorMethod || "");
        setSelectedSkillIds(parseShopScriptSelectedSkills(project.selectedSkillsJson));
        setSelectedCharacterId(project.characterId || "");
        const parsedShots = parseShopScriptShots(project.shotsJson);
        setShots(parsedShots);
        const total = calculateTotalDurationSec(parsedShots);
        if (total > 0) setTargetDurationSec(Math.max(10, Math.min(600, Math.round(total))));
        setLastUsage(null);
        setStreamText("");
        setDirty(false);
    }, []);

    // Handle optional entry query params (?douyinItemId=..., ?projectId=..., ?preset=...)
    useEffect(() => {
        const key = `${douyinItemIdParam}|${projectIdParam}|${presetParam}`;
        if (!key.replace(/\|/g, "") || entryHandledRef.current === key) return;
        entryHandledRef.current = key;

        if (projectIdParam) {
            void getShopScriptProject(projectIdParam)
                .then((project) => {
                    applyProjectToEditor(project);
                    message.success(`已载入剧本「${project.title}」`);
                })
                .catch((error) => {
                    message.error(error instanceof Error ? error.message : "加载指定剧本失败");
                });
            return;
        }

        if (douyinItemIdParam) {
            setDouyinBanner(`正在读取抖音热点素材（${douyinItemIdParam}）拆解结构...`);
            void getDouyinAnalysis(douyinItemIdParam)
                .then((analysis) => {
                    const parsed = parseDouyinAnalysis(analysis);
                    const points = [...parsed.sellingPoints, ...parsed.hooks.map((h) => `开场钩子：${h}`)];
                    if (points.length > 0) {
                        setSellingPointsText(points.join("\n"));
                    }
                    const notesParts: string[] = [];
                    if (parsed.summary) notesParts.push(`爆款摘要：${parsed.summary}`);
                    if (parsed.transcript) notesParts.push(`参考口播：${parsed.transcript.slice(0, 600)}`);
                    if (notesParts.length > 0) {
                        setProductNotes(notesParts.join("\n\n"));
                    }
                    if (!productName && parsed.summary) {
                        setTitle(`热点同款 · ${parsed.summary.slice(0, 24)}`);
                    }
                    setDirty(true);
                    setDouyinBanner("已导入抖音热点拆解结构作为卖点与钩子参考，可直接微调后生成剧本。");
                })
                .catch(() => {
                    setDouyinBanner(`已关联抖音热点素材（${douyinItemIdParam}），暂未拉取到拆解结果，可手动补充商品卖点后生成。`);
                });
            return;
        }

        if (presetParam) {
            setInstruction(`参考模板风格：${presetParam}`);
            setDirty(true);
        }
    }, [douyinItemIdParam, projectIdParam, presetParam, applyProjectToEditor, message, productName]);

    // Auto-select first director method once catalog loads if none chosen
    useEffect(() => {
        if (!directorMethod && directorMethods.length > 0 && !activeProject) {
            setDirectorMethod(directorMethods[0].id);
        }
    }, [directorMethods, directorMethod, activeProject]);

    const handleResetNewProject = () => {
        generateAbortRef.current?.abort();
        polishAbortRef.current?.abort();
        setActiveProject(null);
        setTitle("新电商带货剧本");
        setProductName("");
        setProductCategory("");
        setTargetAudience("");
        setPriceOrPromo("");
        setSellingPointsText("");
        setProductNotes("");
        setInstruction("");
        setTargetDurationSec(30);
        setDirectorMethod(directorMethods[0]?.id || "");
        setSelectedSkillIds([]);
        setShots([]);
        setStreamText("");
        setLastUsage(null);
        setDouyinBanner("");
        setDirty(false);
    };

    const toggleSkill = (id: string) => {
        if (readOnly) return;
        setSelectedSkillIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
        setDirty(true);
    };

    const handleRecommendSkills = () => {
        if (readOnly || skills.length === 0) return;
        const recommended = recommendSkillsForMethod(skills, directorMethod, `${productName} ${productCategory} ${sellingPointsText} ${productNotes}`, 5);
        setSelectedSkillIds(recommended);
        setDirty(true);
        message.success(`已按当前导演方法智能推荐 ${recommended.length} 项技能`);
    };

    const handleModelChange = (value: string) => {
        setSelectedModelValue(value);
        savePreferredScriptModel(value);
    };

    const buildProjectPayload = () => ({
        title: title.trim() || "电商带货剧本",
        productInfo: currentProductInfo,
        directorMethod: directorMethod || undefined,
        selectedSkillIds,
        characterId: selectedCharacterId || "",
        shots: reindexShots(shots),
        status: shots.length > 0 ? "generated" : "draft",
    });

    const handleSaveProject = async (silent = false): Promise<ShopScriptProject | null> => {
        if (readOnly) {
            if (!silent) message.warning("当前电商视频功能已关闭，仅支持只读查看与导出");
            return activeProject;
        }
        if (saving) return null;
        setSaving(true);
        try {
            const payload = buildProjectPayload();
            const saved = activeProject ? await updateShopScriptProject(activeProject.id, payload) : await createShopScriptProject(payload);
            setActiveProject(saved);
            setDirty(false);
            void queryClient.invalidateQueries({ queryKey: ["shop-script-projects"] });
            if (!silent) message.success("剧本已保存");
            return saved;
        } catch (error) {
            if (!silent) message.error(error instanceof Error ? error.message : "保存剧本失败");
            return null;
        } finally {
            setSaving(false);
        }
    };

    const handleGenerateStream = async () => {
        if (readOnly || generating) return;
        if (!productName.trim() && !sellingPointsText.trim() && !productNotes.trim() && !instruction.trim()) {
            message.warning("请先录入商品名称、卖点或创作要求");
            return;
        }

        const modelSel = resolveScriptModelSelection(config, selectedModelValue);
        const controller = new AbortController();
        generateAbortRef.current = controller;
        setGenerating(true);
        setStreamText("");
        setLastUsage(null);

        const initialShotSnapshot = shots;
        let partialCount = 0;

        try {
            const result = await streamShopScript(
                {
                    projectId: activeProject?.id,
                    title: title.trim() || undefined,
                    mode: "generate",
                    instruction: instruction.trim() || undefined,
                    productInfo: currentProductInfo,
                    directorMethod: directorMethod || undefined,
                    selectedSkillIds,
                    ...(selectedCharacterId ? { characterId: selectedCharacterId } : activeProject?.id ? { characterId: "", clearCharacter: true } : {}),
                    targetDurationSec,
                    aspectRatio,
                    language,
                    logicalModelId: modelSel.logicalModelId || undefined,
                    channelModelId: modelSel.channelModelId || undefined,
                },
                {
                    signal: controller.signal,
                    onDelta: (_chunk, accumulated) => {
                        setStreamText(accumulated);
                        const extracted = extractPartialShotsFromStream(accumulated);
                        if (extracted.length > partialCount) {
                            partialCount = extracted.length;
                            setShots(reindexShots(extracted));
                        }
                    },
                },
            );

            if (result.project) {
                setActiveProject(result.project);
                if (result.project.title) setTitle(result.project.title);
            }
            const nextShots = Array.isArray(result.shots) && result.shots.length > 0 ? reindexShots(result.shots) : shots;
            setShots(nextShots);
            setLastUsage(result.usage || null);
            setDirty(false);
            void queryClient.invalidateQueries({ queryKey: ["shop-script-projects"] });
            message.success(`剧本生成完成，共 ${nextShots.length} 镜`);
        } catch (error) {
            if (isAbortError(error)) {
                if (partialCount > 0) {
                    setDirty(true);
                    message.info(`已停止生成，保留当前已生成的 ${partialCount} 镜`);
                } else {
                    setShots(initialShotSnapshot);
                    message.info("已停止生成");
                }
            } else {
                message.error(error instanceof Error ? error.message : "剧本生成失败");
            }
        } finally {
            if (generateAbortRef.current === controller) {
                generateAbortRef.current = null;
            }
            setGenerating(false);
        }
    };

    const handleStopGenerate = () => {
        generateAbortRef.current?.abort();
    };

    const handleChangeShot = (index: number, patch: Partial<ShopScriptShot>) => {
        if (readOnly) return;
        setShots((prev) => prev.map((shot, idx) => (idx === index ? normalizeShot({ ...shot, ...patch }, idx + 1) : shot)));
        setDirty(true);
    };

    const handleAddShot = () => {
        if (readOnly) return;
        setShots((prev) => reindexShots([...prev, createEmptyShot(prev.length + 1)]));
        setDirty(true);
    };

    const handleDeleteShot = (index: number) => {
        if (readOnly) return;
        setShots((prev) => reindexShots(prev.filter((_, idx) => idx !== index)));
        setDirty(true);
    };

    const handleMoveShot = (fromIndex: number, toIndex: number) => {
        if (readOnly || fromIndex === toIndex) return;
        setShots((prev) => {
            if (fromIndex < 0 || fromIndex >= prev.length || toIndex < 0 || toIndex >= prev.length) return prev;
            const next = [...prev];
            const [moved] = next.splice(fromIndex, 1);
            next.splice(toIndex, 0, moved);
            return reindexShots(next);
        });
        setDirty(true);
    };

    const handlePolishShot = async (index: number, customInstruction?: string) => {
        if (readOnly || generating || polishingIndex !== null) return;
        const target = shots[index];
        if (!target) return;

        const modelSel = resolveScriptModelSelection(config, selectedModelValue);
        const controller = new AbortController();
        polishAbortRef.current = controller;
        setPolishingIndex(index);

        try {
            const result = await streamShopScript(
                {
                    projectId: activeProject?.id,
                    title: title.trim() || undefined,
                    mode: "polish_shot",
                    shotIndex: index,
                    instruction: customInstruction || undefined,
                    productInfo: currentProductInfo,
                    directorMethod: directorMethod || undefined,
                    selectedSkillIds,
                    ...(selectedCharacterId ? { characterId: selectedCharacterId } : activeProject?.id ? { characterId: "", clearCharacter: true } : {}),
                    shots: reindexShots(shots),
                    targetDurationSec,
                    aspectRatio,
                    language,
                    logicalModelId: modelSel.logicalModelId || undefined,
                    channelModelId: modelSel.channelModelId || undefined,
                },
                {
                    signal: controller.signal,
                    onDelta: (_chunk, accumulated) => {
                        const liveShot = extractPolishedShotFromStream(accumulated, index + 1);
                        if (liveShot) {
                            setShots((prev) => prev.map((s, idx) => (idx === index ? { ...liveShot, index: idx + 1 } : s)));
                        }
                    },
                },
            );

            if (result.project) {
                setActiveProject(result.project);
            }
            if (result.polishedShot) {
                const polished = normalizeShot({ ...result.polishedShot, index: index + 1 }, index + 1);
                setShots((prev) => prev.map((s, idx) => (idx === index ? polished : s)));
            } else if (Array.isArray(result.shots) && result.shots.length > 0) {
                setShots(reindexShots(result.shots));
            }
            if (result.usage) setLastUsage(result.usage);
            setDirty(false);
            message.success(`第 #${index + 1} 镜润色完成`);
        } catch (error) {
            if (isAbortError(error)) {
                message.info(`已停止第 #${index + 1} 镜润色`);
            } else {
                message.error(error instanceof Error ? error.message : "单镜润色失败");
            }
        } finally {
            if (polishAbortRef.current === controller) {
                polishAbortRef.current = null;
            }
            setPolishingIndex(null);
        }
    };

    const handleStopPolish = () => {
        polishAbortRef.current?.abort();
    };

    const handleDeleteProject = async (id: string) => {
        if (readOnly) return;
        try {
            await deleteShopScriptProject(id);
            if (activeProject?.id === id) {
                handleResetNewProject();
            }
            setConfirmDeleteProjectId(null);
            void queryClient.invalidateQueries({ queryKey: ["shop-script-projects"] });
            message.success("已删除历史剧本");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "删除剧本失败");
        }
    };

    const buildExportContext = (): ScriptExportContext => ({
        title: title.trim() || "电商带货剧本",
        productInfo: currentProductInfo,
        directorLabel: activeDirectorMethod?.label || directorMethod || undefined,
        characterName: activeCharacter?.name,
        voiceLabel: activeCharacter?.voiceId ? voiceLabelMap.get(activeCharacter.voiceId) || activeCharacter.voiceId : undefined,
        aspectRatio,
        shots: reindexShots(shots),
    });

    const handleExportMarkdown = () => {
        downloadScriptMarkdown(buildExportContext());
        message.success("已导出 Markdown 分镜文件 (.md)");
    };

    const handleExportPdf = () => {
        const outcome = printScriptAsPdf(buildExportContext());
        if (outcome === "downloaded") {
            message.info("浏览器拦截了打印窗口，已改为下载打印版 HTML 文件");
        }
    };

    const exportMenuItems: MenuProps["items"] = [
        {
            key: "markdown",
            icon: <FileText className="size-4" />,
            label: "导出 Markdown (.md)",
            onClick: handleExportMarkdown,
        },
        {
            key: "print-pdf",
            icon: <Printer className="size-4" />,
            label: "打印 / 导出 PDF",
            onClick: handleExportPdf,
        },
    ];

    // Downstream Handoff 1: Free Canvas
    const handleSendToCanvas = async () => {
        if (readOnly || handoffBusy) return;
        if (shots.length === 0) {
            message.warning("请先生成或添加分镜后再发送至自由画布");
            return;
        }
        setHandoffBusy("canvas");
        try {
            const canvasId = nanoid(12);
            const now = new Date().toISOString();
            const exportCtx = buildExportContext();
            const overviewContent = buildCanvasOverviewContent(exportCtx);

            const operations = [
                {
                    type: "create_canvas" as const,
                    id: canvasId,
                    patch: { title: exportCtx.title },
                },
                {
                    type: "create_node" as const,
                    node: {
                        id: `text-overview-${nanoid(6)}`,
                        type: CanvasNodeType.Text,
                        title: `${exportCtx.title} · 总览`,
                        createdAt: now,
                        updatedAt: now,
                        position: { x: 80, y: 80 },
                        width: 460,
                        height: 360,
                        metadata: { content: overviewContent, status: "idle" as const, fontSize: 13 },
                    },
                },
                ...reindexShots(shots).map((shot, idx) => {
                    const col = idx % 3;
                    const row = Math.floor(idx / 3);
                    return {
                        type: "create_node" as const,
                        node: {
                            id: `text-shot-${idx + 1}-${nanoid(6)}`,
                            type: CanvasNodeType.Text,
                            title: `镜头 #${shot.index}（${shot.durationSec}s）`,
                            createdAt: now,
                            updatedAt: now,
                            position: { x: 600 + col * 360, y: 80 + row * 280 },
                            width: 320,
                            height: 240,
                            metadata: { content: buildCanvasShotNodeContent(shot, idx), status: "idle" as const, fontSize: 14 },
                        },
                    };
                }),
            ];

            await applyRemoteCanvasOperations(canvasId, {
                mutationId: `script-to-canvas-${nanoid(8)}`,
                operations,
            });
            message.success("已创建画布并写入分镜文本节点");
            navigate(`/canvas/${encodeURIComponent(canvasId)}`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "发送至自由画布失败");
        } finally {
            setHandoffBusy(null);
        }
    };

    // Downstream Handoff 2: Video Replication
    const handleSendToVideo = async () => {
        if (readOnly || handoffBusy) return;
        setHandoffBusy("video");
        try {
            let targetProject = activeProject;
            if (!targetProject || dirty) {
                targetProject = await handleSaveProject(true);
            }
            if (!targetProject?.id) {
                message.error("请先保存当前剧本后再跳转视频复刻");
                return;
            }
            navigate(`/shop/video?scriptProjectId=${encodeURIComponent(targetProject.id)}`);
        } finally {
            setHandoffBusy(null);
        }
    };

    // Downstream Handoff 3: Douyin Direct-Publish Packaging
    const handleSendToClip = async () => {
        if (readOnly || handoffBusy) return;
        if (shots.length === 0) {
            message.warning("请先生成或添加分镜后再发送至抖音直发包装");
            return;
        }
        setHandoffBusy("clip");
        try {
            let cursorMs = 0;
            const subtitles = reindexShots(shots).map((shot) => {
                const startMs = cursorMs;
                const durationMs = Math.max(500, Math.round((shot.durationSec || 0) * 1000));
                cursorMs += durationMs;
                return {
                    index: shot.index,
                    startMs,
                    endMs: cursorMs,
                    text: shot.dialogue || shot.notes || "",
                    flowerText: shot.notes || "",
                    bgmMood: shot.audio || "",
                };
            });
            const detail = await createShopClipProject({
                title: title.trim() || "电商带货成片草稿",
                subtitlesJson: JSON.stringify(subtitles),
                configJson: JSON.stringify({
                    source: "shop_script",
                    scriptProjectId: activeProject?.id || "",
                    directorMethod: directorMethod || "",
                    aspectRatio,
                }),
                resources: [],
            });
            const clipId = detail?.project?.id;
            if (!clipId) {
                throw new Error("未返回成片草稿 ID");
            }
            message.success("已创建抖音直发包装草稿");
            navigate(`/shop/works?clipId=${encodeURIComponent(clipId)}`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "创建抖音直发包装草稿失败");
        } finally {
            setHandoffBusy(null);
        }
    };

    const historyItems = projectsQuery.data?.items ?? [];
    const historyTotal = projectsQuery.data?.total ?? 0;

    return (
        <WorkspacePage>
            <div className="shop-script-page">
                <header className="ss-header">
                    <div>
                        <span className="ss-eyebrow">
                            <Clapperboard className="size-3.5" />
                            电商视频工作室
                        </span>
                        <h1 className="ss-title">电商带货剧本工作室</h1>
                        <p className="ss-subtitle">组合 {totalSkillsCount || 33} 项带货技能与 16 类导演方法，流式生成结构化分镜脚本并一键流转至画布、复刻与直发包装。</p>
                    </div>

                    <div className="ss-header-actions">
                        <Button icon={<History className="size-4" />} onClick={() => setHistoryDrawerOpen(true)}>
                            历史剧本（{historyTotal}）
                        </Button>
                        <Button icon={<Plus className="size-4" />} disabled={readOnly || generating} onClick={handleResetNewProject}>
                            新建剧本
                        </Button>
                        <Button icon={<Save className="size-4" />} loading={saving} disabled={readOnly || generating} onClick={() => void handleSaveProject(false)}>
                            {activeProject ? "保存修改" : "保存草稿"}
                        </Button>
                        <Dropdown menu={{ items: exportMenuItems }} placement="bottomRight">
                            <Button icon={<Download className="size-4" />}>导出剧本</Button>
                        </Dropdown>
                    </div>
                </header>

                {readOnly ? (
                    <div className="ss-banner" role="status">
                        <Lock className="size-4 ss-banner-icon" />
                        <span>当前平台已关闭「电商视频 / 剧本生成」功能，本页面处于只读模式；您仍可浏览历史剧本并导出 Markdown 或打印版 PDF。</span>
                    </div>
                ) : null}

                {douyinBanner ? (
                    <div className="ss-banner is-info" role="status">
                        <Sparkles className="size-4 ss-banner-icon" />
                        <span>{douyinBanner}</span>
                    </div>
                ) : null}

                <div className="ss-workspace">
                    {/* 左侧参数面板 */}
                    <aside className="ss-params-panel">
                        {/* 基础设置与模型 */}
                        <section className="ss-panel-card">
                            <div className="ss-section-head">
                                <h2 className="ss-section-title">基础参数与模型</h2>
                                {dirty && !readOnly ? <Tag color="gold">未保存</Tag> : activeProject ? <Tag color="green">已保存</Tag> : null}
                            </div>

                            <label className="ss-field">
                                <span className="ss-field-label">剧本标题</span>
                                <Input
                                    maxLength={200}
                                    placeholder="例如：氨基酸洁面 30 秒实测种草"
                                    value={title}
                                    disabled={readOnly || generating}
                                    onChange={(e) => {
                                        setTitle(e.target.value);
                                        setDirty(true);
                                    }}
                                />
                            </label>

                            <label className="ss-field">
                                <span className="ss-field-label">文本生成模型</span>
                                <Select
                                    value={selectedModelValue || undefined}
                                    placeholder="留空则使用管理员默认策划模型"
                                    allowClear
                                    showSearch
                                    optionFilterProp="label"
                                    disabled={readOnly || generating}
                                    onChange={(val) => handleModelChange(val || "")}
                                    options={modelOptions.map((opt) => ({
                                        value: opt.value,
                                        label: `${opt.label}（${opt.channelName}）${opt.available ? "" : " · 暂不可用"}`,
                                        disabled: !opt.available,
                                    }))}
                                    notFoundContent={<span className="ss-select-empty">暂无可用文本模型，将使用系统默认策划模型</span>}
                                />
                            </label>

                            <div className="ss-field-row-3">
                                <label className="ss-field">
                                    <span className="ss-field-label">目标时长(s)</span>
                                    <InputNumber
                                        min={5}
                                        max={600}
                                        step={5}
                                        value={targetDurationSec}
                                        disabled={readOnly || generating}
                                        onChange={(val) => setTargetDurationSec(typeof val === "number" && Number.isFinite(val) ? val : 30)}
                                        style={{ width: "100%" }}
                                    />
                                </label>
                                <label className="ss-field">
                                    <span className="ss-field-label">画幅比例</span>
                                    <Select value={aspectRatio} disabled={readOnly || generating} onChange={setAspectRatio} options={ASPECT_RATIO_OPTIONS} />
                                </label>
                                <label className="ss-field">
                                    <span className="ss-field-label">语言</span>
                                    <Select value={language} disabled={readOnly || generating} onChange={setLanguage} options={LANGUAGE_OPTIONS} />
                                </label>
                            </div>
                        </section>

                        {/* 商品卖点录入 */}
                        <section className="ss-panel-card">
                            <div className="ss-section-head">
                                <h2 className="ss-section-title">商品卖点录入</h2>
                            </div>

                            <div className="ss-field-row">
                                <label className="ss-field">
                                    <span className="ss-field-label">商品名称</span>
                                    <Input
                                        placeholder="如：云感氨基酸洁面乳"
                                        value={productName}
                                        disabled={readOnly || generating}
                                        onChange={(e) => {
                                            setProductName(e.target.value);
                                            setDirty(true);
                                        }}
                                    />
                                </label>
                                <label className="ss-field">
                                    <span className="ss-field-label">类目</span>
                                    <Input
                                        placeholder="如：护肤 / 家居 / 服饰"
                                        value={productCategory}
                                        disabled={readOnly || generating}
                                        onChange={(e) => {
                                            setProductCategory(e.target.value);
                                            setDirty(true);
                                        }}
                                    />
                                </label>
                            </div>

                            <div className="ss-field-row">
                                <label className="ss-field">
                                    <span className="ss-field-label">目标人群</span>
                                    <Input
                                        placeholder="如：早八通勤党"
                                        value={targetAudience}
                                        disabled={readOnly || generating}
                                        onChange={(e) => {
                                            setTargetAudience(e.target.value);
                                            setDirty(true);
                                        }}
                                    />
                                </label>
                                <label className="ss-field">
                                    <span className="ss-field-label">价格 / 促销机制</span>
                                    <Input
                                        placeholder="如：到手 59 元送替换装"
                                        value={priceOrPromo}
                                        disabled={readOnly || generating}
                                        onChange={(e) => {
                                            setPriceOrPromo(e.target.value);
                                            setDirty(true);
                                        }}
                                    />
                                </label>
                            </div>

                            <label className="ss-field">
                                <span className="ss-field-label">核心卖点（每行或分号分隔）</span>
                                <Input.TextArea
                                    rows={3}
                                    placeholder={"绵密云朵泡沫，3 秒冲净不假滑\n弱酸氨基酸配方，洗后不紧绷\n一按即出泡，省去揉搓时间"}
                                    value={sellingPointsText}
                                    disabled={readOnly || generating}
                                    onChange={(e) => {
                                        setSellingPointsText(e.target.value);
                                        setDirty(true);
                                    }}
                                />
                            </label>

                            <label className="ss-field">
                                <span className="ss-field-label">补充事实 / 创作要求</span>
                                <Input.TextArea
                                    rows={2}
                                    placeholder="输入合规边界、场景偏好或额外要求..."
                                    value={instruction}
                                    disabled={readOnly || generating}
                                    onChange={(e) => {
                                        setInstruction(e.target.value);
                                        setDirty(true);
                                    }}
                                />
                            </label>
                        </section>

                        {/* 33 项带货技能分类标签多选器 */}
                        <section className="ss-panel-card">
                            <div className="ss-section-head">
                                <h2 className="ss-section-title">
                                    带货技能组合
                                    <span className="ss-section-meta">
                                        已选 {selectedSkillIds.length} / {totalSkillsCount || skills.length}
                                    </span>
                                </h2>
                                <Button size="small" type="link" icon={<Wand2 className="size-3.5" />} disabled={readOnly || generating || skills.length === 0} onClick={handleRecommendSkills}>
                                    智能推荐
                                </Button>
                            </div>

                            <Input allowClear prefix={<Search className="size-3.5" />} placeholder="搜索技能名称、ID 或说明..." value={skillQuery} onChange={(e) => setSkillQuery(e.target.value)} />

                            <div className="ss-cat-tabs" role="tablist" aria-label="技能类目筛选">
                                {SKILL_CATEGORIES.map((cat) => (
                                    <button key={cat.key} type="button" role="tab" aria-selected={skillCategory === cat.key} className={`ss-cat-tab${skillCategory === cat.key ? " is-active" : ""}`} onClick={() => setSkillCategory(cat.key)}>
                                        {cat.label}
                                    </button>
                                ))}
                            </div>

                            <div className="ss-skill-grid">
                                {catalogQuery.isLoading ? (
                                    <span className="ss-section-meta">正在加载技能库...</span>
                                ) : filteredSkills.length === 0 ? (
                                    <span className="ss-section-meta">未匹配到符合条件的技能</span>
                                ) : (
                                    filteredSkills.map((skill) => {
                                        const selected = selectedSkillIds.includes(skill.id);
                                        return (
                                            <Tooltip key={skill.id} title={skill.description || skill.id} mouseEnterDelay={0.35}>
                                                <button type="button" aria-pressed={selected} className={`ss-skill-chip${selected ? " is-selected" : ""}`} disabled={readOnly || generating} onClick={() => toggleSkill(skill.id)}>
                                                    {selected ? <Check className="size-3" /> : null}
                                                    <span>{skill.name || skill.id}</span>
                                                </button>
                                            </Tooltip>
                                        );
                                    })
                                )}
                            </div>

                            {selectedSkillIds.length > 0 ? (
                                <div className="ss-selected-skills">
                                    {selectedSkillIds.map((id) => {
                                        const sk = skills.find((item) => item.id === id);
                                        return (
                                            <Tag key={id} closable={!readOnly && !generating} onClose={() => toggleSkill(id)}>
                                                {sk?.name || id}
                                            </Tag>
                                        );
                                    })}
                                </div>
                            ) : null}
                        </section>

                        {/* 16 类导演方法单选卡 */}
                        <section className="ss-panel-card">
                            <div className="ss-section-head">
                                <h2 className="ss-section-title">
                                    导演方法
                                    <span className="ss-section-meta">{directorMethods.length || 16} 类可选</span>
                                </h2>
                            </div>

                            <div className="ss-director-grid" role="radiogroup" aria-label="导演方法选择">
                                {directorMethods.map((method) => {
                                    const selected = method.id === directorMethod;
                                    return (
                                        <button
                                            key={method.id}
                                            type="button"
                                            role="radio"
                                            aria-checked={selected}
                                            className={`ss-director-card${selected ? " is-selected" : ""}`}
                                            disabled={readOnly || generating}
                                            onClick={() => {
                                                setDirectorMethod(method.id);
                                                setDirty(true);
                                            }}
                                        >
                                            <span className="ss-director-label">
                                                <span>{method.label}</span>
                                                {selected ? <Check className="size-3.5" /> : null}
                                            </span>
                                            <span className="ss-director-desc">{method.opening || method.proof}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </section>

                        {/* 主播角色与音色 */}
                        <section className="ss-panel-card">
                            <div className="ss-section-head">
                                <h2 className="ss-section-title">
                                    <UserRound className="size-4" />
                                    主播角色与音色
                                </h2>
                                <Button size="small" type="link" onClick={() => setCharacterModalOpen(true)}>
                                    {readOnly ? "查看角色库" : "管理 / 新建"}
                                </Button>
                            </div>

                            <div className="ss-char-box">
                                <Select
                                    allowClear
                                    placeholder="选择出镜主播角色（可选）"
                                    value={selectedCharacterId || undefined}
                                    disabled={readOnly || generating}
                                    onChange={(val) => {
                                        setSelectedCharacterId(val || "");
                                        setDirty(true);
                                    }}
                                    options={characters.map((ch) => ({
                                        value: ch.id,
                                        label: ch.tone ? `${ch.name} · ${ch.tone}` : ch.name,
                                    }))}
                                    notFoundContent={<span className="ss-select-empty">暂无角色，点击右上角创建</span>}
                                />
                                {activeCharacter ? (
                                    <span className="ss-char-summary">
                                        {activeCharacter.voiceId ? `绑定音色：${voiceLabelMap.get(activeCharacter.voiceId) || activeCharacter.voiceId}` : "未绑定音色"}
                                        {activeCharacter.persona ? ` · ${activeCharacter.persona.slice(0, 60)}` : ""}
                                    </span>
                                ) : null}
                            </div>
                        </section>

                        {/* 流式生成操作栏 */}
                        <section className="ss-panel-card">
                            <div className="ss-gen-actions">
                                <Button
                                    type="primary"
                                    size="large"
                                    icon={generating ? <LoaderCircle className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                                    disabled={readOnly || generating || polishingIndex !== null}
                                    onClick={() => void handleGenerateStream()}
                                >
                                    {generating ? "正在流式生成..." : "流式生成剧本"}
                                </Button>
                                {generating ? (
                                    <Button danger size="large" icon={<Square className="size-4" />} onClick={handleStopGenerate}>
                                        停止生成
                                    </Button>
                                ) : null}
                            </div>

                            {generating && streamText ? (
                                <div className="ss-stream-box">
                                    <div className="ss-stream-head">
                                        <span>实时流式输出（已提取 {shots.length} 镜）</span>
                                        <span className="ss-section-meta">{streamText.length} 字符</span>
                                    </div>
                                    <pre className="ss-stream-pre">{streamText.slice(-600)}</pre>
                                </div>
                            ) : null}

                            {lastUsage ? (
                                <div className="ss-usage-bar">
                                    <span>输入 {lastUsage.inputTokens} tok</span>
                                    <span>输出 {lastUsage.outputTokens} tok</span>
                                    {lastUsage.chargedMicrocredits > 0 ? <span>实扣 {(lastUsage.chargedMicrocredits / 1_000_000).toFixed(4)} 积分</span> : null}
                                </div>
                            ) : null}
                        </section>
                    </aside>

                    {/* 右侧主区：下游流转 + 结构化分镜表 */}
                    <main className="ss-main-col">
                        <div className="ss-handoff-bar">
                            <span className="ss-handoff-label">
                                <Send className="size-3.5 inline mr-1" />
                                一键流转至下游工作室
                            </span>
                            <div className="ss-handoff-btns">
                                <Button icon={<LayoutGrid className="size-3.5" />} loading={handoffBusy === "canvas"} disabled={readOnly || generating || shots.length === 0} onClick={() => void handleSendToCanvas()}>
                                    发送至自由画布
                                </Button>
                                <Button icon={<Video className="size-3.5" />} loading={handoffBusy === "video"} disabled={readOnly || generating} onClick={() => void handleSendToVideo()}>
                                    发送至视频复刻
                                    <ArrowRight className="size-3.5" />
                                </Button>
                                <Button icon={<Clapperboard className="size-3.5" />} loading={handoffBusy === "clip"} disabled={readOnly || generating || shots.length === 0} onClick={() => void handleSendToClip()}>
                                    发送至抖音直发包装
                                </Button>
                            </div>
                        </div>

                        <StoryboardTable
                            shots={shots}
                            disabled={readOnly}
                            generating={generating}
                            polishingIndex={polishingIndex}
                            targetDurationSec={targetDurationSec}
                            onChangeShot={handleChangeShot}
                            onAddShot={handleAddShot}
                            onDeleteShot={handleDeleteShot}
                            onMoveShot={handleMoveShot}
                            onPolishShot={(idx, inst) => void handlePolishShot(idx, inst)}
                            onStopPolish={handleStopPolish}
                        />

                        {activeDirectorMethod?.avoid ? (
                            <div className="ss-banner is-info">
                                <AlertTriangle className="size-4 ss-banner-icon" />
                                <span>
                                    当前导演法「{activeDirectorMethod.label}」避坑提示：{activeDirectorMethod.avoid}
                                </span>
                            </div>
                        ) : null}
                    </main>
                </div>

                {/* 主播角色与音色管理弹窗 */}
                <CharacterModal
                    open={characterModalOpen}
                    disabled={readOnly}
                    characters={characters}
                    voiceOptions={voiceOptions}
                    selectedCharacterId={selectedCharacterId}
                    onClose={() => setCharacterModalOpen(false)}
                    onSelect={(id) => {
                        setSelectedCharacterId(id);
                        setDirty(true);
                    }}
                    onChanged={(nextList: ShopScriptCharacter[], deletedId?: string) => {
                        queryClient.setQueryData(["shop-script-characters", userId], nextList);
                        if (deletedId && selectedCharacterId === deletedId) {
                            setSelectedCharacterId("");
                        }
                    }}
                />

                {/* 历史剧本抽屉 */}
                <AppDrawer open={historyDrawerOpen} title={`历史带货剧本（${historyTotal}）`} width={440} onClose={() => setHistoryDrawerOpen(false)}>
                    {projectsQuery.isLoading ? (
                        <div className="ss-board-empty">正在加载历史剧本...</div>
                    ) : historyItems.length === 0 ? (
                        <EmptyState size="compact" icon={History} title="暂无历史剧本" description="生成并保存后的剧本会统一沉淀在这里，即使关闭生成开关也可随时查看与导出。" />
                    ) : (
                        <>
                            <ul className="ss-history-list">
                                {historyItems.map((proj) => {
                                    const active = activeProject?.id === proj.id;
                                    const confirming = confirmDeleteProjectId === proj.id;
                                    return (
                                        <li key={proj.id} className={`ss-history-item${active ? " is-active" : ""}`}>
                                            <div className="ss-history-item-head">
                                                <button
                                                    type="button"
                                                    className="ss-history-title-btn"
                                                    onClick={() => {
                                                        applyProjectToEditor(proj);
                                                        setHistoryDrawerOpen(false);
                                                    }}
                                                >
                                                    {proj.title}
                                                </button>
                                                {!readOnly ? (
                                                    confirming ? (
                                                        <Button size="small" danger onClick={() => void handleDeleteProject(proj.id)}>
                                                            确认删除
                                                        </Button>
                                                    ) : (
                                                        <button type="button" className="ss-icon-btn ss-icon-btn-sm is-danger" aria-label={`删除 ${proj.title}`} onClick={() => setConfirmDeleteProjectId(proj.id)}>
                                                            <Trash2 className="size-3.5" />
                                                        </button>
                                                    )
                                                ) : null}
                                            </div>
                                            <div className="ss-history-meta">
                                                <span>{proj.totalDurationSec}s</span>
                                                <span>{proj.directorMethod || "默认导演法"}</span>
                                                <span>{formatUpdatedAt(proj.updatedAt)}</span>
                                            </div>
                                        </li>
                                    );
                                })}
                            </ul>
                            {historyTotal > HISTORY_PAGE_SIZE ? (
                                <div className="ss-history-pager">
                                    <Pagination current={historyPage} pageSize={HISTORY_PAGE_SIZE} total={historyTotal} size="small" onChange={(page) => setHistoryPage(page)} />
                                </div>
                            ) : null}
                        </>
                    )}
                </AppDrawer>
            </div>
        </WorkspacePage>
    );
}
