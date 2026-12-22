(() => {
  const DOM = globalThis.__CAELUM_DOM__;
  globalThis.__CAELUM_ADAPTERS__ = globalThis.__CAELUM_ADAPTERS__ || {};

  globalThis.__CAELUM_ADAPTERS__.weibo = {
    id: "weibo",
    name: "微博",
    publishUrl: "https://weibo.com/",

    checkConnection(doc = document) {
      const url = doc.location?.href || "";
      if (DOM.detectHumanVerificationGate(doc)) {
        return { loggedIn: false, requiresCaptcha: true, reason: "微博要求完成人机安全验证" };
      }
      if (
        url.includes("login.php") ||
        url.includes("passport.weibo.com") ||
        DOM.queryFirstMatching(doc, ["button[class*='LoginBtn']", "a[href*='login.php']"])
      ) {
        return { loggedIn: false, reason: "请先登录微博创作者账号" };
      }
      return { loggedIn: true };
    },

    async fillForm(doc, job, media, helpers) {
      const editor = await DOM.waitForSelectorDeep(
        doc,
        [
          "textarea[placeholder*='有什么新鲜事想分享给大家']",
          "textarea[class*='Form_input']",
          "div[contenteditable='true']",
          "textarea",
        ],
        20000
      );
      if (!editor) {
        throw new Error("未在微博页面找到发博输入框，请确认已登录并位于微博首页");
      }

      const tags = DOM.formatHashtags(job.hashtags, 6).map((t) => `#${t}#`).join(" ");
      const fullText = [job.title, job.content || job.description, tags]
        .filter(Boolean)
        .join("\n")
        .trim();

      if (editor.tagName === "TEXTAREA") {
        DOM.setNativeInputValue(editor, fullText);
      } else {
        await DOM.fillContentEditable(editor, fullText, []);
      }

      if (media?.file) {
        const acceptHint = media.mimeType?.startsWith("video/")
          ? ["input[type='file'][accept*='video']", "input[type='file']"]
          : ["input[type='file'][accept*='image']", "input[type='file']"];
        const fileInput = DOM.queryFirstMatching(doc, acceptHint);
        if (fileInput) {
          DOM.injectFileIntoInput(fileInput, media.file);
        }
      }

      const pubBtns = DOM.queryAllDeep(doc, "button, a").filter((b) =>
        /^发送$/.test(b.textContent?.trim() || "")
      );
      if (pubBtns[0] && !pubBtns[0].dataset.caelumBound) {
        pubBtns[0].dataset.caelumBound = "1";
        pubBtns[0].addEventListener("click", () => {
          helpers.onUserSubmit("检测到已点击微博「发送」按钮");
        });
      }
      return {
        filled: true,
        message: "微博正文、话题与媒体已填充完毕，请核对后点击「发送」",
      };
    },

    detectPublishResult(doc = document) {
      const link = DOM.queryFirstMatching(doc, ["a[href*='weibo.com/'][href*='/']"]);
      const toast = DOM.queryFirstMatching(doc, [".woo-toast-main", "[class*='toast']"]);
      if (toast && /发布成功|发送成功/.test(toast.textContent || "")) {
        return { published: true, publishedUrl: link?.href || doc.location?.href || "" };
      }
      return { published: false, publishedUrl: "" };
    },
  };
})();
