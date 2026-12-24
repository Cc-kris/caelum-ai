import { useMutation } from "@tanstack/react-query";
import { App, Button, Skeleton, Table, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { Copy, Download, KeyRound, MonitorSmartphone, RefreshCw, Unlink } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import { Callout } from "@/components/ui/product/callout";
import { EmptyState } from "@/components/ui/product/empty-state";
import { createPairingCode, downloadMarketingExtension, isMarketingDeviceOnline, revokeMarketingDevice, type MarketingDevice, type MarketingPairingCodeResult } from "@/services/api/marketing";
import { isExtensionVersionCompatible, MARKETING_EXTENSION_ZIP_NAME, resolveMarketingServerOrigin, saveMarketingExtensionBlob, summarizeMarketingDevices } from "@/services/marketing-extension-bridge";

import { formatMarketingDateTime } from "./marketing-shared";

export interface DevicesTabProps {
    devices: MarketingDevice[];
    devicesLoading: boolean;
    readOnly: boolean;
    onRefreshDevices: () => void;
}

function formatCountdown(remainingSec: number): string {
    const safe = Math.max(0, Math.floor(remainingSec));
    const min = String(Math.floor(safe / 60)).padStart(2, "0");
    const sec = String(safe % 60).padStart(2, "0");
    return `${min}:${sec}`;
}

export function DevicesTab({ devices, devicesLoading, readOnly, onRefreshDevices }: DevicesTabProps) {
    const { message } = App.useApp();
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [pairingModalOpen, setPairingModalOpen] = useState(false);
    const [pairingResult, setPairingResult] = useState<MarketingPairingCodeResult | null>(null);
    const [revokeTarget, setRevokeTarget] = useState<MarketingDevice | null>(null);

    const serverOrigin = useMemo(() => resolveMarketingServerOrigin(), []);
    const summary = useMemo(() => summarizeMarketingDevices(devices, nowMs), [devices, nowMs]);

    // Tick every second when pairing modal is open; otherwise every 15s for online heartbeat status.
    useEffect(() => {
        const intervalMs = pairingModalOpen ? 1000 : 15_000;
        const timer = window.setInterval(() => setNowMs(Date.now()), intervalMs);
        return () => window.clearInterval(timer);
    }, [pairingModalOpen]);

    const pairingRemainingSec = useMemo(() => {
        if (!pairingResult?.expiresAt) return 0;
        const expMs = Date.parse(pairingResult.expiresAt);
        if (!Number.isFinite(expMs)) return 0;
        return Math.max(0, Math.ceil((expMs - nowMs) / 1000));
    }, [pairingResult, nowMs]);

    const downloadMutation = useMutation({
        mutationFn: async () => {
            const response = await downloadMarketingExtension();
            saveMarketingExtensionBlob(response.data, MARKETING_EXTENSION_ZIP_NAME);
        },
        onSuccess: () => {
            message.success(`已开始下载 ${MARKETING_EXTENSION_ZIP_NAME}`);
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "下载浏览器扩展包失败");
        },
    });

    const pairingMutation = useMutation({
        mutationFn: () => createPairingCode(),
        onSuccess: (result) => {
            setPairingResult(result);
            setNowMs(Date.now());
            setPairingModalOpen(true);
            message.success("已生成 8 位一次性配对码，5 分钟内有效");
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "生成配对码失败");
        },
    });

    const revokeMutation = useMutation({
        mutationFn: (id: string) => revokeMarketingDevice(id),
        onSuccess: () => {
            message.success("已解绑该设备，其访问令牌立即失效");
            setRevokeTarget(null);
            onRefreshDevices();
        },
        onError: (error) => {
            message.error(error instanceof Error ? error.message : "解绑设备失败");
        },
    });

    const copyText = async (value: string, label: string) => {
        try {
            await navigator.clipboard.writeText(value);
            message.success(`已复制${label}`);
        } catch {
            message.warning(`请手动复制${label}：${value}`);
        }
    };

    const columns: ColumnsType<MarketingDevice> = [
        {
            title: "设备名称",
            key: "deviceName",
            render: (_, device) => (
                <div className="flex flex-col">
                    <span className="font-medium text-foreground">{device.deviceName}</span>
                    <span className="text-[12px] text-muted-foreground">{device.browserInfo || "Chrome / Edge"}</span>
                </div>
            ),
        },
        {
            title: "扩展版本",
            key: "extensionVersion",
            width: 120,
            render: (_, device) => {
                const version = device.extensionVersion || "-";
                const compatible = !device.extensionVersion || isExtensionVersionCompatible(device.extensionVersion);
                return (
                    <span className="inline-flex items-center gap-1.5 font-mono text-[12px]">
                        <span>{version}</span>
                        {!compatible ? <Tag color="warning">建议更新</Tag> : null}
                    </span>
                );
            },
        },
        {
            title: "状态 / 心跳",
            key: "status",
            width: 210,
            render: (_, device) => {
                if (device.status !== "active") {
                    return (
                        <div className="flex flex-col">
                            <Tag className="w-fit">已解绑</Tag>
                            <span className="text-[12px] text-muted-foreground tabular-nums">{formatMarketingDateTime(device.revokedAt)}</span>
                        </div>
                    );
                }
                const online = isMarketingDeviceOnline(device, nowMs);
                return (
                    <div className="flex flex-col gap-0.5">
                        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium">
                            <span className={`inline-block size-2 rounded-full ${online ? "bg-status-success" : "bg-status-warning"}`} aria-hidden="true" />
                            <span className={online ? "text-status-success" : "text-status-warning"}>{online ? "在线" : "离线"}</span>
                        </span>
                        <span className="text-[12px] text-muted-foreground tabular-nums">最后心跳：{formatMarketingDateTime(device.lastSeenAt)}</span>
                    </div>
                );
            },
        },
        {
            title: "令牌有效期",
            key: "tokenExpiresAt",
            width: 150,
            render: (_, device) => <span className="text-[12px] text-muted-foreground tabular-nums">{formatMarketingDateTime(device.tokenExpiresAt)}</span>,
        },
        {
            title: "操作",
            key: "actions",
            width: 108,
            fixed: "right",
            render: (_, device) =>
                device.status === "active" ? (
                    <Button size="small" danger icon={<Unlink className="size-3.5" aria-hidden="true" />} onClick={() => setRevokeTarget(device)}>
                        解绑
                    </Button>
                ) : (
                    <span className="text-[12px] text-muted-foreground">—</span>
                ),
        },
    ];

    return (
        <div className="flex flex-col gap-4">
            {/* 扩展下载与 3 步安装指引 */}
            <section className="mkt-panel">
                <div className="mkt-panel-header">
                    <div>
                        <h2 className="mkt-panel-title">Caelum 浏览器发布助手</h2>
                        <p className="mkt-panel-desc">{summary.detail}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <Button icon={<Download className="size-4" aria-hidden="true" />} loading={downloadMutation.isPending} onClick={() => downloadMutation.mutate()}>
                            下载 Caelum 浏览器扩展 (.zip)
                        </Button>
                        {!readOnly ? (
                            <Button type="primary" icon={<KeyRound className="size-4" aria-hidden="true" />} loading={pairingMutation.isPending} onClick={() => pairingMutation.mutate()}>
                                生成 8 位配对码
                            </Button>
                        ) : null}
                    </div>
                </div>

                {serverOrigin ? (
                    <div className="flex max-w-lg items-center gap-2 rounded-lg border border-border bg-surface-secondary px-3 py-1.5 text-[12px]">
                        <span className="shrink-0 text-muted-foreground">当前站点地址</span>
                        <code className="min-w-0 flex-1 truncate font-mono font-medium text-foreground" title={serverOrigin}>
                            {serverOrigin}
                        </code>
                        <Button size="small" type="text" icon={<Copy className="size-3.5" aria-hidden="true" />} onClick={() => void copyText(serverOrigin, "站点地址")}>
                            复制
                        </Button>
                    </div>
                ) : null}

                <div className="mkt-steps-grid">
                    <div className="mkt-step-card">
                        <div className="flex items-center gap-2">
                            <span className="mkt-step-number">1</span>
                            <h3 className="m-0 text-[13px] font-semibold text-foreground">下载并解压扩展包</h3>
                        </div>
                        <p className="m-0 text-[12px] leading-relaxed text-muted-foreground">
                            点击上方按钮下载 <code className="mkt-inline-code">{MARKETING_EXTENSION_ZIP_NAME}</code>，解压到本地固定目录（安装后请勿移动或删除）。
                        </p>
                    </div>
                    <div className="mkt-step-card">
                        <div className="flex items-center gap-2">
                            <span className="mkt-step-number">2</span>
                            <h3 className="m-0 text-[13px] font-semibold text-foreground">在浏览器中加载扩展</h3>
                        </div>
                        <p className="m-0 text-[12px] leading-relaxed text-muted-foreground">
                            打开地址栏输入 <code className="mkt-inline-code">chrome://extensions</code>（Edge 为 <code className="mkt-inline-code">edge://extensions</code>），开启「开发者模式」后加载解压目录。
                        </p>
                    </div>
                    <div className="mkt-step-card">
                        <div className="flex items-center gap-2">
                            <span className="mkt-step-number">3</span>
                            <h3 className="m-0 text-[13px] font-semibold text-foreground">填写站点地址与配对码</h3>
                        </div>
                        <p className="m-0 text-[12px] leading-relaxed text-muted-foreground">点击工具栏中的「Caelum 助手」图标，填入上方当前站点地址和本页生成的 8 位一次性配对码即可绑定。</p>
                    </div>
                </div>
            </section>

            {/* 已绑定设备列表 */}
            <section className="mkt-panel">
                <div className="mkt-panel-header">
                    <div>
                        <h2 className="mkt-panel-title">已绑定设备列表</h2>
                        <p className="mkt-panel-desc">
                            当前活跃 {summary.activeDevices.length} / 5 台 · 在线 {summary.onlineDevices.length} 台（2 分钟内收到心跳视为在线）
                        </p>
                    </div>
                    <Button size="small" icon={<RefreshCw className="size-3.5" aria-hidden="true" />} onClick={onRefreshDevices}>
                        刷新状态
                    </Button>
                </div>

                {devicesLoading ? (
                    <Skeleton active paragraph={{ rows: 3 }} />
                ) : devices.length === 0 ? (
                    <EmptyState icon={MonitorSmartphone} title="尚未绑定任何发布设备" description="按上方步骤安装浏览器扩展后，点击右上角「生成 8 位配对码」即可完成绑定。" />
                ) : (
                    <Table<MarketingDevice> rowKey="id" columns={columns} dataSource={devices} pagination={false} size="middle" scroll={{ x: 720 }} />
                )}
            </section>

            {/* 8 位配对码 5 分钟倒计时弹窗 */}
            <AppModal open={pairingModalOpen} flush width={460} footer={null} onCancel={() => setPairingModalOpen(false)}>
                <div className="flex flex-col">
                    <div className="flex items-center gap-2 border-b border-border px-5 py-4">
                        <KeyRound className="size-4 text-primary" aria-hidden="true" />
                        <h3 className="m-0 text-[15px] font-semibold text-foreground">设备配对码</h3>
                    </div>

                    <div className="flex flex-col gap-4 px-5 py-5">
                        <div className="mkt-pairing-code-box">
                            <span className="text-[12px] text-muted-foreground">请在扩展弹窗中输入以下 8 位配对码</span>
                            <div className="mkt-pairing-code">{pairingResult?.code || "--------"}</div>
                            {pairingRemainingSec > 0 ? (
                                <span className="text-[12px] font-medium text-status-info tabular-nums">剩余有效期：{formatCountdown(pairingRemainingSec)}</span>
                            ) : (
                                <span className="text-[12px] font-medium text-status-error">配对码已过期，请重新生成</span>
                            )}
                            <div className="flex flex-wrap items-center justify-center gap-2">
                                <Button icon={<Copy className="size-3.5" aria-hidden="true" />} disabled={!pairingResult?.code || pairingRemainingSec <= 0} onClick={() => pairingResult && void copyText(pairingResult.code, "配对码")}>
                                    复制配对码
                                </Button>
                                {!readOnly ? (
                                    <Button type="primary" loading={pairingMutation.isPending} onClick={() => pairingMutation.mutate()}>
                                        重新生成
                                    </Button>
                                ) : null}
                            </div>
                        </div>

                        <Callout tone="info">
                            配对码为一次性凭证，绑定成功后立即作废；每个账号最多同时绑定 <strong>5 台活跃设备</strong>。
                        </Callout>
                    </div>

                    <div className="flex justify-end border-t border-border px-5 py-3">
                        <Button onClick={() => setPairingModalOpen(false)}>关闭</Button>
                    </div>
                </div>
            </AppModal>

            {/* 解绑确认弹窗（只读模式下同样允许解绑） */}
            <AppModal
                open={Boolean(revokeTarget)}
                title="确认解绑设备"
                okText="确认解绑"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                confirmLoading={revokeMutation.isPending}
                onCancel={() => setRevokeTarget(null)}
                onOk={() => {
                    if (revokeTarget) revokeMutation.mutate(revokeTarget.id);
                }}
            >
                <p className="py-2 text-[13px] text-muted-foreground">
                    确定要解绑设备「<strong className="text-foreground">{revokeTarget?.deviceName}</strong>」吗？解绑后其访问令牌将立即失效，后续排期需重新选择可用设备。
                </p>
            </AppModal>
        </div>
    );
}
