export const EXTENSION_VERSION = "1.0.0";
export const ALARM_POLL_JOBS = "caelum_marketing_poll_jobs";
export const POLL_INTERVAL_MINUTES = 1;
export const MEDIA_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB Range chunks
export const STREAM_PORT_NAME = "caelum-media-stream";
export const STREAM_PORT_CHUNK_BYTES = 1024 * 1024; // 1 MiB port transfer chunks
export const AUTH_EXPIRED_MESSAGE = "设备已解绑或登录过期，请重新配对";

export const PLATFORM_CONFIGS = {
  douyin: {
    id: "douyin",
    name: "抖音",
    color: "#fe2c55",
    loginUrl: "https://creator.douyin.com/",
    publishUrl: "https://creator.douyin.com/creator-micro/content/upload",
    manageUrl: "https://creator.douyin.com/creator-micro/content/manage",
    adapterFile: "content/adapters/douyin.js",
    hosts: ["creator.douyin.com"],
  },
  xiaohongshu: {
    id: "xiaohongshu",
    name: "小红书",
    color: "#ff2442",
    loginUrl: "https://creator.xiaohongshu.com/login",
    publishUrl: "https://creator.xiaohongshu.com/publish/publish?from=menu&target=video",
    manageUrl: "https://creator.xiaohongshu.com/new/note-manager",
    adapterFile: "content/adapters/xiaohongshu.js",
    hosts: ["creator.xiaohongshu.com"],
  },
  kuaishou: {
    id: "kuaishou",
    name: "快手",
    color: "#ff6600",
    loginUrl: "https://cp.kuaishou.com/",
    publishUrl: "https://cp.kuaishou.com/article/publish/video",
    manageUrl: "https://cp.kuaishou.com/article/manage/video",
    adapterFile: "content/adapters/kuaishou.js",
    hosts: ["cp.kuaishou.com"],
  },
  wechat_channels: {
    id: "wechat_channels",
    name: "微信视频号",
    color: "#07c160",
    loginUrl: "https://channels.weixin.qq.com/login.html",
    publishUrl: "https://channels.weixin.qq.com/platform/post/create",
    manageUrl: "https://channels.weixin.qq.com/platform/post/list",
    adapterFile: "content/adapters/wechat_channels.js",
    hosts: ["channels.weixin.qq.com"],
  },
  bilibili: {
    id: "bilibili",
    name: "哔哩哔哩",
    color: "#00aeec",
    loginUrl: "https://passport.bilibili.com/login",
    publishUrl: "https://member.bilibili.com/platform/upload/video/frame",
    manageUrl: "https://member.bilibili.com/platform/upload-manager/article",
    adapterFile: "content/adapters/bilibili.js",
    hosts: ["member.bilibili.com", "passport.bilibili.com"],
  },
  weibo: {
    id: "weibo",
    name: "微博",
    color: "#e6162d",
    loginUrl: "https://weibo.com/login.php",
    publishUrl: "https://weibo.com/",
    manageUrl: "https://weibo.com/",
    adapterFile: "content/adapters/weibo.js",
    hosts: ["weibo.com"],
  },
  zhihu: {
    id: "zhihu",
    name: "知乎",
    color: "#0066ff",
    loginUrl: "https://www.zhihu.com/signin",
    publishUrl: "https://zhuanlan.zhihu.com/write",
    manageUrl: "https://www.zhihu.com/creator/manage/creation/all",
    adapterFile: "content/adapters/zhihu.js",
    hosts: ["zhuanlan.zhihu.com", "www.zhihu.com"],
  },
  toutiao: {
    id: "toutiao",
    name: "今日头条",
    color: "#f85959",
    loginUrl: "https://mp.toutiao.com/",
    publishUrl: "https://mp.toutiao.com/profile_v4/graphic/publish",
    manageUrl: "https://mp.toutiao.com/profile_v4/manage/content/all",
    adapterFile: "content/adapters/toutiao.js",
    hosts: ["mp.toutiao.com"],
  },
  wechat_mp: {
    id: "wechat_mp",
    name: "微信公众号",
    color: "#07c160",
    loginUrl: "https://mp.weixin.qq.com/",
    publishUrl: "https://mp.weixin.qq.com/",
    manageUrl: "https://mp.weixin.qq.com/",
    adapterFile: "content/adapters/wechat_mp.js",
    hosts: ["mp.weixin.qq.com"],
  },
};

export const PLATFORM_KEYS = Object.keys(PLATFORM_CONFIGS);

/**
 * 校验并归一化 Caelum 站点地址。
 * 仅允许 https:// 或本地开发 http://localhost / http://127.0.0.1，且禁止携带 URL 凭据。
 */
export function normalizeServerUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!trimmed) {
    throw new Error("请输入 Caelum 站点 URL");
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("站点 URL 格式无效，请填写完整地址（如 https://your-caelum.example.com）");
  }
  if (parsed.username || parsed.password) {
    throw new Error("站点 URL 不允许包含用户名或密码");
  }
  const isHttps = parsed.protocol === "https:";
  const isLocalHttp =
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
  if (!isHttps && !isLocalHttp) {
    throw new Error("仅支持 https:// 站点或本地 http://localhost 地址");
  }
  return parsed.origin;
}

export function normalizePairingCode(rawCode) {
  return String(rawCode || "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "");
}

export function getPlatformConfig(platform) {
  const key = String(platform || "").trim().toLowerCase().replace(/-/g, "_");
  return PLATFORM_CONFIGS[key] || null;
}
