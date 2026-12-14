// 页面回执补投策略：纯数据与判定，不碰网络、存储和界面。
//
// 背景：页面回执（POST /agent/runs/:id/page-observations）是后端从 waiting_user 里唤醒本轮的
// 唯一凭据，后端只等一小会儿（默认 20s，部署可用 CANVAS_PAGE_OBSERVATION_TIMEOUT_MS 调整）。
// 回执失败常见于断网、切网、浏览器休眠后连接被回收：此时页面操作其实已经做完了，
// 但结果没送到后端，后端会判超时失败。所以失败必须自己补投。
//
// 三个约定：
// 1) 只有「重发还有意义」的错误才重试。400/404/409 说明后端已经不认这条回执
//    （等待已结束、callId 不匹配、运行已终止），重发只会刷日志，直接放弃。
// 2) 退避总时长要留在默认等待窗口内：约 10s 内试完 5 次，才不会「补投成功但后端已超时」。
// 3) 后端按 callId 幂等（同一条回执重复提交返回成功），所以补投不需要去重协议。

/** 一轮补投的退避间隔（毫秒）。累计约 10.3s，留在默认 20s 等待窗口内。 */
export const PAGE_OBSERVATION_RETRY_DELAYS_MS = [400, 1_200, 2_800, 5_600] as const;

/** 断线时轮询重连的间隔：事件流自己 5 次失败就放弃，靠这个兜底把订阅重新拉起来。 */
export const PAGE_OBSERVATION_RECONNECT_MS = 10_000;

/**
 * 浏览器明确处于离线状态时的复查间隔。
 * 离线期间的失败不能算进退避预算：否则断网 10 秒就会把回执丢掉，
 * 而这段窗口恰恰是「操作已经做完、结果还没送出去」最需要保住的场景。
 */
export const PAGE_OBSERVATION_OFFLINE_RETRY_MS = 2_000;

/** 可重试的错误形状：ApiError 有 status/retryable，其余（断网、超时中止）按网络错误处理。 */
type RetryableErrorShape = { status?: unknown; retryable?: unknown };

/**
 * 是否值得重发这条回执。
 * 没有 status 的错误（fetch 失败、超时、离线）按可重试处理；
 * 明确的服务端拒绝（4xx 非 408/425/429）不再重发。
 */
export function pageObservationRetryable(error: unknown): boolean {
    if (!error || typeof error !== "object") return true;
    const { status, retryable } = error as RetryableErrorShape;
    if (typeof retryable === "boolean") return retryable;
    if (typeof status !== "number") return true;
    return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

/**
 * 第 attempt 次重发前的等待时长（attempt 从 1 开始）。
 * 超出退避表返回 null，表示本轮补投到此为止。
 */
export function pageObservationRetryDelay(attempt: number): number | null {
    if (!Number.isFinite(attempt) || attempt < 1) return PAGE_OBSERVATION_RETRY_DELAYS_MS[0];
    const index = Math.floor(attempt) - 1;
    if (index >= PAGE_OBSERVATION_RETRY_DELAYS_MS.length) return null;
    return PAGE_OBSERVATION_RETRY_DELAYS_MS[index];
}

/** 补投队列的键：一条运行里同一个 callId 只保留最新一份回执。 */
export function pageObservationRetryKey(runId: string, callId: string): string {
    return `${runId}:${callId}`;
}

export type PageObservationRetryDecision = { kind: "retry"; delayMs: number; offline?: true } | { kind: "drop"; reason: "terminal" | "exhausted" };

/**
 * 一次补投失败之后该怎么办。
 * attempt 传已经用掉的次数（第一次失败传 1）。
 * offline 传浏览器是否明确离线：离线失败是「还没送出去」，不该消耗退避预算。
 */
export function decidePageObservationRetry(error: unknown, attempt: number, offline = false): PageObservationRetryDecision {
    if (!pageObservationRetryable(error)) return { kind: "drop", reason: "terminal" };
    if (offline) return { kind: "retry", delayMs: PAGE_OBSERVATION_OFFLINE_RETRY_MS, offline: true };
    const delayMs = pageObservationRetryDelay(attempt);
    if (delayMs === null) return { kind: "drop", reason: "exhausted" };
    return { kind: "retry", delayMs };
}

/** 用户能看懂的放弃原因：终态拒绝和次数用尽要分开说，否则会去查错方向。 */
export function pageObservationDropMessage(error: unknown, decision: PageObservationRetryDecision): string {
    if (decision.kind === "retry") return "";
    if (decision.reason === "terminal") {
        const message = error instanceof Error ? error.message : "";
        return message ? `页面结果未被接受：${message}` : "页面结果未被接受，本轮已不再等待这条回执";
    }
    return "页面结果回传失败，已停止重试，请重新读取当前页面";
}
