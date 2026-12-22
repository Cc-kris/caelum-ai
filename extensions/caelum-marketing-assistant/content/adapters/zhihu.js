(() => {
  const DOM = globalThis.__CAELUM_DOM__;
  globalThis.__CAELUM_ADAPTERS__ = globalThis.__CAELUM_ADAPTERS__ || {};

  globalThis.__CAELUM_ADAPTERS__.zhihu = {
    id: "zhihu",
    name: "知乎",
    publishUrl: "https://zhuanlan.zhihu.com/write",

    checkConnection(doc = document) {
      const url = doc.location?.href || "";
      if (DOM.detectHumanVerificationGate(doc)) {
        return { loggedIn: false, requiresCaptcha: true, reason: "知乎要求完成人机安全验证" };
      }
      if (url.includes("/signin") || url.includes("/login")) {
        return { loggedIn: false, reason: "请先登录知乎账号" };
      }
      return { loggedIn: true };
    },

    async fillForm(doc, job, media, helpers) {
      const titleInput = await DOM.waitForSelectorDeep(
        doc,
        [
          "textarea[placeholder*='请输入标题']",
          "input[placeholder*='请输入标题']",
          ".WriteIndex-titleInput textarea",
        ],
        20000
      );
      const editor = DOM.queryFirstMatching(doc, [
        ".public-DraftEditor-content[contenteditable='true']",
        ".ProseMirror[contenteditable='true']",
        "div[contenteditable='true']",
      ]);
      if (!titleInput && !editor) {
        throw new Error("未在知乎写作页找到标题或正文编辑区");
      }

      if (titleInput && job.title) {
        DOM.setNativeInputValue(titleInput, Array.from(String(job.title)).slice(0, 100).join(""));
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
          "input[type='file'][accept*='image']",
          "input[type='file'][accept*='video']",
          "input[type='file']",
        ]);
        if (fileInput) {
          DOM.injectFileIntoInput(fileInput, media.file);
        }
      }

      const pubBtns = DOM.queryAllDeep(doc, "button").filter((b) =>
        /^(发布|发布文章)$/.test(b.textContent?.trim() || "")
      );
      if (pubBtns[0] && !pubBtns[0].dataset.caelumBound) {
        pubBtns[0].dataset.caelumBound = "1";
        pubBtns[0].addEventListener("click", () => {
          helpers.onUserSubmit("检测到已点击知乎「发布」按钮");
        });
      }
      return {
        filled: true,
        message: "知乎文章标题与正文已填充完成，请检查话题与封面后点击「发布」",
      };
    },

    detectPublishResult(doc = document) {
      const url = doc.location?.href || "";
      if (/zhuanlan\.zhihu\.com\/p\/\d+/.test(url)) {
        return { published: true, publishedUrl: url };
      }
      return { published: false, publishedUrl: "" };
    },
  };
})();
