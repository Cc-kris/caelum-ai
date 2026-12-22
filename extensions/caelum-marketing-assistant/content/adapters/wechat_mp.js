(() => {
  const DOM = globalThis.__CAELUM_DOM__;
  globalThis.__CAELUM_ADAPTERS__ = globalThis.__CAELUM_ADAPTERS__ || {};

  globalThis.__CAELUM_ADAPTERS__.wechat_mp = {
    id: "wechat_mp",
    name: "微信公众号",
    publishUrl: "https://mp.weixin.qq.com/",

    checkConnection(doc = document) {
      const url = doc.location?.href || "";
      if (DOM.detectHumanVerificationGate(doc)) {
        return { loggedIn: false, requiresCaptcha: true, reason: "微信公众号后台要求扫码或安全验证" };
      }
      if (
        DOM.queryFirstMatching(doc, [
          ".login_frame",
          ".login__type__container__scan__qrcode",
          "img[src*='scanloginqrcode']",
        ])
      ) {
        return { loggedIn: false, reason: "请使用微信扫码登录公众号后台" };
      }
      if (!url.includes("mp.weixin.qq.com")) {
        return { loggedIn: false, reason: "当前页面不是微信公众号后台" };
      }
      return { loggedIn: true };
    },

    async fillForm(doc, job, media, helpers) {
      // 如果在后台首页而非编辑器页，尝试提示进入图文编辑器
      const titleInput = await DOM.waitForSelectorDeep(
        doc,
        [
          "#title",
          "textarea#title",
          "input[placeholder*='请在这里输入标题']",
          "textarea[placeholder*='请在这里输入标题']",
        ],
        15000
      );
      const editor = DOM.queryFirstMatching(doc, [
        "#ueditor_0",
        ".ProseMirror[contenteditable='true']",
        "div.edui-body-container[contenteditable='true']",
        "div[contenteditable='true']",
      ]);
      if (!titleInput && !editor) {
        throw new Error("未检测到公众号图文编辑区，请先点击左侧「新的创作 → 文章」进入编辑页");
      }

      if (titleInput && job.title) {
        DOM.setNativeInputValue(titleInput, Array.from(String(job.title)).slice(0, 64).join(""));
      }
      if (editor) {
        if (editor.tagName === "IFRAME") {
          try {
            const innerBody = editor.contentDocument?.body;
            if (innerBody) {
              await DOM.fillContentEditable(
                innerBody,
                job.content || job.description || "",
                DOM.formatHashtags(job.hashtags, 5)
              );
            }
          } catch {
            throw new Error("无法访问公众号图文正文 iframe，请手动粘贴正文");
          }
        } else {
          await DOM.fillContentEditable(
            editor,
            job.content || job.description || "",
            DOM.formatHashtags(job.hashtags, 5)
          );
        }
      }

      if (media?.file) {
        const fileInput = DOM.queryFirstMatching(doc, [
          "input[type='file'][accept*='image']",
          "input[type='file']",
        ]);
        if (fileInput) {
          DOM.injectFileIntoInput(fileInput, media.file);
        }
      }

      const pubBtns = DOM.queryAllDeep(doc, "button").filter((b) =>
        /^(发表|保存并群发|保存为草稿)$/.test(b.textContent?.trim() || "")
      );
      if (pubBtns[0] && !pubBtns[0].dataset.caelumBound) {
        pubBtns[0].dataset.caelumBound = "1";
        pubBtns[0].addEventListener("click", () => {
          helpers.onUserSubmit("检测到已点击微信公众号「发表/保存」按钮");
        });
      }
      return {
        filled: true,
        message: "微信公众号标题与正文已填充完成，请核对摘要与封面后点击「发表」",
      };
    },

    detectPublishResult(doc = document) {
      const url = doc.location?.href || "";
      if (url.includes("action=list_card") || url.includes("appmsgpublish")) {
        const link = DOM.queryFirstMatching(doc, ["a[href*='mp.weixin.qq.com/s/']"]);
        return { published: Boolean(link?.href), publishedUrl: link?.href || "" };
      }
      return { published: false, publishedUrl: "" };
    },
  };
})();
