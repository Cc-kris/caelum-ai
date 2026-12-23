import { Drawer, type DrawerProps } from "antd";
import type { CSSProperties } from "react";

// 用途：产品侧栏壳。消费 token 由内容自己负责。默认 destroyOnHidden，可选 flush 去内边距。
export type AppDrawerProps = DrawerProps & {
    flush?: boolean;
};

function mergeDrawerMaskConfig(mask: DrawerProps["mask"], maskClosable: boolean | undefined): DrawerProps["mask"] {
    if (maskClosable === undefined) return mask;
    if (typeof mask === "boolean") {
        if (!mask) return false;
        return { enabled: true, closable: maskClosable };
    }
    return { ...mask, closable: mask?.closable ?? maskClosable };
}

export function AppDrawer({ flush = false, destroyOnHidden, destroyOnClose, width, size, mask, maskClosable, styles, className, rootClassName, ...props }: AppDrawerProps) {
    const mergeResolvedStyles = (resolved: unknown) => {
        const base = resolved && typeof resolved === "object" ? (resolved as Record<string, unknown>) : {};
        if (!flush) return base;
        const body = base.body && typeof base.body === "object" ? (base.body as CSSProperties) : {};
        return { ...base, body: { ...body, padding: 0 } };
    };
    const mergedStyles = typeof styles === "function" ? (info: { props: DrawerProps }) => mergeResolvedStyles(styles(info)) : mergeResolvedStyles(styles);
    const resolvedDestroyOnHidden = destroyOnHidden ?? destroyOnClose ?? true;
    const resolvedSize = size ?? width;
    const resolvedMask = mergeDrawerMaskConfig(mask, maskClosable);

    return <Drawer destroyOnHidden={resolvedDestroyOnHidden} size={resolvedSize} mask={resolvedMask} className={className} rootClassName={rootClassName} {...props} styles={mergedStyles as DrawerProps["styles"]} />;
}
