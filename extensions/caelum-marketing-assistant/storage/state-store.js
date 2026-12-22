const STORAGE_KEYS = {
  AUTH: "caelum_device_auth_v1",
  JOBS: "caelum_publish_jobs_v1",
};

const MAX_STORED_JOBS = 50;

/**
 * 读取本地设备配对凭据（仅保存限权 deviceToken，绝不保存主站 Cookie 或平台密码）。
 */
export async function getDeviceAuth() {
  const result = await chrome.storage.local.get(STORAGE_KEYS.AUTH);
  return result[STORAGE_KEYS.AUTH] || null;
}

export async function saveDeviceAuth(auth) {
  const record = {
    serverUrl: String(auth.serverUrl || "").trim(),
    deviceId: String(auth.deviceId || "").trim(),
    deviceToken: String(auth.deviceToken || "").trim(),
    expiresAt: auth.expiresAt || "",
    deviceName: String(auth.deviceName || "Caelum Browser").trim(),
    connectedAt: auth.connectedAt || new Date().toISOString(),
    lastSyncedAt: auth.lastSyncedAt || "",
    authExpired: false,
    authMessage: "",
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.AUTH]: record });
  return record;
}

export async function updateLastSyncedAt(isoTime = new Date().toISOString()) {
  const cur = await getDeviceAuth();
  if (!cur) return null;
  const next = { ...cur, lastSyncedAt: isoTime };
  await chrome.storage.local.set({ [STORAGE_KEYS.AUTH]: next });
  return next;
}

/**
 * 收到 401 时立即清空 deviceToken，保留提示状态以便 Popup 展示重新配对引导。
 */
export async function markDeviceAuthExpired(message) {
  const cur = await getDeviceAuth();
  const next = {
    serverUrl: cur?.serverUrl || "",
    deviceId: cur?.deviceId || "",
    deviceToken: "",
    expiresAt: "",
    deviceName: cur?.deviceName || "",
    connectedAt: cur?.connectedAt || "",
    lastSyncedAt: cur?.lastSyncedAt || "",
    authExpired: true,
    authMessage: String(message || "设备已解绑或登录过期，请重新配对"),
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.AUTH]: next });
  return next;
}

export async function clearDeviceAuth() {
  await chrome.storage.local.remove([STORAGE_KEYS.AUTH, STORAGE_KEYS.JOBS]);
}

export async function getStoredJobs() {
  const result = await chrome.storage.local.get(STORAGE_KEYS.JOBS);
  return Array.isArray(result[STORAGE_KEYS.JOBS]) ? result[STORAGE_KEYS.JOBS] : [];
}

export async function saveStoredJobs(jobs) {
  const trimmed = Array.isArray(jobs) ? jobs.slice(0, MAX_STORED_JOBS) : [];
  await chrome.storage.local.set({ [STORAGE_KEYS.JOBS]: trimmed });
}

export async function upsertStoredJob(jobPatch) {
  const list = await getStoredJobs();
  const jobId = String(jobPatch.jobId || jobPatch.id || "").trim();
  if (!jobId) return null;
  const idx = list.findIndex((item) => item.jobId === jobId);
  const now = new Date().toISOString();
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...jobPatch, jobId, updatedAtLocal: now };
  } else {
    list.unshift({ ...jobPatch, jobId, updatedAtLocal: now });
  }
  await saveStoredJobs(list);
  return idx >= 0 ? list[idx] : list[0];
}
