import { groupModelsByDisplayName, isDirectSystemModel, type DisplayModelGroup } from "@/lib/model-selection";
import type { PublicModelDirectoryGroup } from "@/services/api/logical-models";
import { compareDisplayMembers, displayGroupComparator } from "./model-display-order";
import { modelIcon, modelOptionName, PUBLIC_MODEL_CATALOG_ID, resolveModelChannel, type AiConfig, type ModelChannel } from "@/stores/use-config-store";

export type ModelPickerGroup = {
    key: string;
    label: string;
    icon: string;
    scope: string;
    kind: "directory" | "product" | "channel";
    models: DisplayModelGroup[];
    sectionKey?: string;
    sectionLabel?: string;
    sectionIcon?: string;
    description?: string;
    categoryId?: string;
    isUncategorized?: boolean;
};

export { isDirectSystemModel } from "@/lib/model-selection";

type ChannelModelCost = NonNullable<ModelChannel["modelCosts"]>[number];

type DirectoryEntry = {
    value: string;
    channel: ModelChannel;
    cost?: ChannelModelCost;
};

export function modelChannelLabel(config: AiConfig, value: string) {
    const channel = resolveModelChannel(config, value);
    const cost = channel.modelCosts?.find((item) => item.model === modelOptionName(value));
    if (channel.scope === "system") return cost?.channelLabel?.trim() || modelOptionName(value);
    return cost?.channelLabel?.trim() || channel.name || "未命名渠道";
}

function modelSortOrder(config: AiConfig, value: string | undefined) {
    if (!value) return 0;
    const cost = resolveModelChannel(config, value).modelCosts?.find((item) => item.model === modelOptionName(value));
    return cost?.sortOrder ?? 0;
}

function isLogicalDirectoryModel(channel: ModelChannel, cost?: ChannelModelCost) {
    return channel.id === PUBLIC_MODEL_CATALOG_ID || Boolean(cost?.logicalModelId);
}

function sortDirectoryNodes(a: PublicModelDirectoryGroup, b: PublicModelDirectoryGroup) {
    return (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name, "zh-CN") || a.id.localeCompare(b.id, "en");
}

function buildFallbackDirectoryGroups(entries: DirectoryEntry[]): {
    groups: PublicModelDirectoryGroup[];
    entryNodeId: Map<DirectoryEntry, string>;
} {
    const byId = new Map<string, PublicModelDirectoryGroup>();
    const entryNodeId = new Map<DirectoryEntry, string>();

    for (const entry of entries) {
        const catId = entry.cost?.directoryCategoryId?.trim();
        const catName = entry.cost?.directoryCategoryName?.trim();
        if (!catName) continue;

        const parentName = entry.cost?.directoryParentName?.trim();
        const rawParentId = entry.cost?.directoryParentId?.trim();
        let parentId: string | undefined;

        if (parentName && parentName !== catName) {
            parentId = rawParentId || `fallback-parent:${parentName}`;
            if (!byId.has(parentId)) {
                byId.set(parentId, {
                    id: parentId,
                    name: parentName,
                    icon: entry.cost?.directoryParentIcon?.trim() || undefined,
                    sortOrder: byId.size,
                });
            }
        }

        const nodeId = catId || `fallback-cat:${parentId || ""}:${catName}`;
        if (!byId.has(nodeId)) {
            byId.set(nodeId, {
                id: nodeId,
                parentId,
                name: catName,
                icon: entry.cost?.directoryCategoryIcon?.trim() || undefined,
                sortOrder: byId.size,
            });
        }
        entryNodeId.set(entry, nodeId);
    }

    return { groups: Array.from(byId.values()), entryNodeId };
}

function buildDirectoryPickerGroups(config: AiConfig, entries: DirectoryEntry[]): ModelPickerGroup[] {
    if (!entries.length) return [];

    const hasAuthoritativeGroups = Array.isArray(config.directoryGroups) && config.directoryGroups.length > 0;
    const fallback = hasAuthoritativeGroups ? undefined : buildFallbackDirectoryGroups(entries);
    const rawNodes = hasAuthoritativeGroups ? config.directoryGroups! : fallback!.groups;

    const nodesById = new Map<string, PublicModelDirectoryGroup>();
    for (const node of rawNodes) {
        if (!node?.id || !node.name?.trim()) continue;
        nodesById.set(node.id, node);
    }

    const entriesByNodeId = new Map<string, DirectoryEntry[]>();
    const uncategorizedEntries: DirectoryEntry[] = [];

    for (const entry of entries) {
        const mappedId = hasAuthoritativeGroups ? entry.cost?.directoryCategoryId?.trim() : fallback!.entryNodeId.get(entry);
        if (mappedId && nodesById.has(mappedId)) {
            const list = entriesByNodeId.get(mappedId);
            if (list) list.push(entry);
            else entriesByNodeId.set(mappedId, [entry]);
        } else {
            uncategorizedEntries.push(entry);
        }
    }

    const toDisplayModels = (list: DirectoryEntry[]): DisplayModelGroup[] => {
        const sorted = [...list].sort((left, right) => {
            const leftOrder = left.cost?.sortOrder ?? 0;
            const rightOrder = right.cost?.sortOrder ?? 0;
            const leftId = left.cost?.logicalModelId || left.cost?.channelModelId || left.value;
            const rightId = right.cost?.logicalModelId || right.cost?.channelModelId || right.value;
            return compareDisplayMembers(leftOrder, rightOrder, leftId, rightId);
        });
        return sorted.map((entry) => ({
            key: entry.value,
            label: entry.cost?.displayName?.trim() || modelOptionName(entry.value),
            models: [entry.value],
        }));
    };

    const roots: PublicModelDirectoryGroup[] = [];
    const childrenByParent = new Map<string, PublicModelDirectoryGroup[]>();
    const orphans: PublicModelDirectoryGroup[] = [];

    for (const node of nodesById.values()) {
        const parentId = node.parentId?.trim();
        if (!parentId) {
            roots.push(node);
        } else if (nodesById.has(parentId)) {
            const list = childrenByParent.get(parentId);
            if (list) list.push(node);
            else childrenByParent.set(parentId, [node]);
        } else {
            orphans.push(node);
        }
    }

    roots.sort(sortDirectoryNodes);
    orphans.sort(sortDirectoryNodes);

    const groups: ModelPickerGroup[] = [];
    const firstIconOf = (list: DirectoryEntry[]) => (list.length ? modelIcon(config, list[0].value) : "");

    for (const root of roots) {
        const directEntries = entriesByNodeId.get(root.id) || [];
        const visibleChildren = (childrenByParent.get(root.id) || []).sort(sortDirectoryNodes).filter((child) => (entriesByNodeId.get(child.id)?.length ?? 0) > 0);

        if (!visibleChildren.length && !directEntries.length) continue;

        if (!visibleChildren.length) {
            groups.push({
                key: JSON.stringify(["directory", root.id]),
                label: root.name,
                icon: root.icon?.trim() || firstIconOf(directEntries),
                scope: "平台模型",
                kind: "directory",
                categoryId: root.id,
                description: root.description?.trim() || undefined,
                models: toDisplayModels(directEntries),
            });
            continue;
        }

        const fallbackSectionIcon = root.icon?.trim() || visibleChildren[0].icon?.trim() || firstIconOf(entriesByNodeId.get(visibleChildren[0].id) || directEntries);

        for (const child of visibleChildren) {
            const childEntries = entriesByNodeId.get(child.id) || [];
            groups.push({
                key: JSON.stringify(["directory", child.id]),
                label: child.name,
                icon: child.icon?.trim() || root.icon?.trim() || firstIconOf(childEntries),
                scope: "平台模型",
                kind: "directory",
                categoryId: child.id,
                sectionKey: root.id,
                sectionLabel: root.name,
                sectionIcon: fallbackSectionIcon,
                description: child.description?.trim() || undefined,
                models: toDisplayModels(childEntries),
            });
        }

        if (directEntries.length) {
            groups.push({
                key: JSON.stringify(["directory", root.id, "direct"]),
                label: "通用",
                icon: root.icon?.trim() || firstIconOf(directEntries),
                scope: "平台模型",
                kind: "directory",
                categoryId: root.id,
                sectionKey: root.id,
                sectionLabel: root.name,
                sectionIcon: fallbackSectionIcon,
                description: root.description?.trim() || undefined,
                models: toDisplayModels(directEntries),
            });
        }
    }

    for (const orphan of orphans) {
        const orphanEntries = entriesByNodeId.get(orphan.id) || [];
        if (!orphanEntries.length) continue;
        groups.push({
            key: JSON.stringify(["directory", orphan.id]),
            label: orphan.name,
            icon: orphan.icon?.trim() || firstIconOf(orphanEntries),
            scope: "平台模型",
            kind: "directory",
            categoryId: orphan.id,
            description: orphan.description?.trim() || undefined,
            models: toDisplayModels(orphanEntries),
        });
    }

    if (uncategorizedEntries.length) {
        groups.push({
            key: JSON.stringify(["directory", "__uncategorized__"]),
            label: "未分类",
            icon: firstIconOf(uncategorizedEntries),
            scope: "平台模型",
            kind: "directory",
            isUncategorized: true,
            models: toDisplayModels(uncategorizedEntries),
        });
    }

    return groups;
}

// 逻辑模型走方案 B 两级目录树；系统直连模型按展示名聚合；个人渠道独立成组。
export function groupModelsForPicker(config: AiConfig, options: string[]): ModelPickerGroup[] {
    const directoryEntries: DirectoryEntry[] = [];
    const productGroups = new Map<string, ModelPickerGroup>();
    const channelGroups: ModelPickerGroup[] = [];

    for (const channel of config.channels) {
        const models = options.filter((value) => resolveModelChannel(config, value).id === channel.id);
        const otherModels: string[] = [];

        for (const value of models) {
            const cost = channel.modelCosts?.find((item) => item.model === modelOptionName(value));
            if (isLogicalDirectoryModel(channel, cost)) {
                directoryEntries.push({ value, channel, cost });
                continue;
            }
            if (isDirectSystemModel(config, value)) {
                const category = cost?.directoryCategoryName?.trim();
                const parent = cost?.directoryParentName?.trim();
                const label = category ? (parent && parent !== category ? `${parent} / ${category}` : category) : cost?.displayName?.trim() || "未分类";
                const key = JSON.stringify(["product", label]);
                let group = productGroups.get(key);
                if (!group) {
                    group = { key, label, icon: category ? cost?.directoryParentIcon || cost?.directoryCategoryIcon || modelIcon(config, value) : modelIcon(config, value), scope: "平台服务", kind: "product", models: [] };
                    productGroups.set(key, group);
                }
                group.models.push({ key: value, label: modelChannelLabel(config, value), models: [value] });
                continue;
            }
            otherModels.push(value);
        }

        if (otherModels.length) {
            const key = JSON.stringify(["channel", channel.id]);
            channelGroups.push({
                key,
                label: channel.scope === "system" ? "系统模型" : channel.name || "未命名渠道",
                icon: modelIcon(config, otherModels[0]),
                scope: channel.id === PUBLIC_MODEL_CATALOG_ID ? "" : "我的模型",
                kind: "channel",
                models: groupModelsByDisplayName(config, otherModels),
            });
        }
    }

    const directoryGroups = buildDirectoryPickerGroups(config, directoryEntries);
    const products = Array.from(productGroups.values());
    const idFor = (value: string) => resolveModelChannel(config, value).modelCosts?.find((item) => item.model === modelOptionName(value))?.channelModelId ?? value;
    for (const group of products) {
        group.models.sort((left, right) => compareDisplayMembers(modelSortOrder(config, left.models[0]), modelSortOrder(config, right.models[0]), idFor(left.models[0]), idFor(right.models[0])));
    }

    const order = config.displayGroupOrder ?? [];
    const compareGroups = displayGroupComparator(order);
    const index = new Map(order.map((name, position) => [name, position]));
    products.sort((left, right) => {
        const leftIndex = index.get(left.label);
        const rightIndex = index.get(right.label);
        if (leftIndex === undefined && rightIndex === undefined) return compareGroups(left.label, right.label);
        if (leftIndex === undefined) return 1;
        if (rightIndex === undefined) return -1;
        return leftIndex - rightIndex;
    });

    return [...directoryGroups, ...products, ...channelGroups];
}
