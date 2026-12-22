/**
 * Caelum AI 内容执行器（经典脚本，由 service-worker 注入目标平台发布页）。
 * 负责：接收分块媒体流 -> 校验登录/验证码 -> 调度平台适配器填表 -> 上报状态。
 * 任何 DOM 变更异常都会被 catch 并回传 report(failed, errorMessage)，绝不挂死任务。
 */
(() => {
  if (globalThis.__CAELUM_EXECUTOR_LOADED__) return;
  globalThis.__CAELUM_EXECUTOR_LOADED__ = true;

  const DOM = globalThis.__CAELUM_DOM__;
  const STREAM_PORT_NAME = "caelum-media-stream";

  function base64ToUint8(b64) {
    const binary = atob(b64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function sendUpdate(jobId, payload) {
    return chrome.runtime.sendMessage({
      source: "caelum-content-executor",
      type: "JOB_EVENT",
      jobId,
      payload,
    });
  }

  function receiveMediaFileViaPort(jobId, mediaMeta) {
    if (!mediaMeta?.resourceId) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      const port = chrome.runtime.connect({ name: STREAM_PORT_NAME });
      const parts = [];
      let mimeType = mediaMeta.mimeType || "video/mp4";
      let fileName = mediaMeta.fileName || "caelum-media.mp4";
      let settled = false;

      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        try {
          port.disconnect();
        } catch {
          // ignore
        }
        if (err) reject(err);
        else resolve(value);
      };

      port.onDisconnect.addListener(() => {
        if (!settled) {
          finish(new Error("后台媒体传输连接意外中断"));
        }
      });

      port.onMessage.addListener((msg) => {
        if (!msg) return;
        if (msg.type === "STREAM_META") {
          mimeType = msg.mimeType || mimeType;
          fileName = msg.fileName || fileName;
          return;
        }
        if (msg.type === "STREAM_CHUNK" && msg.chunkB64) {
          parts.push(base64ToUint8(msg.chunkB64));
          return;
        }
        if (msg.type === "STREAM_DONE") {
          const blob = new Blob(parts, { type: mimeType });
          const file = new File([blob], fileName, { type: mimeType });
          finish(null, { file, mimeType, fileName, size: blob.size });
          return;
        }
        if (msg.type === "STREAM_ERROR") {
          finish(new Error(msg.error || "媒体流拉取失败"));
        }
      });

      port.postMessage({
        type: "START_MEDIA_STREAM",
        jobId,
        resourceId: mediaMeta.resourceId,
        mimeType,
        fileName,
      });
    });
  }

  function watchForPublishedUrl(adapter, jobId) {
    const start = Date.now();
    const maxWaitMs = 5 * 60 * 1000;
    const timer = setInterval(() => {
      if (Date.now() - start > maxWaitMs) {
        clearInterval(timer);
        return;
      }
      try {
        const res = adapter.detectPublishResult?.(document);
        if (res?.published) {
          clearInterval(timer);
          DOM.renderCaelumAssistBanner(document, {
            stage: "已发布",
            detail: res.publishedUrl ? `已检测到作品链接：${res.publishedUrl}` : "已检测到发布完成，正在回传状态…",
            tone: "accent",
          });
          void sendUpdate(jobId, {
            event: "report",
            status: "published",
            publishedUrl: res.publishedUrl || "",
            logs: ["检测到平台发布完成"],
          });
        }
      } catch {
        // ignore transient DOM reads
      }
    }, 2500);
  }

  async function executeJob(job) {
    const jobId = String(job?.jobId || job?.id || "").trim();
    const platform = String(job?.platform || "").trim().toLowerCase().replace(/-/g, "_");
    const adapter = globalThis.__CAELUM_ADAPTER_REGISTRY__?.get(platform);
    if (!adapter) {
      await sendUpdate(jobId, {
        event: "report",
        status: "failed",
        errorMessage: `不支持的发布平台适配器：${platform || "unknown"}`,
        logs: ["未找到对应平台适配器"],
      });
      return;
    }

    try {
      DOM.renderCaelumAssistBanner(document, {
        stage: "检查登录状态",
        detail: `正在校验 ${adapter.name} 发布页状态…`,
        tone: "accent",
      });

      const conn = adapter.checkConnection?.(document) || { loggedIn: true };
      if (conn.requiresCaptcha || !conn.loggedIn) {
        const reason = conn.reason || `请先在当前标签页完成 ${adapter.name} 登录或安全验证`;
        DOM.renderCaelumAssistBanner(document, {
          stage: conn.requiresCaptcha ? "等待安全验证" : "等待登录",
          detail: reason,
          tone: "warn",
        });
        await sendUpdate(jobId, {
          event: "ack",
          status: "awaiting_user_confirm",
          step: conn.requiresCaptcha ? "captcha_required" : "login_required",
          message: reason,
          notifyTitle: `${adapter.name}需要人工确认`,
          notifyBody: reason,
        });
        return;
      }

      let media = null;
      if (job.media?.resourceId) {
        DOM.renderCaelumAssistBanner(document, {
          stage: "拉取媒体",
          detail: "正在从 Caelum AI 分块读取媒体资源…",
          tone: "accent",
        });
        media = await receiveMediaFileViaPort(jobId, job.media);
      }

      DOM.renderCaelumAssistBanner(document, {
        stage: "正在填表",
        detail: `正在为 ${adapter.name} 填充标题、正文、话题与媒体…`,
        tone: "accent",
      });
      await sendUpdate(jobId, {
        event: "ack",
        status: "publishing",
        step: "filling_form",
        message: `正在填充 ${adapter.name} 发布表单`,
      });

      const result = await adapter.fillForm(document, job, media, {
        onUserSubmit: (note) => {
          DOM.renderCaelumAssistBanner(document, {
            stage: "等待平台确认",
            detail: note,
            tone: "accent",
          });
          void sendUpdate(jobId, {
            event: "ack",
            status: "publishing",
            step: "submitted_waiting_result",
            message: note,
          });
          watchForPublishedUrl(adapter, jobId);
        },
      });

      const confirmMsg =
        result?.message || `${adapter.name}内容已自动填充，请核对后手动点击发布按钮`;
      DOM.renderCaelumAssistBanner(document, {
        stage: "等待确认发布",
        detail: confirmMsg,
        tone: "warn",
      });
      await sendUpdate(jobId, {
        event: "ack",
        status: "awaiting_user_confirm",
        step: "ready_to_publish",
        message: confirmMsg,
        notifyTitle: `Caelum AI · ${adapter.name}待确认发布`,
        notifyBody: confirmMsg,
      });
      watchForPublishedUrl(adapter, jobId);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : "表单填充异常";
      DOM.renderCaelumAssistBanner(document, {
        stage: "填充失败",
        detail: errorMessage,
        tone: "error",
      });
      await sendUpdate(jobId, {
        event: "report",
        status: "failed",
        errorMessage,
        logs: [`${adapter.name}执行失败: ${errorMessage}`],
      });
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.source === "caelum-service-worker" && msg.type === "RUN_PUBLISH_JOB") {
      void executeJob(msg.job);
      sendResponse({ ok: true });
      return true;
    }
    return false;
  });
})();
