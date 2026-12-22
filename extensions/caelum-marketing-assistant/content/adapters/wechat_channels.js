(() => {
  const DOM = globalThis.__CAELUM_DOM__;
  globalThis.__CAELUM_ADAPTERS__ = globalThis.__CAELUM_ADAPTERS__ || {};

  // 微信视频号后台使用 <wujie-app> Shadow DOM，查询均走 queryFirstMatching/waitForSelectorDeep 穿透。
  globalThis.__CAELUM_ADAPTERS__.wechat_channels = {
    id: "wechat_channels",
    name: "微信视频号",
    publishUrl: "https://channels.weixin.qq.com/platform/post/create",

    checkConnection(doc = document) {
      const url = doc.location?.href || "";
      if (DOM.detectHumanVerificationGate(doc)) {
        return { loggedIn: false, requiresCaptcha: true, reason: "微信视频号要求管理员微信扫码确认" };
      }
      if (
        url.includes("/login") ||
        DOM.queryFirstMatching(doc, [".login-qrcode", "canvas.qrcode", "[class*='qrcode']"])
      ) {
        return { loggedIn: false, reason: "请使用微信扫码登录微信视频号助手" };
      }
      return { loggedIn: true };
    },

    async fillForm(doc, job, media, helpers) {
      if (media?.file) {
        const fileInput = await DOM.waitForSelectorDeep(
          doc,
          ["input[type='file'][accept*='video']", "input[type='file']"],
          25000
        );
        if (!fileInput) {
          throw new Error("未在微信视频号发表页（含 Shadow DOM）找到视频上传框");
        }
        if (!DOM.injectFileIntoInput(fileInput, media.file)) {
          throw new Error("向微信视频号上传控件注入视频失败");
        }
        const ready = await DOM.waitForSelectorDeep(
          doc,
          [
            "input[placeholder*='概括视频主要内容']",
            "input[placeholder*='短标题']",
            ".input-editor[contenteditable='true']",
          ],
          45000
        );
        if (!ready) {
          throw new Error("微信视频号视频上传等待表单超时或页面结构变更");
        }
      }

      const descEditor = DOM.queryFirstMatching(doc, [
        ".input-editor[contenteditable='true']",
        "div[data-placeholder*='添加描述'][contenteditable='true']",
        "div[contenteditable='true']",
      ]);
      const shortTitleInput = DOM.queryFirstMatching(doc, [
        "input[placeholder*='概括视频主要内容']",
        "input[placeholder*='短标题']",
      ]);
      if (!descEditor && !shortTitleInput) {
        throw new Error("未在微信视频号发表页找到描述或短标题输入框");
      }
      if (descEditor) {
        await DOM.fillContentEditable(
          descEditor,
          job.content || job.description || "",
          DOM.formatHashtags(job.hashtags, 8)
        );
      }
      if (shortTitleInput && job.title) {
        DOM.setNativeInputValue(
          shortTitleInput,
          Array.from(String(job.title).trim()).slice(0, 16).join("")
        );
      }

      const btns = DOM.queryAllDeep(doc, "button").filter((b) =>
        /^(发表|定时发表)$/.test(b.textContent?.trim() || "")
      );
      if (btns[0] && !btns[0].dataset.caelumBound) {
        btns[0].dataset.caelumBound = "1";
        btns[0].addEventListener("click", () => {
          helpers.onUserSubmit("检测到已点击微信视频号「发表」按钮");
        });
      }
      return {
        filled: true,
        message: "微信视频号视频、描述与短标题已填充完成，请核对后点击「发表」",
      };
    },

    detectPublishResult(doc = document) {
      const url = doc.location?.href || "";
      if (url.includes("/platform/post/list")) {
        return { published: true, publishedUrl: "" };
      }
      return { published: false, publishedUrl: "" };
    },
  };
})();
