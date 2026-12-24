import { Popover } from "antd";
import { CircleUserRound, Languages, Search } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router";

import { AuthLoginLink } from "@/components/auth/auth-login-link";
import { TopbarFeedbackButton } from "@/components/feedback/topbar-feedback-button";
import { AppChangelogButton } from "@/components/layout/app-changelog-modal";
import { LanguageMenu } from "@/components/layout/language-menu";
import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import { Kbd } from "@/components/ui/base/kbd";
import { useUserFeedbackEnabled } from "@/lib/plugins/builtin/user-feedback";
import { teamIdFromPath } from "@/lib/team-query-keys";
import { openWorkspaceWallet } from "@/lib/workspace-wallet";
import { useThemeStore } from "@/stores/use-theme-store";
import { useUserStore } from "@/stores/use-user-store";
import { openSpaceDirectory } from "./team-space-directory";
import { UserAvatar } from "./user-avatar";
import { UserGroupAvatarRing } from "./user-group-badge";
import { WorkspaceAccountCard } from "./workspace-account-card";
import { WorkspaceSidebarCheckin } from "./workspace-sidebar-checkin";
import { WorkspaceSidebarStorageMeter } from "./workspace-sidebar-storage-meter";

function dispatchOpenCommandPalette() {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
}

/** 顶部与侧栏复用同一账户卡片；顶部额外收纳签到、存储、反馈、命令面板和更新日志。 */
export function WorkspaceAccountMenu({ showSpaceCredits = false, onOpenCommandPalette }: { showSpaceCredits?: boolean; onOpenCommandPalette?: () => void }) {
    const user = useUserStore((state) => state.user);
    const hydrated = useUserStore((state) => state.hydrated);
    const theme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);
    const feedbackEnabled = useUserFeedbackEnabled();
    const { pathname } = useLocation();
    const teamId = teamIdFromPath(pathname);
    const [menuOpen, setMenuOpen] = useState(false);
    const { t } = useTranslation();
    if (!hydrated) {
        return <span className="size-9 animate-pulse rounded-[var(--r-md)] bg-foreground/[.06]" aria-hidden />;
    }

    const handleOpenCommandPalette = () => {
        setMenuOpen(false);
        if (onOpenCommandPalette) {
            onOpenCommandPalette();
            return;
        }
        dispatchOpenCommandPalette();
    };

    return user ? (
        <>
            <Popover
                trigger="click"
                placement="bottomRight"
                align={{ overflow: { shiftX: true, shiftY: true } }}
                arrow={false}
                rootClassName="workspace-account-popover"
                open={menuOpen}
                onOpenChange={setMenuOpen}
                content={
                    <div className="workspace-topbar-account-menu">
                        <WorkspaceAccountCard
                            onNavigate={() => setMenuOpen(false)}
                            onWallet={() => {
                                setMenuOpen(false);
                                openWorkspaceWallet();
                            }}
                            onSpaceCredits={
                                showSpaceCredits
                                    ? () => {
                                          setMenuOpen(false);
                                          openSpaceDirectory();
                                      }
                                    : undefined
                            }
                        />

                        {!teamId ? (
                            <div className="app-user-workspace flex flex-col gap-2 px-2 pt-2" style={{ background: "transparent" }}>
                                <WorkspaceSidebarCheckin collapsed={false} />
                                <WorkspaceSidebarStorageMeter collapsed={false} />
                            </div>
                        ) : null}

                        <div className="workspace-topbar-account-section flex flex-col gap-1 border-t border-[var(--user-border)] pt-2">
                            <div className="flex h-8 w-full items-center justify-between gap-2 rounded px-2 text-[var(--fs-ui)] text-foreground/72">
                                <span>{t("shell.toggleTheme")}</span>
                                <AnimatedThemeToggler className="app-workspace-topbar-icon-button size-7 rounded-[var(--r-md)]" theme={theme} onThemeChange={setTheme} aria-label={t("shell.toggleTheme")} />
                            </div>

                            <div className="flex h-8 w-full items-center justify-between gap-2 rounded px-2 text-[var(--fs-ui)] text-foreground/72">
                                <span className="inline-flex items-center gap-2">
                                    <Languages className="size-3.5 opacity-80" aria-hidden />
                                    {t("language.label")}
                                </span>
                                <LanguageMenu className="size-7 rounded-[var(--r-md)]" />
                            </div>

                            {!teamId ? (
                                <button type="button" className="flex h-8 w-full items-center gap-2 rounded px-2 text-[var(--fs-ui)] text-foreground/72 hover:bg-surface-hover hover:text-foreground [&_svg]:size-3.5" onClick={handleOpenCommandPalette}>
                                    <Search aria-hidden />
                                    <span className="flex-1 text-left">{t("shell.palette.trigger", { defaultValue: "命令面板" })}</span>
                                    <Kbd className="text-[var(--fs-micro)]">⌘K</Kbd>
                                </button>
                            ) : null}

                            {feedbackEnabled ? (
                                <div className="flex h-8 w-full items-center justify-between gap-2 rounded px-2 text-[var(--fs-ui)] text-foreground/72">
                                    <span>{t("account.feedback.buttonTitle", { defaultValue: "意见反馈" })}</span>
                                    <TopbarFeedbackButton />
                                </div>
                            ) : null}

                            <AppChangelogButton
                                className="flex h-8 w-full items-center gap-2 rounded px-2 text-[var(--fs-ui)] text-foreground/72 hover:bg-surface-hover hover:text-foreground [&_svg]:size-3.5"
                                showLabel
                                showVersion
                                versionClassName="ml-auto text-[var(--fs-micro)] tabular-nums text-foreground/32"
                            />
                        </div>
                    </div>
                }
            >
                <button type="button" className="app-workspace-topbar-icon-button app-workspace-account-trigger" aria-label={t("shell.accountMenu")} title={user.displayName || user.username}>
                    <UserGroupAvatarRing>
                        <UserAvatar user={user} className="size-6" />
                    </UserGroupAvatarRing>
                </button>
            </Popover>
        </>
    ) : (
        <AuthLoginLink
            className="inline-flex h-[34px] items-center gap-1.5 rounded-[var(--r-md)] border border-[var(--border-semantic)] bg-[var(--surface-card)] px-2.5 text-[var(--fs-ui)] font-medium text-foreground/80 transition-colors hover:bg-[var(--surface-hover)] hover:text-foreground"
            aria-label={t("shell.login")}
            title={t("shell.login")}
        >
            <CircleUserRound className="size-4" />
            <span className="hidden sm:inline">{t("shell.guestShort")}</span>
        </AuthLoginLink>
    );
}
