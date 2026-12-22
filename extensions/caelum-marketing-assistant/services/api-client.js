import {
  AUTH_EXPIRED_MESSAGE,
  EXTENSION_VERSION,
  MEDIA_CHUNK_BYTES,
  normalizePairingCode,
  normalizeServerUrl,
} from "../shared/constants.js";
import { getDeviceAuth, markDeviceAuthExpired } from "../storage/state-store.js";

export class UnauthorizedError extends Error {
  constructor(message = AUTH_EXPIRED_MESSAGE) {
    super(message);
    this.name = "UnauthorizedError";
    this.status = 401;
  }
}

export class ConflictError extends Error {
  constructor(message = "作业已被其他设备认领或状态已变更") {
    super(message);
    this.name = "ConflictError";
    this.status = 409;
  }
}

let unauthorizedListener = null;

export function setUnauthorizedHandler(fn) {
  unauthorizedListener = typeof fn === "function" ? fn : null;
}

async function handleUnauthorized(message = AUTH_EXPIRED_MESSAGE) {
  await markDeviceAuthExpired(message);
  if (unauthorizedListener) {
    try {
      await unauthorizedListener(message);
    } catch {
      // ignore listener errors
    }
  }
  throw new UnauthorizedError(message);
}

async function parseApiEnvelope(response) {
  if (response.status === 401) {
    await handleUnauthorized(AUTH_EXPIRED_MESSAGE);
  }
  const body = await response.json().catch(() => null);
  if (body && body.code === 401) {
    await handleUnauthorized(body.msg || AUTH_EXPIRED_MESSAGE);
  }
  if (response.status === 409) {
    throw new ConflictError(body?.msg || "作业已被认领或状态已变更");
  }
  if (!response.ok || !body || body.code !== 0) {
    const errMsg = body?.msg || `请求失败 (HTTP ${response.status})`;
    throw new Error(errMsg);
  }
  return body.data;
}

function detectBrowserInfo() {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/Edg\//i.test(ua)) return "Microsoft Edge";
  if (/Chrome\//i.test(ua)) return "Google Chrome";
  if (/Firefox\//i.test(ua)) return "Mozilla Firefox";
  return "Chromium Browser";
}

/**
 * 调用 POST /api/marketing/device/pair 完成 8 位一次性配对码绑定。
 * 绝不记录 pairingCode 或返回中的 deviceToken 明文。
 */
export async function pairDevice({ serverUrl, code, deviceName, browserInfo }) {
  const safeServerUrl = normalizeServerUrl(serverUrl);
  const cleanCode = normalizePairingCode(code);
  if (cleanCode.length !== 8) {
    throw new Error("请输入 8 位大写字母/数字配对码");
  }
  const response = await fetch(`${safeServerUrl}/api/marketing/device/pair`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Caelum-Extension-Version": EXTENSION_VERSION,
    },
    body: JSON.stringify({
      code: cleanCode,
      deviceName: String(deviceName || "Caelum Marketing Browser").trim(),
      browserInfo: String(browserInfo || detectBrowserInfo()).trim(),
      extensionVersion: EXTENSION_VERSION,
    }),
  });
  const data = await parseApiEnvelope(response);
  if (!data?.deviceId || !data?.deviceToken) {
    throw new Error("服务端配对响应缺少设备凭据");
  }
  return {
    serverUrl: safeServerUrl,
    deviceId: String(data.deviceId),
    deviceToken: String(data.deviceToken),
    expiresAt: data.expiresAt || "",
    deviceName: String(deviceName || "Caelum Marketing Browser").trim(),
    connectedAt: new Date().toISOString(),
  };
}

async function authedJsonRequest(path, { method = "GET", body, signal } = {}) {
  const auth = await getDeviceAuth();
  if (!auth || !auth.deviceToken || auth.authExpired) {
    throw new UnauthorizedError(auth?.authMessage || AUTH_EXPIRED_MESSAGE);
  }
  const safeServerUrl = normalizeServerUrl(auth.serverUrl);
  const headers = {
    Authorization: `Bearer ${auth.deviceToken}`,
    Accept: "application/json",
    "X-Caelum-Extension-Version": EXTENSION_VERSION,
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch(`${safeServerUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
    cache: "no-store",
  });
  return parseApiEnvelope(response);
}

export async function pollJobs() {
  const data = await authedJsonRequest("/api/marketing/device/jobs/poll", {
    method: "GET",
  });
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.jobs)) return data.jobs;
  return [];
}

export async function claimJob(jobId) {
  try {
    const data = await authedJsonRequest(
      `/api/marketing/device/jobs/${encodeURIComponent(jobId)}/claim`,
      { method: "POST" }
    );
    return { claimed: true, conflict: false, job: data?.job || data || null };
  } catch (err) {
    if (err instanceof ConflictError) {
      return { claimed: false, conflict: true, job: null };
    }
    throw err;
  }
}

export async function ackJob(jobId, { status, step, message }) {
  return authedJsonRequest(
    `/api/marketing/device/jobs/${encodeURIComponent(jobId)}/ack`,
    {
      method: "POST",
      body: {
        status,
        step: String(step || ""),
        message: String(message || ""),
      },
    }
  );
}

export async function reportJob(jobId, { status, publishedUrl, errorMessage, logs }) {
  const payload = { status };
  if (publishedUrl) payload.publishedUrl = String(publishedUrl);
  if (errorMessage) payload.errorMessage = String(errorMessage);
  if (Array.isArray(logs) && logs.length > 0) payload.logs = logs;
  return authedJsonRequest(
    `/api/marketing/device/jobs/${encodeURIComponent(jobId)}/report`,
    {
      method: "POST",
      body: payload,
    }
  );
}

function parseContentRangeTotal(contentRange) {
  if (!contentRange) return 0;
  const match = String(contentRange).match(/bytes\s+\d+-\d+\/(\d+)/i);
  return match ? Number.parseInt(match[1], 10) || 0 : 0;
}

/**
 * 通过 HTTP Range 分块拉取作业绑定的媒体资源并组装为 Blob。
 * 兼容 206 Partial Content（大视频分块读取）及 200 OK 单次流式回退。
 */
export async function fetchMediaBlob(resourceId, { mimeType, onProgress, signal } = {}) {
  const auth = await getDeviceAuth();
  if (!auth || !auth.deviceToken || auth.authExpired) {
    throw new UnauthorizedError(auth?.authMessage || AUTH_EXPIRED_MESSAGE);
  }
  const safeServerUrl = normalizeServerUrl(auth.serverUrl);
  const url = `${safeServerUrl}/api/marketing/device/media/${encodeURIComponent(resourceId)}`;
  const baseHeaders = {
    Authorization: `Bearer ${auth.deviceToken}`,
    "X-Caelum-Extension-Version": EXTENSION_VERSION,
  };

  const chunks = [];
  let offset = 0;
  let totalBytes = 0;
  let resolvedMime = mimeType || "application/octet-stream";

  while (true) {
    const end = offset + MEDIA_CHUNK_BYTES - 1;
    const response = await fetch(url, {
      method: "GET",
      headers: {
        ...baseHeaders,
        Range: `bytes=${offset}-${end}`,
      },
      cache: "no-store",
      signal,
    });

    if (response.status === 401) {
      await handleUnauthorized(AUTH_EXPIRED_MESSAGE);
    }
    if (response.status === 403) {
      throw new Error("当前设备无权访问该媒体资源（未绑定活跃发布作业）");
    }
    if (response.status === 416) {
      break;
    }
    if (!response.ok) {
      throw new Error(`拉取媒体资源失败 (HTTP ${response.status})`);
    }

    const ct = response.headers.get("Content-Type");
    if (ct && !ct.includes("application/json")) {
      resolvedMime = ct.split(";")[0].trim() || resolvedMime;
    }

    if (response.status === 200) {
      // 服务端直接返回完整 200 流，按 ReadableStream 逐块读取并结束
      const expected = Number(response.headers.get("Content-Length")) || 0;
      if (response.body) {
        const reader = response.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            chunks.push(value);
            offset += value.byteLength;
            onProgress?.(offset, expected || offset);
          }
        }
      } else {
        const buf = new Uint8Array(await response.arrayBuffer());
        chunks.push(buf);
        offset += buf.byteLength;
        onProgress?.(offset, expected || offset);
      }
      totalBytes = expected || offset;
      break;
    }

    // 206 Partial Content 分块追加
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength === 0) break;
    chunks.push(buf);
    offset += buf.byteLength;
    const rangeTotal = parseContentRangeTotal(response.headers.get("Content-Range"));
    if (rangeTotal > 0) totalBytes = rangeTotal;
    onProgress?.(offset, totalBytes || offset);

    if (totalBytes > 0 && offset >= totalBytes) {
      break;
    }
    if (buf.byteLength < MEDIA_CHUNK_BYTES && totalBytes === 0) {
      break;
    }
  }

  return {
    blob: new Blob(chunks, { type: resolvedMime }),
    mimeType: resolvedMime,
    size: offset,
  };
}
