(() => {
  const DOM = globalThis.__CAELUM_DOM__;
  globalThis.__CAELUM_ADAPTERS__ = globalThis.__CAELUM_ADAPTERS__ || {};

  globalThis.__CAELUM_ADAPTERS__.douyin = {
    id: "douyin",
    name: "抖音",
    publishUrl: "https://creator.douyin.com/creator-micro/content/upload",

    checkConnection(doc = document) {
      const url = doc.location?.href || "";
      if (DOM.detectHumanVerificationGate(doc)) {
        return { loggedIn: false, requiresCaptcha: true, reason: "抖音创作者平台要求完成安全验证" };
      }
      const loginBtn = DOM.queryFirstMatching(doc, [
        "button.login",
        "[class*='login-btn']",
        "div[class*='qrcode']",
      ]);
      if (url.includes("/passport") || (!url.includes("/content/") && loginBtn)) {
        return { loggedIn: false, reason: "请先扫码登录抖音创作者服务平台" };
      }
      return { loggedIn: true };
    },

    async fillForm(doc, job, media, helpers) {
      if (media?.file) {
        const fileInput = await DOM.waitForSelectorDeep(
          doc,
          [
            "input[type='file'][accept*='video']",
            "input[type='file'][accept*='mp4']",
            "label input[type='file']",
            "input[type='file']",
          ],
          20000
        );
        if (!fileInput) {
          throw new Error("未在抖音上传页找到视频文件选择框");
        }
        if (!DOM.injectFileIntoInput(fileInput, media.file)) {
          throw new Error("向抖音上传控件注入视频文件失败");
        }
        const editorReady = await DOM.waitForSelectorDeep(
          doc,
          [
            "input[placeholder*='作品标题']",
            "input[placeholder*='填写作品标题']",
            ".zone-container[contenteditable='true']",
            "[data-placeholder*='作品简介']",
          ],
          45000
        );
        if (!editorReady) {
          throw new Error("抖音视频上传等待编辑表单超时或页面结构变更");
        }
      }

      const titleInput = DOM.queryFirstMatching(doc, [
        "input[placeholder*='作品标题']",
        "input[placeholder*='填写作品标题']",
        ".semi-input-wrapper input.semi-input",
      ]);
      if (titleInput && job.title) {
        DOM.setNativeInputValue(titleInput, Array.from(String(job.title)).slice(0, 30).join(""));
      }

      const descEditor = DOM.queryFirstMatching(doc, [
        ".zone-container[contenteditable='true']",
        "[contenteditable='true'][data-placeholder*='简介']",
        "[contenteditable='true'][data-placeholder*='话题']",
        "div[contenteditable='true']",
      ]);
      if (!descEditor && !titleInput) {
        throw new Error("未在抖音发布页找到标题或正文编辑框");
      }
      if (descEditor) {
        await DOM.fillContentEditable(
          descEditor,
          job.content || job.description || "",
          DOM.formatHashtags(job.hashtags, 5)
        );
      }

      const pubBtns = DOM.queryAllDeep(doc, "button").filter((b) =>
        /^(发布|定时发布)$/.test(b.textContent?.trim() || "")
      );
      if (pubBtns[0] && !pubBtns[0].dataset.caelumBound) {
        pubBtns[0].dataset.caelumBound = "1";
        pubBtns[0].addEventListener("click", () => {
          helpers.onUserSubmit("检测到已点击抖音发布按钮，等待平台确认结果");
        });
      }
      return {
        filled: true,
        message: "抖音标题、简介、话题与媒体已填充完毕，请核对后点击「发布」",
      };
    },

    detectPublishResult(doc = document) {
      const url = doc.location?.href || "";
      if (url.includes("/content/manage")) {
        const link = DOM.queryFirstMatching(doc, ["a[href*='douyin.com/video/']"]);
        return { published: Boolean(link?.href), publishedUrl: link?.href || "" };
      }
      return { published: false, publishedUrl: "" };
    },
  };
})();
