(() => {
  const DOM = globalThis.__CAELUM_DOM__;
  globalThis.__CAELUM_ADAPTERS__ = globalThis.__CAELUM_ADAPTERS__ || {};

  globalThis.__CAELUM_ADAPTERS__.toutiao = {
    id: "toutiao",
    name: "今日头条",
    publishUrl: "https://mp.toutiao.com/profile_v4/graphic/publish",

    checkConnection(doc = document) {
      const url = doc.location?.href || "";
      if (DOM.detectHumanVerificationGate(doc)) {
        return { loggedIn: false, requiresCaptcha: true, reason: "头条号后台要求完成安全验证" };
      }
      if (url.includes("/login") || DOM.queryFirstMatching(doc, [".login-container", ".web-login-container"])) {
        return { loggedIn: false, reason: "请先登录头条号创作平台" };
      }
      return { loggedIn: true };
    },

    async fillForm(doc, job, media, helpers) {
      const titleInput = await DOM.waitForSelectorDeep(
        doc,
        [
          "textarea[placeholder*='请输入文章标题']",
          "input[placeholder*='请输入文章标题']",
          "textarea[placeholder*='标题']",
          ".publish-editor-title textarea",
        ],
        20000
      );
      const editor = DOM.queryFirstMatching(doc, [
        ".ProseMirror[contenteditable='true']",
        ".syl-editor [contenteditable='true']",
        "div[contenteditable='true']",
      ]);
      if (!titleInput && !editor) {
        throw new Error("未在头条号发布页找到标题或正文编辑框");
      }

      if (titleInput && job.title) {
        DOM.setNativeInputValue(titleInput, Array.from(String(job.title)).slice(0, 30).join(""));
      }
      if (editor) {
        await DOM.fillContentEditable(
          editor,
          job.content || job.description || "",
          DOM.formatHashtags(job.hashtags, 5)
        );
      }
      if (media?.file) {
        const fileInput = DOM.queryFirstMatching(doc, [
          "input[type='file'][accept*='video']",
          "input[type='file'][accept*='image']",
          "input[type='file']",
        ]);
        if (fileInput) {
          DOM.injectFileIntoInput(fileInput, media.file);
        }
      }

      const pubBtns = DOM.queryAllDeep(doc, "button").filter((b) =>
        /^(预览并发布|发布|定时发布)$/.test(b.textContent?.trim() || "")
      );
      if (pubBtns[0] && !pubBtns[0].dataset.caelumBound) {
        pubBtns[0].dataset.caelumBound = "1";
        pubBtns[0].addEventListener("click", () => {
          helpers.onUserSubmit("检测到已点击头条号「发布」按钮");
        });
      }
      return {
        filled: true,
        message: "今日头条标题与正文已填充完成，请核对封面及原创声明后点击「预览并发布」",
      };
    },

    detectPublishResult(doc = document) {
      const url = doc.location?.href || "";
      if (url.includes("/manage/content")) {
        const link = DOM.queryFirstMatching(doc, ["a[href*='toutiao.com/article/']"]);
        return { published: Boolean(link?.href), publishedUrl: link?.href || "" };
      }
      return { published: false, publishedUrl: "" };
    },
  };
})();
