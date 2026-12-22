/**
 * Caelum AI 创作者页面通用 DOM 与 Shadow DOM 安全操作工具。
 * 遵循经典脚本形式挂载至 globalThis.__CAELUM_DOM__，以便通过
 * chrome.scripting.executeScript 直接注入任意平台发布页。
 * 合规边界：绝不绕过验证码、安全门禁或读取任何用户 Cookie/密码。
 */
(() => {
  if (globalThis.__CAELUM_DOM__) return;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function queryDeep(root, selector) {
    if (!root) return null;
    try {
      const direct = root.querySelector?.(selector);
      if (direct) return direct;
    } catch {
      return null;
    }
    const walker = [];
    const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
    for (const el of all) {
      if (el.shadowRoot) walker.push(el.shadowRoot);
      if (el.tagName === "IFRAME") {
        try {
          if (el.contentDocument) walker.push(el.contentDocument);
        } catch {
          // 跨域 iframe 安全忽略
        }
      }
    }
    for (const subRoot of walker) {
      const found = queryDeep(subRoot, selector);
      if (found) return found;
    }
    return null;
  }

  function queryAllDeep(root, selector) {
    const results = [];
    if (!root) return results;
    try {
      if (root.querySelectorAll) {
        results.push(...root.querySelectorAll(selector));
      }
    } catch {
      return results;
    }
    const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
    for (const el of all) {
      if (el.shadowRoot) {
        results.push(...queryAllDeep(el.shadowRoot, selector));
      }
      if (el.tagName === "IFRAME") {
        try {
          if (el.contentDocument) {
            results.push(...queryAllDeep(el.contentDocument, selector));
          }
        } catch {
          // 跨域 iframe 安全忽略
        }
      }
    }
    return results;
  }

  function queryFirstMatching(root, selectors) {
    for (const sel of selectors) {
      const el = queryDeep(root, sel);
      if (el) return el;
    }
    return null;
  }

  async function waitForSelectorDeep(root, selectors, timeoutMs = 20000, intervalMs = 350) {
    const list = Array.isArray(selectors) ? selectors : [selectors];
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = queryFirstMatching(root, list);
      if (found) return found;
      await sleep(intervalMs);
    }
    return null;
  }

  function setNativeInputValue(inputEl, value) {
    if (!inputEl) return false;
    inputEl.focus?.();
    const proto =
      inputEl.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
    if (descriptor && descriptor.set) {
      descriptor.set.call(inputEl, value);
    } else {
      inputEl.value = value;
    }
    inputEl.dispatchEvent(new Event("input", { bubbles: true }));
    inputEl.dispatchEvent(new Event("change", { bubbles: true }));
    inputEl.dispatchEvent(new Event("blur", { bubbles: true }));
    return true;
  }

  async function fillContentEditable(editorEl, text, hashtags = []) {
    if (!editorEl) return false;
    editorEl.focus();
    await sleep(120);
    const bodyText = String(text || "");
    try {
      const doc = editorEl.ownerDocument || document;
      const selection = doc.getSelection?.();
      if (selection) {
        const range = doc.createRange();
        range.selectNodeContents(editorEl);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      if (!doc.execCommand?.("insertText", false, bodyText)) {
        editorEl.textContent = bodyText;
      }
    } catch {
      editorEl.textContent = bodyText;
    }
    editorEl.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertText",
        data: bodyText,
      })
    );

    const tags = Array.isArray(hashtags) ? hashtags : [];
    for (const rawTag of tags) {
      const clean = String(rawTag || "").trim().replace(/^#+/, "");
      if (!clean) continue;
      await sleep(160);
      const token = ` #${clean} `;
      try {
        const doc = editorEl.ownerDocument || document;
        if (!doc.execCommand?.("insertText", false, token)) {
          editorEl.textContent = `${editorEl.textContent || ""}${token}`;
        }
      } catch {
        editorEl.textContent = `${editorEl.textContent || ""}${token}`;
      }
      editorEl.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertText",
          data: token,
        })
      );
    }
    editorEl.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  function injectFileIntoInput(fileInput, file) {
    if (!fileInput || !file) return false;
    const dt = new DataTransfer();
    dt.items.add(file);
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    return Boolean(fileInput.files && fileInput.files.length > 0);
  }

  function detectHumanVerificationGate(doc = document) {
    const captchaSelectors = [
      "#captcha_container",
      ".captcha-verify-container",
      ".secsdk-captcha-drag-wrapper",
      "iframe[src*='captcha']",
      "iframe[src*='turnstile']",
      "iframe[src*='recaptcha']",
      "iframe[src*='hcaptcha']",
      ".geetest_panel_box",
    ];
    for (const sel of captchaSelectors) {
      const el = queryDeep(doc, sel);
      if (el && el.offsetParent !== null) {
        return true;
      }
    }
    return false;
  }

  function formatHashtags(hashtags, limit = 10) {
    return (Array.isArray(hashtags) ? hashtags : [])
      .slice(0, limit)
      .map((t) => String(t || "").trim().replace(/^#+/, ""))
      .filter(Boolean);
  }

  function renderCaelumAssistBanner(doc, { stage, detail, tone = "accent" }) {
    const id = "caelum-marketing-assist-banner";
    let bar = doc.getElementById(id);
    if (!bar) {
      bar = doc.createElement("div");
      bar.id = id;
      bar.style.cssText = [
        "position:fixed",
        "right:18px",
        "top:18px",
        "z-index:2147483645",
        "max-width:360px",
        "padding:12px 15px",
        "border-radius:12px",
        "background:#111318",
        "color:#f5f7fb",
        "border:1px solid rgba(42,109,244,0.55)",
        "box-shadow:0 12px 32px rgba(0,0,0,0.42)",
        "font-family:system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif",
        "font-size:12.5px",
        "line-height:1.5",
      ].join(";");
      doc.body?.appendChild(bar);
    }
    const accentColor =
      tone === "error" ? "#ef4444" : tone === "warn" ? "#f59e0b" : "#3b82f6";
    bar.style.borderColor = accentColor;
    bar.innerHTML = "";

    const head = doc.createElement("div");
    head.style.cssText =
      "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;";
    const title = doc.createElement("strong");
    title.style.color = accentColor;
    title.textContent = `Caelum AI 营销助手 · ${stage}`;

    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "×";
    closeBtn.style.cssText =
      "background:none;border:none;color:#8e95a5;font-size:16px;cursor:pointer;padding:0 2px;";
    closeBtn.onclick = () => bar.remove();

    head.appendChild(title);
    head.appendChild(closeBtn);

    const body = doc.createElement("div");
    body.style.color = "#cbd5e1";
    body.textContent = detail || "";

    bar.appendChild(head);
    bar.appendChild(body);
  }

  globalThis.__CAELUM_DOM__ = {
    sleep,
    queryDeep,
    queryAllDeep,
    queryFirstMatching,
    waitForSelectorDeep,
    setNativeInputValue,
    fillContentEditable,
    injectFileIntoInput,
    detectHumanVerificationGate,
    formatHashtags,
    renderCaelumAssistBanner,
  };
})();
