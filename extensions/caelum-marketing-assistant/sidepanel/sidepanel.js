const statusEl = document.getElementById("sp-status");
const alertEl = document.getElementById("sp-alert");
const listEl = document.getElementById("sp-job-list");
const syncBtn = document.getElementById("sp-sync-btn");

function sendUI(type, payload = {}) {
  return chrome.runtime.sendMessage({
    source: "caelum-extension-ui",
    type,
    payload,
  });
}

function statusMeta(status) {
  switch (status) {
    case "publishing":
      return { label: "执行中", tone: "accent" };
    case "awaiting_user_confirm":
      return { label: "待确认发布", tone: "warn" };
    case "published":
      return { label: "已发布", tone: "ok" };
    case "failed":
      return { label: "失败", tone: "danger" };
    default:
      return { label: "待处理", tone: "neutral" };
  }
}

async function render() {
  const res = await sendUI("UI_GET_STATE");
  if (!res?.ok) return;

  const auth = res.auth;
  if (auth?.hasToken && !auth.authExpired) {
    statusEl.textContent = `已连接 · ${auth.serverUrl} · v${res.extensionVersion}`;
    alertEl.hidden = true;
  } else if (auth?.authExpired) {
    statusEl.textContent = `授权过期 · v${res.extensionVersion}`;
    alertEl.textContent = auth.authMessage || "设备已解绑或登录过期，请重新配对";
    alertEl.hidden = false;
  } else {
    statusEl.textContent = `未配对 · 请点击扩展图标绑定`;
    alertEl.hidden = true;
  }

  const jobs = Array.isArray(res.jobs) ? res.jobs : [];
  if (!jobs.length) {
    listEl.innerHTML =
      '<div class="sp-empty">暂无发布作业，请在 Caelum AI 营销工作台下发任务。</div>';
    return;
  }

  listEl.innerHTML = "";
  for (const job of jobs) {
    const meta = statusMeta(job.status);
    const card = document.createElement("article");
    card.className = "job-card";

    const top = document.createElement("div");
    top.className = "job-top";
    const title = document.createElement("div");
    title.className = "job-title";
    title.textContent = `${job.platformName || job.platform} · ${job.title || "发布作业"}`;
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.dataset.tone = meta.tone;
    tag.textContent = meta.label;
    top.append(title, tag);
    card.appendChild(top);

    const track = document.createElement("div");
    track.className = "prog-track";
    const fill = document.createElement("div");
    fill.className = "prog-fill";
    fill.style.width = `${Math.max(4, Math.min(100, Number(job.progress) || 0))}%`;
    track.appendChild(fill);
    card.appendChild(track);

    if (job.detail) {
      const detail = document.createElement("div");
      detail.className = "job-detail";
      detail.textContent = job.detail;
      card.appendChild(detail);
    }

    if (job.errorMessage) {
      const err = document.createElement("div");
      err.className = "job-error";
      err.textContent = job.errorMessage;
      card.appendChild(err);
    }

    const actions = document.createElement("div");
    actions.className = "job-actions";

    const focusBtn = document.createElement("button");
    focusBtn.type = "button";
    focusBtn.className = job.status === "awaiting_user_confirm" ? "btn-small is-primary" : "btn-small";
    focusBtn.textContent = job.status === "awaiting_user_confirm" ? "前往确认发布" : "打开平台页";
    focusBtn.onclick = () => {
      void sendUI("UI_FOCUS_TAB", {
        tabId: job.tabId,
        fallbackUrl: job.publishUrl,
      });
    };
    actions.appendChild(focusBtn);

    if (["publishing", "awaiting_user_confirm"].includes(job.status)) {
      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "btn-small";
      doneBtn.textContent = "标记已发布";
      doneBtn.onclick = async () => {
        await sendUI("UI_REPORT_MANUAL", {
          jobId: job.jobId,
          status: "published",
        });
        await render();
      };
      actions.appendChild(doneBtn);

      const failBtn = document.createElement("button");
      failBtn.type = "button";
      failBtn.className = "btn-small";
      failBtn.textContent = "标记失败";
      failBtn.onclick = async () => {
        await sendUI("UI_REPORT_MANUAL", {
          jobId: job.jobId,
          status: "failed",
          errorMessage: "用户在侧边栏手动标记失败",
        });
        await render();
      };
      actions.appendChild(failBtn);
    }

    card.appendChild(actions);
    listEl.appendChild(card);
  }
}

syncBtn.addEventListener("click", async () => {
  syncBtn.disabled = true;
  syncBtn.textContent = "同步中…";
  try {
    await sendUI("UI_SYNC_NOW");
    await render();
  } finally {
    syncBtn.disabled = false;
    syncBtn.textContent = "同步";
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "LOCAL_AUTH_CHANGED" || msg?.type === "LOCAL_JOBS_CHANGED") {
    void render();
  }
});

void render();
