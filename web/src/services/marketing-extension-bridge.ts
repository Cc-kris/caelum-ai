import { isMarketingDeviceOnline, type MarketingDevice } from "@/services/api/marketing";
import { apiBaseURL } from "@/services/api/request";

export const MARKETING_EXTENSION_MIN_VERSION = "1.0.0";
export const MARKETING_EXTENSION_ZIP_NAME = "caelum-marketing-assistant.zip";
export const MARKETING_BRIDGE_CHANNEL = "CAELUM_MARKETING_BRIDGE_V1";

export type MarketingExtensionSummaryState = "online" | "offline" | "none";

export interface MarketingExtensionSummary {
    state: MarketingExtensionSummaryState;
    label: string;
    detail: string;
    activeDevices: MarketingDevice[];
    onlineDevices: MarketingDevice[];
}

export interface ExtensionInstallStep {
    step: number;
    title: string;
    description: string;
}

export const MARKETING_EXTENSION_INSTALL_STEPS: ReadonlyArray<ExtensionInstallStep> = [
    {
        step: 1,
        title: "下载并解压扩展包",
        description: `点击上方按钮下载 ${MARKETING_EXTENSION_ZIP_NAME}，解压到本地固定目录（安装后请勿移动或删除该文件夹）。`,
    },
    {
        step: 2,
        title: "在浏览器中加载扩展",
        description: "打开 Chrome 或 Edge 地址栏输入 chrome://extensions（Edge 为 edge://extensions），开启右上角「开发者模式」，点击「加载已解压的扩展程序」并选择解压后的目录。",
    },
    {
        step: 3,
        title: "填写站点地址与配对码",
        description: "点击浏览器工具栏中的「Caelum助手」图标，填入下方当前站点地址和本页生成的 8 位一次性配对码，完成设备绑定。",
    },
];

function parseSemver(version: string): [number, number, number] {
    const clean = (version || "").trim().replace(/^v/i, "").split("-")[0];
    const parts = clean.split(".").map((part) => Number.parseInt(part, 10) || 0);
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

export function isExtensionVersionCompatible(version: string, minVersion = MARKETING_EXTENSION_MIN_VERSION): boolean {
    const cur = parseSemver(version);
    const min = parseSemver(minVersion);
    for (let i = 0; i < 3; i += 1) {
        if (cur[i] > min[i]) return true;
        if (cur[i] < min[i]) return false;
    }
    return true;
}

export function resolveMarketingServerOrigin(): string {
    if (typeof window === "undefined") return "";
    const base = String(apiBaseURL || "/api").trim();
    if (/^https?:\/\//i.test(base)) {
        try {
            return new URL(base).origin;
        } catch {
            return window.location.origin;
        }
    }
    return window.location.origin;
}

export function saveMarketingExtensionBlob(blob: Blob, filename = MARKETING_EXTENSION_ZIP_NAME): void {
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

export function summarizeMarketingDevices(devices: MarketingDevice[], nowMs = Date.now()): MarketingExtensionSummary {
    const activeDevices = devices.filter((device) => device.status === "active");
    const onlineDevices = activeDevices.filter((device) => isMarketingDeviceOnline(device, nowMs));

    if (onlineDevices.length > 0) {
        return {
            state: "online",
            label: `${onlineDevices.length} 台设备在线`,
            detail: `共绑定 ${activeDevices.length} 台活跃设备，定时排期到点后可立即派发执行。`,
            activeDevices,
            onlineDevices,
        };
    }
    if (activeDevices.length > 0) {
        return {
            state: "offline",
            label: `${activeDevices.length} 台设备离线`,
            detail: "已绑定设备暂未收到最近 2 分钟的心跳。请确认已打开安装扩展的浏览器；排期到点后将自动等待 30 分钟宽限期。",
            activeDevices,
            onlineDevices,
        };
    }
    return {
        state: "none",
        label: "尚未绑定设备",
        detail: "请先下载安装 Caelum 浏览器扩展并通过 8 位配对码完成设备绑定，之后才能创建定时发布排期。",
        activeDevices,
        onlineDevices,
    };
}
