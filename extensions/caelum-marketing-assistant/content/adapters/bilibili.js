(() => {
  const DOM = globalThis.__CAELUM_DOM__;
  globalThis.__CAELUM_ADAPTERS__ = globalThis.__CAELUM_ADAPTERS__ || {};

  globalThis.__CAELUM_ADAPTERS__.bilibili = {
    id: "bilibili",
    name: "哔哩哔哩",
    publishUrl: "https://member.bilibili.com/platform/upload/video/frame",

    checkConnection(doc = document) {
      const url = doc.location?.href || "";
      if (DOM.detectHumanVerificationGate(doc)) {
        return { loggedIn: false, requiresCaptcha: true, reason: "B站创作中心要求完成安全验证" };
      }
      if (url.includes("passport.bilibili.com")) {
        return { loggedIn: false, reason: "请先登录哔哩哔哩创作中心" };
      }
      return { loggedIn: true };
    },

    async fillForm(doc, job, media, helpers) {
      if (media?.file) {
        const fileInput = await DOM.waitForSelectorDeep(
          doc,
          [
            "input[type='file'][accept*='.mp4']",
            "input[type='file'][accept*='video']",
            "input[type='file']",
          ],
          22000
        );
        if (!fileInput) {
          throw new Error("未在B站投稿页找到视频文件上传控件");
        }
        if (!DOM.injectFileIntoInput(fileInput, media.file)) {
          throw new Error("向B站投稿页注入视频失败");
        }
        const ready = await DOM.waitForSelectorDeep(
          doc,
          ["input[placeholder*='请输入稿件标题']", "input[placeholder*='标题']"],
          45000
        );
        if (!ready) {
          throw new Error("B站视频上传等待表单超时或页面结构变更");
        }
      }

      const titleInput = DOM.queryFirstMatching(doc, [
        "input[placeholder*='请输入稿件标题']",
        "input[placeholder*='标题']",
      ]);
      const descArea = DOM.queryFirstMatching(doc, [
        "div.ql-editor[contenteditable='true']",
        "textarea[placeholder*='填写更全面的相关信息']",
        "textarea[placeholder*='简介']",
      ]);
      if (!titleInput && !descArea) {
        throw new Error("未在B站投稿页找到标题或简介输入框");
      }
      if (titleInput && job.title) {
        DOM.setNativeInputValue(titleInput, Array.from(String(job.title)).slice(0, 80).join(""));
      }

      const tagInput = DOM.queryFirstMatching(doc, [
        "input[placeholder*='按回车键Enter创建标签']",
        "input[placeholder*='创建标签']",
      ]);
      if (tagInput) {
        for (const tag of DOM.formatHashtags(job.hashtags, 10)) {
          DOM.setNativeInputValue(tagInput, tag);
          tagInput.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
          );
          tagInput.dispatchEvent(
            new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
          );
          await DOM.sleep(150);
        }
      }

      if (descArea) {
        if (descArea.tagName === "TEXTAREA") {
          DOM.setNativeInputValue(descArea, job.content || job.description || "");
        } else {
          await DOM.fillContentEditable(descArea, job.content || job.description || "", []);
        }
      }

      const btns = DOM.queryAllDeep(doc, "span.submit-add, button").filter((b) =>
        /立即投稿/.test(b.textContent?.trim() || "")
      );
      if (btns[0] && !btns[0].dataset.caelumBound) {
        btns[0].dataset.caelumBound = "1";
        btns[0].addEventListener("click", () => {
          helpers.onUserSubmit("检测到已点击B站「立即投稿」按钮");
        });
      }
      return {
        filled: true,
        message: "B站稿件标题、标签与简介已自动填写，请确认分区与声明后点击「立即投稿」",
      };
    },

    detectPublishResult(doc = document) {
      const bvMatch = (doc.body?.textContent || "").match(/BV[0-9A-Za-z]{10}/);
      if (bvMatch) {
        return {
          published: true,
          publishedUrl: `https://www.bilibili.com/video/${bvMatch[0]}`,
        };
      }
      return { published: false, publishedUrl: "" };
    },
  };
})();
