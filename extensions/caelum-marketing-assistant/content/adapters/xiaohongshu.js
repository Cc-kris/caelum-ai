(() => {
  const DOM = globalThis.__CAELUM_DOM__;
  globalThis.__CAELUM_ADAPTERS__ = globalThis.__CAELUM_ADAPTERS__ || {};

  globalThis.__CAELUM_ADAPTERS__.xiaohongshu = {
    id: "xiaohongshu",
    name: "小红书",
    publishUrl: "https://creator.xiaohongshu.com/publish/publish?from=menu&target=video",

    checkConnection(doc = document) {
      const url = doc.location?.href || "";
      if (DOM.detectHumanVerificationGate(doc)) {
        return { loggedIn: false, requiresCaptcha: true, reason: "小红书要求完成滑动或扫码安全验证" };
      }
      if (url.includes("/login")) {
        return { loggedIn: false, reason: "请先登录小红书创作者服务平台" };
      }
      return { loggedIn: true };
    },

    async fillForm(doc, job, media, helpers) {
      const videoTabs = DOM.queryAllDeep(doc, ".creator-tab, span, div").filter(
        (el) => el.textContent?.trim() === "上传视频"
      );
      if (media?.file && media.mimeType?.startsWith("video/") && videoTabs[0]) {
        videoTabs[0].click();
        await DOM.sleep(300);
      }

      if (media?.file) {
        const fileInput = await DOM.waitForSelectorDeep(
          doc,
          [
            "input.upload-input[type='file']",
            "input[type='file'][accept*='mp4']",
            "input[type='file'][accept*='video']",
            "input[type='file']",
          ],
          20000
        );
        if (!fileInput) {
          throw new Error("未找到小红书媒体上传输入框");
        }
        if (!DOM.injectFileIntoInput(fileInput, media.file)) {
          throw new Error("向小红书上传控件注入媒体文件失败");
        }
        const ready = await DOM.waitForSelectorDeep(
          doc,
          ["input.d-text[placeholder*='填写标题']", "input[placeholder*='标题']", ".c-input_inner"],
          45000
        );
        if (!ready) {
          throw new Error("小红书媒体上传等待编辑表单超时或页面结构变更");
        }
      }

      const titleInput = DOM.queryFirstMatching(doc, [
        "input.d-text[placeholder*='填写标题']",
        "input[placeholder*='填写标题']",
        "input[placeholder*='标题']",
      ]);
      if (titleInput && job.title) {
        DOM.setNativeInputValue(titleInput, Array.from(String(job.title)).slice(0, 20).join(""));
      }

      const editor = DOM.queryFirstMatching(doc, [
        ".tiptap.ProseMirror[contenteditable='true']",
        ".ql-editor[contenteditable='true']",
        "#post-textarea[contenteditable='true']",
        "div[contenteditable='true']",
      ]);
      if (!editor && !titleInput) {
        throw new Error("未在小红书发布页找到标题或正文编辑框");
      }
      if (editor) {
        await DOM.fillContentEditable(
          editor,
          job.content || job.description || "",
          DOM.formatHashtags(job.hashtags, 10)
        );
      }

      const pubBtns = DOM.queryAllDeep(doc, "button").filter((b) =>
        /^(发布|定时发布)$/.test(b.textContent?.trim() || "")
      );
      if (pubBtns[0] && !pubBtns[0].dataset.caelumBound) {
        pubBtns[0].dataset.caelumBound = "1";
        pubBtns[0].addEventListener("click", () => {
          helpers.onUserSubmit("检测到已点击小红书发布按钮，等待后台提交确认");
        });
      }
      return {
        filled: true,
        message: "小红书标题、正文与话题标签已填充完毕，请核对后点击「发布」",
      };
    },

    detectPublishResult(doc = document) {
      const url = doc.location?.href || "";
      if (url.includes("published=true") || url.includes("/note-manager")) {
        const link = DOM.queryFirstMatching(doc, ["a[href*='xiaohongshu.com/explore/']"]);
        return { published: Boolean(link?.href), publishedUrl: link?.href || "" };
      }
      return { published: false, publishedUrl: "" };
    },
  };
})();
