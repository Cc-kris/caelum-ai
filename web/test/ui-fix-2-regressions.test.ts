import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { AppDrawer } from "../src/components/ui/product/app-drawer/app-drawer";
import { AppModal } from "../src/components/ui/product/app-modal/app-modal";

const webRoot = resolve(import.meta.dir, "..");
const readWebFile = (relativePath: string) => readFileSync(resolve(webRoot, relativePath), "utf8");

test("AppModal converts deprecated AntD v6 props without forwarding them", () => {
    const element = AppModal({
        open: true,
        maskClosable: false,
        destroyOnClose: false,
        focusTriggerAfterClose: false,
        mask: { blur: true },
        focusable: { trap: false },
    }) as { props: Record<string, unknown> };

    expect("maskClosable" in element.props).toBe(false);
    expect("destroyOnClose" in element.props).toBe(false);
    expect("focusTriggerAfterClose" in element.props).toBe(false);
    expect(element.props.destroyOnHidden).toBe(false);
    expect(element.props.mask).toEqual({ blur: true, closable: false });
    expect(element.props.focusable).toEqual({ trap: false, focusTriggerAfterClose: false });

    const withFalseMask = AppModal({ open: true, mask: false, maskClosable: true }) as { props: Record<string, unknown> };
    expect(withFalseMask.props.mask).toBe(false);
    expect(withFalseMask.props.destroyOnHidden).toBe(true);
});

test("AppDrawer converts width, maskClosable, and destroyOnClose without forwarding them", () => {
    const element = AppDrawer({
        open: true,
        width: 680,
        maskClosable: false,
        destroyOnClose: false,
        mask: { blur: true },
    }) as { props: Record<string, unknown> };

    expect("width" in element.props).toBe(false);
    expect("maskClosable" in element.props).toBe(false);
    expect("destroyOnClose" in element.props).toBe(false);
    expect(element.props.size).toBe(680);
    expect(element.props.destroyOnHidden).toBe(false);
    expect(element.props.mask).toEqual({ blur: true, closable: false });

    const prefersSize = AppDrawer({ open: true, width: 680, size: 720 }) as { props: Record<string, unknown> };
    expect(prefersSize.props.size).toBe(720);
});

test("user-layout hides GlobalAgentPanel on admin routes", () => {
    const src = readWebFile("src/layouts/user-layout.tsx");
    expect(src).toContain("hidden={commerceNonCanvas || adminWorkspace}");
});

test("admin video-agent tasks KPI tiles use Chinese subtitles without internal identifiers", () => {
    const src = readWebFile("src/pages/admin/video-agent/tasks-section.tsx");
    expect(src).not.toContain('detail="VideoReplicationRun"');
    expect(src).not.toContain('detail="VideoReplicationAnalysis"');
    expect(src).not.toContain('detail="ShopClipAttempt"');
    expect(src).not.toContain('billingStatus === "uncertain" ? "uncertain"');
    expect(src).toContain('detail="视频复刻运行任务"');
    expect(src).toContain('detail="参考视频拆解分析任务"');
    expect(src).toContain('detail="抖音直发剪辑任务"');
    expect(src).toContain('detail="待人工核对的异常结算单"');
    expect(src).toContain("size={680}");
    expect(src).not.toContain("width={680}");
});

test("targeted files eliminate deprecated AntD v6 Alert/Modal props", () => {
    expect(readWebFile("src/pages/inspirations/inspiration-detail-modal.tsx")).toContain("focusable={{ focusTriggerAfterClose: !usingPrompt }}");
    expect(readWebFile("src/pages/inspirations/inspiration-detail-modal.tsx")).not.toContain("focusTriggerAfterClose={!usingPrompt}");

    for (const file of [
        "src/pages/admin/ecommerce-stage-models.tsx",
        "src/pages/admin/ecommerce-skills-page.tsx",
        "src/pages/admin/ecommerce-categories-page.tsx",
        "src/pages/admin/ecommerce-knowledge-page.tsx",
        "src/pages/admin/ecommerce-workflows-page.tsx",
    ]) {
        const src = readWebFile(file);
        expect(src).not.toMatch(/<Alert[^>]*\bmessage=/);
        expect(src).not.toContain("maskClosable=");
    }
});

test("admin header prevents density/refresh wrapping and keeps global search input aligned", () => {
    const shell = readWebFile("src/pages/admin/components/admin-shell.tsx");
    const chrome = readWebFile("src/pages/admin/theme/admin-chrome.css");
    const searchCss = readWebFile("src/pages/admin/components/admin-global-search.css");

    expect(shell).toContain("admin-page-actions-slot");
    expect(shell).toContain("admin-density-toggle shrink-0 whitespace-nowrap");
    expect(chrome).toContain("white-space: nowrap;");
    expect(chrome).toContain("flex: 0 0 auto;");
    expect(searchCss).toContain("padding-block: 0;");
    expect(searchCss).toContain("height: 100%;");
    expect(searchCss).not.toContain("calc(var(--admin-control-h) - 2px)");
});
