(() => {
  const DOM = globalThis.__CAELUM_DOM__;
  globalThis.__CAELUM_ADAPTERS__ = globalThis.__CAELUM_ADAPTERS__ || {};

  globalThis.__CAELUM_ADAPTERS__.kuaishou = {
    id: "kuaishou",
    name: "快手",
    publishUrl: "https://cp.kuaishou.com/article/publish/video",

    checkConnection(doc = document) {
      const url = doc.location?.href || "";
      if (DOM.detectHumanVerificationGate(doc)) {
        return { loggedIn: false, requiresCaptcha: true, reason: "快手要求完成人机安全验证" };
      }
      if (
        url.includes("passport.kuaishou.com") ||
        (!url.includes("/article/") &&
          DOM.queryFirstMatching(doc, ["a[href*='passport']", "button[class*='login']"]))
      ) {
        return { loggedIn: false, reason: "请先登录快手创作者服务平台" };
      }
      return { loggedIn: true };
    },

    async fillForm(doc, job, media, helpers) {
      if (media?.file) {
        const fileInput = await DOM.waitForSelectorDeep(
          doc,
          [
            "input[type='file'][accept*='video']",
            "input[type='file'][accept*='.mp4']",
            "input[type='file']",
          ],
          20000
        );
        if (!fileInput) {
          throw new Error("未在快手发布页找到视频上传文件框");
        }
        if (!DOM.injectFileIntoInput(fileInput, media.file)) {
          throw new Error("向快手上传控件注入视频失败");
        }
        const ready = await DOM.waitForSelectorDeep(
          doc,
          [
            "#work-description-edit[contenteditable='true']",
            "[placeholder*='添加合适的话题和描述']",
            "div[contenteditable='true']",
            "textarea",
          ],
          45000
        );
        if (!ready) {
          throw new Error("快手视频上传等待编辑表单超时或页面结构变更");
        }
      }

      const descEditor = DOM.queryFirstMatching(doc, [
        "#work-description-edit[contenteditable='true']",
        "div[contenteditable='true']",
      ]);
      const tags = DOM.formatHashtags(job.hashtags, 5);
      const bodyText = job.content || job.description || job.title || "";
      if (descEditor) {
        await DOM.fillContentEditable(descEditor, bodyText, tags);
      } else {
        const ta = DOM.queryFirstMatching(doc, ["textarea[placeholder*='描述']", "textarea"]);
        if (!ta) {
          throw new Error("未在快手发布页找到作品描述编辑框");
        }
        const tagStr = tags.map((t) => `#${t}`).join(" ");
        DOM.setNativeInputValue(ta, [bodyText, tagStr].filter(Boolean).join(" "));
      }

      const pubBtns = DOM.queryAllDeep(doc, "button, div[role='button']").filter((b) =>
        /^(发布|定时发布)$/.test(b.textContent?.trim() || "")
      );
      if (pubBtns[0] && !pubBtns[0].dataset.caelumBound) {
        pubBtns[0].dataset.caelumBound = "1";
        pubBtns[0].addEventListener("click", () => {
          helpers.onUserSubmit("检测到已点击快手发布按钮，等待后台处理");
        });
      }
      return {
        filled: true,
        message: "快手视频、描述与话题已填写完成，请核对后点击「发布」",
      };
    },

    detectPublishResult(doc = document) {
      const url = doc.location?.href || "";
      if (url.includes("/article/manage/video")) {
        const link = DOM.queryFirstMatching(doc, ["a[href*='kuaishou.com/short-video/']"]);
        return { published: Boolean(link?.href), publishedUrl: link?.href || "" };
      }
      return { published: false, publishedUrl: "" };
    },
  };
})();
