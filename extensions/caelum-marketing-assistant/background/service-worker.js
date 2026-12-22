import {
  ALARM_POLL_JOBS,
  AUTH_EXPIRED_MESSAGE,
  EXTENSION_VERSION,
  POLL_INTERVAL_MINUTES,
  STREAM_PORT_CHUNK_BYTES,
  STREAM_PORT_NAME,
  getPlatformConfig,
} from "../shared/constants.js";
import {
  UnauthorizedError,
  ackJob,
  claimJob,
  fetchMediaBlob,
  pairDevice,
  pollJobs,
  reportJob,
  setUnauthorizedHandler,
} from "../services/api-client.js";
import {
  clearDeviceAuth,
  getDeviceAuth,
  getStoredJobs,
  saveDeviceAuth,
  updateLastSyncedAt,
  upsertStoredJob,
} from "../storage/state-store.js";

const inFlightJobIds = new Set();
const activeStreamControllers = new Map();

function broadcast(type, extra = {}) {
  chrome.runtime.sendMessage({ type, ...extra }).catch(() => undefined);
}

function showNotification(id, title, message) {
  try {
    chrome.notifications.create(id, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("assets/icon-128.png"),
      title,
      message,
      priority: 1,
    });
  } catch {
    // ignore notification errors in restricted contexts
  }
}

async function ensurePollingAlarm() {
  const auth = await getDeviceAuth();
  if (!auth?.deviceToken || auth.authExpired) {
    await chrome.alarms.clear(ALARM_POLL_JOBS);
    return;
  }
  await chrome.alarms.create(ALARM_POLL_JOBS, {
    periodInMinutes: POLL_INTERVAL_MINUTES,
  });
}

async function stopPollingAlarm() {
  await chrome.alarms.clear(ALARM_POLL_JOBS);
}

setUnauthorizedHandler(async (message) => {
  await stopPollingAlarm();
  broadcast("LOCAL_AUTH_CHANGED", { authExpired: true, authMessage: message });
  showNotification(
    `caelum_auth_expired_${Date.now()}`,
    "Caelum Marketing Assistant",
    message || AUTH_EXPIRED_MESSAGE
  );
});

function uint8ToBase64(bytes) {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== STREAM_PORT_NAME) return;
  let currentJobId = "";
  port.onDisconnect.addListener(() => {
    if (currentJobId && activeStreamControllers.has(currentJobId)) {
      activeStreamControllers.get(currentJobId).abort();
      activeStreamControllers.delete(currentJobId);
    }
  });

  port.onMessage.addListener(async (msg) => {
    if (!msg || msg.type !== "START_MEDIA_STREAM") return;
    currentJobId = String(msg.jobId || "");
    const resourceId = String(msg.resourceId || "");
    if (!resourceId) {
      port.postMessage({ type: "STREAM_ERROR", error: "缺少媒体资源 ID" });
      return;
    }

    const controller = new AbortController();
    activeStreamControllers.set(currentJobId, controller);
    try {
      const { blob, mimeType, size } = await fetchMediaBlob(resourceId, {
        mimeType: msg.mimeType,
        signal: controller.signal,
        onProgress: (loaded, total) => {
          if (currentJobId) {
            const pct = total > 0 ? Math.min(80, Math.round((loaded / total) * 80)) : 30;
            void upsertStoredJob({
              jobId: currentJobId,
              progress: pct,
              detail: `正在下载媒体 (${Math.round(loaded / 1024 / 1024 * 10) / 10} MB)`,
            });
          }
        },
      });
      port.postMessage({
        type: "STREAM_META",
        mimeType,
        fileName: msg.fileName || "caelum-media.mp4",
        totalBytes: size,
      });

      const allBytes = new Uint8Array(await blob.arrayBuffer());
      for (let offset = 0; offset < allBytes.length; offset += STREAM_PORT_CHUNK_BYTES) {
        if (controller.signal.aborted) break;
        const slice = allBytes.subarray(offset, offset + STREAM_PORT_CHUNK_BYTES);
        port.postMessage({
          type: "STREAM_CHUNK",
          chunkB64: uint8ToBase64(slice),
        });
      }
      if (!controller.signal.aborted) {
        port.postMessage({ type: "STREAM_DONE", totalBytes: size });
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        port.postMessage({
          type: "STREAM_ERROR",
          error: err instanceof Error ? err.message : "下载媒体失败",
        });
      }
    } finally {
      activeStreamControllers.delete(currentJobId);
    }
  });
});

function waitForTabComplete(tabId, timeoutMs = 25000) {
  return new Promise((resolve) => {
    const deadline = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    }, timeoutMs);
    function onUpdated(updatedId, changeInfo) {
      if (updatedId === tabId && changeInfo.status === "complete") {
        clearTimeout(deadline);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

function normalizeJobRecord(rawJob) {
  const jobId = String(rawJob.id || rawJob.jobId || "").trim();
  const platform = String(rawJob.platform || "").trim().toLowerCase().replace(/-/g, "_");
  const mediaResourceId =
    rawJob.mediaResourceId ||
    rawJob.media?.resourceId ||
    rawJob.asset?.resourceId ||
    rawJob.videoResourceId ||
    "";
  return {
    jobId,
    platform,
    title: String(rawJob.title || rawJob.payload?.title || ""),
    content: String(rawJob.content || rawJob.description || rawJob.payload?.content || rawJob.payload?.description || ""),
    hashtags: Array.isArray(rawJob.hashtags)
      ? rawJob.hashtags
      : Array.isArray(rawJob.payload?.hashtags)
      ? rawJob.payload.hashtags
      : [],
    media: mediaResourceId
      ? {
          resourceId: String(mediaResourceId),
          mimeType: String(rawJob.media?.mimeType || rawJob.mediaMimeType || "video/mp4"),
          fileName: String(rawJob.media?.fileName || rawJob.mediaFileName || `caelum-${jobId}.mp4`),
        }
      : null,
  };
}

async function dispatchClaimedJob(rawJob) {
  const job = normalizeJobRecord(rawJob);
  if (!job.jobId || inFlightJobIds.has(job.jobId)) return;
  inFlightJobIds.add(job.jobId);

  const platformCfg = getPlatformConfig(job.platform);
  if (!platformCfg) {
    const errMsg = `暂不支持的平台：${job.platform || "unknown"}`;
    await upsertStoredJob({
      jobId: job.jobId,
      platform: job.platform,
      title: job.title,
      status: "failed",
      progress: 0,
      errorMessage: errMsg,
      detail: errMsg,
    });
    await reportJob(job.jobId, {
      status: "failed",
      errorMessage: errMsg,
      logs: [errMsg],
    }).catch(() => undefined);
    broadcast("LOCAL_JOBS_CHANGED");
    inFlightJobIds.delete(job.jobId);
    return;
  }

  try {
    const claimRes = await claimJob(job.jobId);
    if (!claimRes.claimed) {
      return;
    }
    const mergedJob = claimRes.job ? normalizeJobRecord({ ...rawJob, ...claimRes.job }) : job;

    await upsertStoredJob({
      jobId: mergedJob.jobId,
      platform: mergedJob.platform,
      platformName: platformCfg.name,
      title: mergedJob.title || `${platformCfg.name}发布任务`,
      publishUrl: platformCfg.publishUrl,
      status: "publishing",
      progress: 15,
      detail: `正在打开${platformCfg.name}发布页面…`,
      errorMessage: "",
    });
    broadcast("LOCAL_JOBS_CHANGED");

    await ackJob(mergedJob.jobId, {
      status: "publishing",
      step: "opening_tab",
      message: `已认领作业，正在打开 ${platformCfg.name} 发布页`,
    }).catch((err) => {
      if (err instanceof UnauthorizedError) throw err;
    });

    const tab = await chrome.tabs.create({ url: platformCfg.publishUrl, active: true });
    await upsertStoredJob({ jobId: mergedJob.jobId, tabId: tab.id });
    await waitForTabComplete(tab.id, 25000);

    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: [
        "shared/dom-helpers.js",
        platformCfg.adapterFile,
        "content/adapters/registry.js",
        "content/executor.js",
      ],
    });

    await chrome.tabs.sendMessage(tab.id, {
      source: "caelum-service-worker",
      type: "RUN_PUBLISH_JOB",
      job: mergedJob,
    });
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return;
    }
    const errMsg = err instanceof Error ? err.message : "派发发布作业失败";
    await upsertStoredJob({
      jobId: job.jobId,
      platform: job.platform,
      platformName: platformCfg.name,
      title: job.title,
      status: "failed",
      progress: 0,
      errorMessage: errMsg,
      detail: errMsg,
    });
    await reportJob(job.jobId, {
      status: "failed",
      errorMessage: errMsg,
      logs: [`service-worker 异常: ${errMsg}`],
    }).catch(() => undefined);
    broadcast("LOCAL_JOBS_CHANGED");
  } finally {
    inFlightJobIds.delete(job.jobId);
  }
}

let pollingInProgress = false;

async function syncPendingJobs() {
  if (pollingInProgress) return { ok: true, skipped: true };
  pollingInProgress = true;
  try {
    const auth = await getDeviceAuth();
    if (!auth?.deviceToken || auth.authExpired) {
      await stopPollingAlarm();
      return { ok: false, error: auth?.authMessage || AUTH_EXPIRED_MESSAGE };
    }
    const jobs = await pollJobs();
    await updateLastSyncedAt();
    broadcast("LOCAL_AUTH_CHANGED");
    let dispatched = 0;
    for (const job of jobs) {
      const id = String(job?.id || job?.jobId || "").trim();
      if (!id) continue;
      if (job.status && job.status !== "pending") continue;
      await dispatchClaimedJob(job);
      dispatched += 1;
    }
    broadcast("LOCAL_JOBS_CHANGED");
    return { ok: true, count: jobs.length, dispatched };
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return { ok: false, error: err.message, unauthorized: true };
    }
    return { ok: false, error: err instanceof Error ? err.message : "同步任务失败" };
  } finally {
    pollingInProgress = false;
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void ensurePollingAlarm();
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => undefined);
  }
});

chrome.runtime.onStartup.addListener(() => {
  void ensurePollingAlarm();
  void syncPendingJobs();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_POLL_JOBS) {
    void syncPendingJobs();
  }
});

chrome.notifications.onClicked.addListener(async (notifId) => {
  if (!notifId.startsWith("caelum_job_")) return;
  const jobId = notifId.slice("caelum_job_".length).split(":")[0];
  const jobs = await getStoredJobs();
  const matched = jobs.find((j) => j.jobId === jobId);
  if (matched?.tabId) {
    chrome.tabs.update(matched.tabId, { active: true }).catch(() => undefined);
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;

  if (msg.source === "caelum-content-executor" && msg.type === "JOB_EVENT") {
    void (async () => {
      const jobId = String(msg.jobId || "").trim();
      const payload = msg.payload || {};
      if (!jobId) {
        sendResponse({ ok: false });
        return;
      }
      try {
        if (payload.event === "ack") {
          await ackJob(jobId, {
            status: payload.status || "publishing",
            step: payload.step || "",
            message: payload.message || "",
          });
          await upsertStoredJob({
            jobId,
            status: payload.status || "publishing",
            progress: payload.status === "awaiting_user_confirm" ? 90 : 50,
            detail: payload.message || "",
          });
          if (payload.status === "awaiting_user_confirm") {
            showNotification(
              `caelum_job_${jobId}:${Date.now()}`,
              payload.notifyTitle || "Caelum AI · 待人工确认发布",
              payload.notifyBody || payload.message || "内容已填充，请前往发布页确认"
            );
          }
        } else if (payload.event === "report") {
          await reportJob(jobId, {
            status: payload.status || "failed",
            publishedUrl: payload.publishedUrl || "",
            errorMessage: payload.errorMessage || "",
            logs: payload.logs || [],
          });
          await upsertStoredJob({
            jobId,
            status: payload.status || "failed",
            progress: payload.status === "published" ? 100 : 0,
            publishedUrl: payload.publishedUrl || "",
            errorMessage: payload.errorMessage || "",
            detail: payload.status === "published" ? "已发布并回传结果" : payload.errorMessage || "执行失败",
          });
          if (payload.status === "failed") {
            showNotification(
              `caelum_job_${jobId}:${Date.now()}`,
              "Caelum AI · 发布任务失败",
              payload.errorMessage || "表单填充异常，请查看侧边栏"
            );
          }
        }
        broadcast("LOCAL_JOBS_CHANGED");
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : "状态上报失败" });
      }
    })();
    return true;
  }

  if (msg.source === "caelum-extension-ui") {
    if (msg.type === "UI_GET_STATE") {
      void (async () => {
        const [auth, jobs] = await Promise.all([getDeviceAuth(), getStoredJobs()]);
        const safeAuth = auth
          ? {
              serverUrl: auth.serverUrl,
              deviceId: auth.deviceId,
              deviceName: auth.deviceName,
              expiresAt: auth.expiresAt,
              connectedAt: auth.connectedAt,
              lastSyncedAt: auth.lastSyncedAt,
              hasToken: Boolean(auth.deviceToken),
              authExpired: Boolean(auth.authExpired),
              authMessage: auth.authMessage || "",
            }
          : null;
        sendResponse({
          ok: true,
          extensionVersion: EXTENSION_VERSION,
          auth: safeAuth,
          jobs,
        });
      })();
      return true;
    }

    if (msg.type === "UI_PAIR") {
      void (async () => {
        try {
          const auth = await pairDevice({
            serverUrl: msg.payload?.serverUrl,
            code: msg.payload?.code,
            deviceName: msg.payload?.deviceName,
          });
          await saveDeviceAuth(auth);
          await ensurePollingAlarm();
          broadcast("LOCAL_AUTH_CHANGED");
          void syncPendingJobs();
          sendResponse({
            ok: true,
            deviceId: auth.deviceId,
            serverUrl: auth.serverUrl,
          });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : "配对失败" });
        }
      })();
      return true;
    }

    if (msg.type === "UI_SYNC_NOW") {
      void syncPendingJobs().then((res) => sendResponse(res));
      return true;
    }

    if (msg.type === "UI_DISCONNECT") {
      void (async () => {
        await stopPollingAlarm();
        await clearDeviceAuth();
        broadcast("LOCAL_AUTH_CHANGED");
        broadcast("LOCAL_JOBS_CHANGED");
        sendResponse({ ok: true });
      })();
      return true;
    }

    if (msg.type === "UI_FOCUS_TAB") {
      void (async () => {
        const tabId = msg.payload?.tabId;
        const fallbackUrl = msg.payload?.fallbackUrl;
        if (typeof tabId === "number") {
          try {
            await chrome.tabs.update(tabId, { active: true });
            sendResponse({ ok: true });
            return;
          } catch {
            // fallback to creating tab
          }
        }
        if (fallbackUrl && /^https:\/\//i.test(fallbackUrl)) {
          await chrome.tabs.create({ url: fallbackUrl, active: true });
        }
        sendResponse({ ok: true });
      })();
      return true;
    }

    if (msg.type === "UI_REPORT_MANUAL") {
      void (async () => {
        const jobId = String(msg.payload?.jobId || "").trim();
        const status = msg.payload?.status === "published" ? "published" : "failed";
        const publishedUrl = String(msg.payload?.publishedUrl || "").trim();
        const errorMessage = String(msg.payload?.errorMessage || "").trim();
        try {
          await reportJob(jobId, {
            status,
            publishedUrl: status === "published" ? publishedUrl : "",
            errorMessage: status === "failed" ? errorMessage || "用户手动标记失败" : "",
            logs: [status === "published" ? "用户手动确认已发布" : "用户手动标记失败"],
          });
          await upsertStoredJob({
            jobId,
            status,
            progress: status === "published" ? 100 : 0,
            publishedUrl,
            errorMessage: status === "failed" ? errorMessage || "用户手动标记失败" : "",
            detail: status === "published" ? "已手动确认发布" : "已手动标记失败",
          });
          broadcast("LOCAL_JOBS_CHANGED");
          sendResponse({ ok: true });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : "上报失败" });
        }
      })();
      return true;
    }
  }

  return false;
});
