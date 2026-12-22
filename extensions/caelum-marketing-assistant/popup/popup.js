const versionEl = document.getElementById("ext-version");
const badgeEl = document.getElementById("conn-badge");
const badgeTextEl = document.getElementById("conn-badge-text");
const toastEl = document.getElementById("toast-bar");

const expiredAlertEl = document.getElementById("auth-expired-alert");
const expiredTextEl = document.getElementById("auth-expired-text");

const pairedSec = document.getElementById("paired-section");
const unpairedSec = document.getElementById("unpaired-section");

const metaServerUrlEl = document.getElementById("meta-server-url");
const metaDeviceIdEl = document.getElementById("meta-device-id");
const metaLastSyncEl = document.getElementById("meta-last-sync");
const metaActiveJobsEl = document.getElementById("meta-active-jobs");

const syncNowBtn = document.getElementById("sync-now-btn");
const openSidepanelBtn = document.getElementById("open-sidepanel-btn");
const disconnectBtn = document.getElementById("disconnect-btn");

const serverUrlInput = document.getElementById("server-url-input");
const pairCodeInput = document.getElementById("pair-code-input");
const deviceNameInput = document.getElementById("device-name-input");
const pairSubmitBtn = document.getElementById("pair-submit-btn");
const pairErrorEl = document.getElementById("pair-error");

let toastTimer = null;

function sendUI(type, payload = {}) {
  return chrome.runtime.sendMessage({
    source: "caelum-extension-ui",
    type,
    payload,
  });
}

function showToast(text, tone = "info", durationMs = 2800) {
  toastEl.textContent = text;
  toastEl.dataset.tone = tone;
  toastEl.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  if (durationMs > 0) {
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, durationMs);
  }
}

function formatTime(iso) {
  if (!iso) return "尚未同步";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "尚未同步";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function refreshState() {
  const res = await sendUI("UI_GET_STATE");
  if (!res?.ok) return;

  versionEl.textContent = `v${res.extensionVersion || "1.0.0"}`;
  const auth = res.auth;
  const jobs = Array.isArray(res.jobs) ? res.jobs : [];
  const activeCount = jobs.filter(
    (j) => !["published", "failed"].includes(j.status)
  ).length;

  if (auth?.hasToken && !auth.authExpired) {
    badgeEl.dataset.state = "connected";
    badgeTextEl.textContent = "已连接";
    expiredAlertEl.hidden = true;
    pairedSec.hidden = false;
    unpairedSec.hidden = true;

    metaServerUrlEl.textContent = auth.serverUrl || "--";
    metaServerUrlEl.title = auth.serverUrl || "";
    const shortId =
      auth.deviceId && auth.deviceId.length > 12
        ? `${auth.deviceId.slice(0, 8)}…`
        : auth.deviceId || "--";
    metaDeviceIdEl.textContent = shortId;
    metaDeviceIdEl.title = auth.deviceId || "";
    metaLastSyncEl.textContent = formatTime(auth.lastSyncedAt);
    metaActiveJobsEl.textContent = `${activeCount} 个`;
  } else if (auth?.authExpired) {
    badgeEl.dataset.state = "error";
    badgeTextEl.textContent = "授权过期";
    expiredAlertEl.hidden = false;
    expiredTextEl.textContent =
      auth.authMessage || "设备已解绑或登录过期，请重新配对";
    pairedSec.hidden = true;
    unpairedSec.hidden = false;
    if (auth.serverUrl && !serverUrlInput.value) {
      serverUrlInput.value = auth.serverUrl;
    }
  } else {
    badgeEl.dataset.state = "warn";
    badgeTextEl.textContent = "未配对";
    expiredAlertEl.hidden = true;
    pairedSec.hidden = true;
    unpairedSec.hidden = false;
  }
}

pairSubmitBtn.addEventListener("click", async () => {
  pairErrorEl.hidden = true;
  const serverUrl = serverUrlInput.value.trim();
  const code = pairCodeInput.value.trim().toUpperCase().replace(/[\s-]+/g, "");
  const deviceName = deviceNameInput.value.trim();

  if (!serverUrl) {
    pairErrorEl.textContent = "请输入 Caelum 站点 URL";
    pairErrorEl.hidden = false;
    return;
  }
  if (code.length !== 8) {
    pairErrorEl.textContent = "请输入 8 位一次性配对码";
    pairErrorEl.hidden = false;
    return;
  }

  pairSubmitBtn.disabled = true;
  pairSubmitBtn.textContent = "正在配对…";
  try {
    const res = await sendUI("UI_PAIR", { serverUrl, code, deviceName });
    if (!res?.ok) {
      pairErrorEl.textContent = res?.error || "配对失败，请核对站点地址与配对码";
      pairErrorEl.hidden = false;
      return;
    }
    pairCodeInput.value = "";
    showToast("设备配对成功", "ok");
    await refreshState();
  } finally {
    pairSubmitBtn.disabled = false;
    pairSubmitBtn.textContent = "配对连接";
  }
});

syncNowBtn.addEventListener("click", async () => {
  syncNowBtn.disabled = true;
  syncNowBtn.textContent = "同步中…";
  try {
    const res = await sendUI("UI_SYNC_NOW");
    if (res?.ok) {
      showToast(`同步完成（待处理 ${res.count || 0} 项）`, "ok");
    } else {
      showToast(res?.error || "同步失败", "err");
    }
    await refreshState();
  } finally {
    syncNowBtn.disabled = false;
    syncNowBtn.textContent = "手动同步";
  }
});

openSidepanelBtn.addEventListener("click", async () => {
  const win = await chrome.windows.getCurrent();
  if (win?.id && chrome.sidePanel?.open) {
    await chrome.sidePanel.open({ windowId: win.id });
    window.close();
  }
});

disconnectBtn.addEventListener("click", async () => {
  await sendUI("UI_DISCONNECT");
  showToast("已退出解绑并清除本地设备令牌", "info");
  await refreshState();
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "LOCAL_AUTH_CHANGED" || msg?.type === "LOCAL_JOBS_CHANGED") {
    void refreshState();
  }
});

void refreshState();
