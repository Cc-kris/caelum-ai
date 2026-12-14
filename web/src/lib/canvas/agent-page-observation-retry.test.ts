import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error -- Node 原生 TypeScript 测试运行器需要保留扩展名。
import { PAGE_OBSERVATION_RETRY_DELAYS_MS, decidePageObservationRetry, pageObservationDropMessage, pageObservationRetryDelay, pageObservationRetryKey, pageObservationRetryable } from "./agent-page-observation-retry.ts";
test("network and transient failures are retried, terminal rejections are dropped", () => {
    assert.equal(pageObservationRetryable(new TypeError("Failed to fetch")), true);
    assert.equal(pageObservationRetryable({ status: 503, retryable: true }), true);
    assert.equal(pageObservationRetryable({ status: 429 }), true);
    assert.equal(pageObservationRetryable({ status: 408 }), true);
    assert.equal(pageObservationRetryable({ status: 400, retryable: false }), false);
    assert.equal(pageObservationRetryable({ status: 404 }), false);
    assert.equal(pageObservationRetryable({ status: 409 }), false);
});

test("an explicit retryable flag wins over the status code", () => {
    // 传输层把 502 包装成不可重试时必须尊重，否则会一直打同一台坏网关。
    assert.equal(pageObservationRetryable({ status: 502, retryable: false }), false);
});

test("backoff stays inside the default 20s observation window", () => {
    const total = PAGE_OBSERVATION_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0);
    assert.ok(total < 20_000, `total backoff ${total}ms must fit the default wait window`);
});

test("retry delays walk the table then stop", () => {
    assert.equal(pageObservationRetryDelay(1), PAGE_OBSERVATION_RETRY_DELAYS_MS[0]);
    assert.equal(pageObservationRetryDelay(PAGE_OBSERVATION_RETRY_DELAYS_MS.length), PAGE_OBSERVATION_RETRY_DELAYS_MS.at(-1));
    assert.equal(pageObservationRetryDelay(PAGE_OBSERVATION_RETRY_DELAYS_MS.length + 1), null);
    assert.equal(pageObservationRetryDelay(0), PAGE_OBSERVATION_RETRY_DELAYS_MS[0]);
});

test("decisions separate terminal rejections from an exhausted budget", () => {
    assert.deepEqual(decidePageObservationRetry(new TypeError("offline"), 1), { kind: "retry", delayMs: PAGE_OBSERVATION_RETRY_DELAYS_MS[0] });
    assert.deepEqual(decidePageObservationRetry({ status: 400, retryable: false }, 1), { kind: "drop", reason: "terminal" });
    assert.deepEqual(decidePageObservationRetry(new TypeError("offline"), PAGE_OBSERVATION_RETRY_DELAYS_MS.length + 1), { kind: "drop", reason: "exhausted" });
});

test("drop messages tell the two failure modes apart and retry has no message", () => {
    const terminal = decidePageObservationRetry({ status: 400, retryable: false }, 1);
    const exhausted = decidePageObservationRetry(new TypeError("offline"), 99);
    assert.match(pageObservationDropMessage(new Error("当前运行没有等待这条页面回执"), terminal), /未被接受：当前运行没有等待这条页面回执/);
    assert.match(pageObservationDropMessage(new TypeError("offline"), exhausted), /已停止重试/);
    assert.equal(pageObservationDropMessage(null, { kind: "retry", delayMs: 1 }), "");
});

test("queue keys dedupe one callId inside one run", () => {
    assert.equal(pageObservationRetryKey("run-1", "call-1"), "run-1:call-1");
    assert.notEqual(pageObservationRetryKey("run-1", "call-1"), pageObservationRetryKey("run-2", "call-1"));
});

test("offline failures keep polling without spending the retry budget", () => {
    const decision = decidePageObservationRetry(new TypeError("Failed to fetch"), PAGE_OBSERVATION_RETRY_DELAYS_MS.length + 1, true);
    assert.equal(decision.kind, "retry");
    assert.ok(decision.kind === "retry" && decision.offline);
    // 预算早就用尽也能继续等：断网期间的失败不代表后端拒绝。
    assert.equal(decidePageObservationRetry(new TypeError("offline"), 99, true).kind, "retry");
    // 但服务端明确拒绝时，离线标记不能把错误吃掉。
    assert.equal(decidePageObservationRetry({ status: 400 }, 1, true).kind, "drop");
});
