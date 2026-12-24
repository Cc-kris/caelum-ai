# Caelum AI Commerce & Marketing 全量移植验收报告（CE-054）

## 1. 交付基线与分支状态

- **集成分支**：`feat/caelum-commerce`（基于 `main` `@ ea55d171f` 分支隔离开发，主工作区零触碰）
- **核心代码提交基线**：`38a30fdf1`（本报告提交紧随其后）
- **覆盖范围**：GitHub Issues `#9` (`CE-001`) ~ `#62` (`CE-054`)，共 54 张任务卡（Phase 0 ~ Phase 6 全部完成）
- **隔离工作树**：`.local/worktrees/integration`（全部 48 个单卡临时工作树与临时分支已验收合并并销毁清理）
- **远端操作守则**：未执行 `git push`，未修改或关闭远端 GitHub Issue

---

## 2. 工程红线与上游同步锚点核验

| 检查项 | 校验方式 | 结果 |
| --- | --- | --- |
| 短剧 `backend/internal/production/` 零入侵 | `git diff main -- backend/internal/production/ \| wc -l` | `0`（零改动，`go test ./internal/production/...` 4.96s 通过） |
| 上游 `schemaMigrations` / `yingceSchemaMigrations` 零修改 | `git diff --stat main -- backend/internal/database/migrations.go` | 仅追加 4 处独立账本薄钩子；`CurrentSchemaVersion=127`、`yingce=5`、`commerce=7` |
| 全仓展示层与扩展包品牌词清零 | `rg -i 'meiye\|美业' web/src web/public extensions backend/internal/handler backend/internal/app/studio_skills backend/internal/app/replication_skills backend/internal/app/video_replication_knowledge` | `0` 命中（`BRAND_SCAN_ZERO_MATCHES`） |
| 扩展包确定性构建与品牌合规 | `bun scripts/build-marketing-extension.mjs` | `OK name="Caelum Marketing Assistant" version=1.0.0 files=27 zipBytes=46637 violations=0` (`sha256=150fabe4e811352b0ca61b3c6159f2b5edced0f657b7d35c98ec215f414d1b2e`) |
| 前端锁文件规范 | 核查 `web/` | 仅存在 `bun.lock`（含 `ag-psd@34.2.8`、`exceljs@4.4.0`），无 `package-lock.json`/`pnpm-lock.yaml` |
| 前端架构守卫测试 | `http-ownership`、`no-left-accent-stripe`、`eslint` 退场规则 | 全绿（无 `axios` 违规导入、无左侧竖向强调条、无 `antd.Empty` 或静态 `Modal.confirm`） |
| 原生工具箱开关解耦 | `CE-014`、`CE-015`、`CE-051` 测试 | `ImageWorkbenchEnabled=false` / `VideoWorkbenchEnabled=false` 下全部电商生成与计费正常通过 |

---

## 3. 推送前门禁（`verify-before-push.mjs`）与最终复验结果

### 3.1 首轮 `bun scripts/verify-before-push.mjs --base main` 汇总
- **通过（10/13）**：`backend:gofmt` (2.2s)、`backend:agent-lint` (3.3s)、`web:typecheck` (7.3s)、`backend:pi-runtime` (23.9s)、`web:format` (27.6s)、`web:lint` (57.8s)、`backend:list-app` (58.6s)、`backend:test-app-1` (174.8s)、`backend:test-app-2` (185.0s)、`backend:test-app-4` (164.9s)。
- **首轮拦截并已于 `38a30fdf1` 闭环修复（5 处）**：
  1. `web/test/http-ownership.test.ts`：移除 `shop-batch.ts`、`shop-detail.ts` 中多余的 `import type { AxiosResponse } from "axios"`；
  2. `web/test/no-left-accent-stripe.test.ts`：移除 `shop-batch.css` 与 `marketing.css` 左侧强调条并改用边框/底色语义 token；
  3. `web/test/workspace-route-loading.test.ts`：在 `workspace-command-palette.tsx` 恢复测试期望的 `run: () => openWorkspaceWallet()`；
  4. `backend/internal/auth` (`TestJimengImportMetadataIsNotMistakenForCanvasResource`)：从全局 `assets/references.go` 白名单移除与即梦外部元数据冲突的 `mediaResourceId`，改在 `commerce_resource_references.go` 中针对 `publish_schedules` / `publish_jobs` 载荷专项提取；
  5. `backend/internal/app` (`TestProjectCoverAppearsInResourceReferences`)：在 `commerce_resource_references.go` 增加 `hasAnyCommerceTable()` 缺表保护，兼容仅迁移少量表的单元测试库。

### 3.2 修复后最终全量复验结果（`@ 38a30fdf1`）

| 门禁项 | 执行命令 | 真实结果 |
| --- | --- | --- |
| 扩展打包 | `bun scripts/build-marketing-extension.mjs` | **PASS**（`files=27, violations=0`） |
| 六语 i18n 强校验 | `cd web && bun run i18n:check` | **PASS**（6 语均 `13293/13293, missing=0, stale=0, parseErrors=0`） |
| 变更文件 Prettier | `cd web && BASE_SHA=$(git rev-parse main) GITHUB_SHA=$(git rev-parse HEAD) bun scripts/check-changed-formatting.mjs` | **PASS**（`Changed web files passed formatting checks.`） |
| 前端类型检查 | `cd web && bun run typecheck` | **PASS**（`tsc --noEmit`, 0 errors） |
| 前端 ESLint | `cd web && bun run lint` | **PASS**（`eslint src test`, 0 errors） |
| 前端生产构建 | `cd web && bun run build` | **PASS**（`tsc --noEmit && vite build` 退出码 0） |
| 前端全量单测 | `cd web && bun run test` | **PASS**（**`3993 pass, 0 fail`**, `100176 expect() calls`, 603 files, 121.56s） |
| 后端 Go 格式化 | `cd backend && gofmt -l .` | **PASS**（输出为空） |
| 后端 Agent 静态检查 | `golangci-lint run --config=.golangci.yml ./internal/agent/...` | **PASS**（3.3s） |
| 后端 15 个核心与新域包全测 | `go test ./internal/auth/... ./internal/database/... ./internal/assets/... ./internal/repository/... ./internal/platform/... ./internal/poselibrary/... ./internal/production/... ./internal/videoparser/... ./internal/videocompare/... ./internal/viraldirector/... ./internal/commerceproduction/... ./internal/cliprender/... ./cmd/migrate-sqlite-postgres/... ./cmd/migrate-schema/... ./cmd/server/... -count=1` | **PASS**（全部 15 包通过） |
| 后端电商/营销/复刻/引用保护/计费全量测试 | `go test ./internal/app -run 'TestProjectCoverAppearsInResourceReferences\|TestCommerce\|TestShop\|TestDouyin\|TestMarketing\|TestVideoReplication\|TestEcommerce' -count=1` | **PASS**（44.51s） |
| 全链路计费微积分对账（`-race`） | `go test -race -v ./internal/app -run 'TestCommerceBillingE2E' -count=1` | **PASS**（全部 6 大场景 + 并发竞态子场景通过，74.75s） |
| 资源引用保护与孤儿清理（`-race`） | `go test -race ./internal/repository/... ./internal/assets/... ./internal/app -run 'TestCommerceResourceDelete\|TestResourceDelete\|TestResourceDeletion\|TestOrphanResource' -count=1` | **PASS**（70.34s） |
| 基线已知无关失败说明 | `backend/internal/handler`：`TestCanvasOperationsHTTPFailureDiagnostics/invalid_patch_type` | 经核对 `canvas_operations.go` 零改动，属 `main` 基线既有失败，未修改无关代码 |

---

## 4. PRD §6 `QA-01 ~ QA-06` 与分阶段验收签收表

| 验收项 | 关联阶段卡 | 自动化与静态验收状态 | 说明 / 人工待复核边界 |
| --- | --- | --- | --- |
| **QA-01**：顶栏/导航/创作历史栏/三断点/壳体隔离 | `CE-010` | **自动化通过**（`caelum-top-nav.test.tsx`、`commerce-sidebar-nav.test.tsx`、`commerce-routes-shell.test.ts`、`admin-commerce-nav.test.ts` 全绿；`/teams*` 保留 `AppWorkspaceShell`；`AdminShell` 零重复路径） | 真实 Chrome 三断点与公告栏叠加视觉验收已登记 `pending-test.mdx` |
| **QA-02**：双库迁移、原生解耦、开关与页内只读 | `CE-019` | **自动化通过**（`migrate-schema up/status/verify` 实测 `current:127, yingce:5, commerce:7, ready:true`；31 表 PG 搬迁清单 + 序列重置单测全绿；`nginx -t` / Compose 配置校验通过；开关默认全关与页内只读已覆盖） | 真实 PostgreSQL 17 实库迁移与完整 Docker Alpine 镜像构建由 CI/部署环境兜底 |
| **QA-03**：商业图文、详情页、XLSX/CSV 批量、PSD、服装双库 | `CE-039` | **自动化通过**（`poselibrary` 隔离、`ShopDetail` 无搜索 Key 降级、`psd-exporter.test.ts` 15 屏 `8BPS` 防 OOM、`batch-spreadsheet-parser.test.ts` 50 行 `.xlsx/.csv`、`ActiveTaskLimit=5` 调度与部分退款全部通过） | 真实浏览器交互与导出视觉抽检已登记 `pending-test.mdx` |
| **QA-04**：视频复刻、SSRF 代理、租约自愈、剧本与抖音成片 | `CE-049` | **自动化通过**（`videoparser` 双层 SSRF + 本地代理、`videocompare` 实跑 MP4、`viraldirector` / `commerceproduction` / `cliprender`、`video_replication` 同事务切换与 SSE 续传、`shop_script` 33 技能 + 16 导演法、`shop_works` 7 源聚合 + `selection-guard` 均绿；`BootstrapCommerceRuntime` 租约退款与停机排空通过） | 本机 Homebrew `ffmpeg` 缺 `libass`/`libfreetype` 及本机 Chromium cask 损坏，Linux 容器内 Noto CJK 中文字幕渲染与实机 Whisper 联调已登记 `pending-test.mdx` |
| **QA-05**：120 套工作流、抖音爆款与营销扩展 | `CE-029` | **自动化通过**（120 套内嵌工作流克隆脱敏与审核、`douyin` 无 Key 降级与 410 Range 代理、`marketing` 9 平台适配 + 30m 离线超时防雪崩、`marketing_device` SHA-256 Token + CAS 409 + 隔离 CORS、`Caelum Marketing Assistant` ZIP 零品牌违规） | Chrome 开发者模式实机加载扩展与 9 平台真机发布已登记 `pending-test.mdx` |
| **QA-06**：全链路计费对账、资源引用保护、品牌清零与文档同步 | `CE-050`~`CE-054` | **全部通过**（`TestCommerceBillingE2E` `-race` 6 场景零误差；`CommerceResourceReferences` + `purge=true` 强保护 + 孤儿清理 `-race` 全绿；展示层/扩展品牌扫描 0 命中；6 语 `i18n:check` 13293 词条全绿；5 份专题文档同步完成） | 紧急回滚能力验证：关闭 `feature_availability` 对应开关即时拦截写请求，历史作品/剧本/项目保持只读可见与可导出 |

---

## 5. 本地未覆盖项（由 CI 与预发环境兜底）

1. **Payment plugin artifacts**：Docker 双架构构建由 CI 执行；
2. **PostgreSQL / Redis 依赖用例**：本机未启动真实 PostgreSQL 17 / Redis 服务，对应 5 个后端集成子测试跳过，由 CI 兜底；
3. **完整 `backend/Dockerfile` 镜像构建与 `4g`/`6g` 内存压测**：本机 Alpine CDN 受限，静态校验与 `docker-compose.deploy.yml` 配置检查已通过，完整构建与容器内 `libass`/`drawtext` + Noto Sans CJK SC 字幕抽帧留待目标 Linux 环境/CI 验证；
4. **真机浏览器与 Chrome 扩展实测**：详见 [pending-test.mdx](../../docs/content/docs/progress/pending-test.mdx)。

---

## 6. 交付与上线操作 Checklist

- [x] `feat/caelum-commerce` 工作区干净，所有临时工作树与临时分支已清理
- [x] 主工作区（`main @ ea55d171f`）未受任何修改或污染
- [x] 全部 5 份专题文档与本验收报告已同步入库
- [x] 完成一轮「研发模式」跨模型独立验尸、先后端后前端 8 张细粒度补齐卡（`GAP-B1`~`B4` + `GAP-F1`~`F4`）与 `Deepseek轮回组 high` 全量自动化 + 真实隔离后端 E2E 冒烟验收
- [x] 完成本机真机 Google Chrome 159 全路由（后台 13 页 + 前台 15 页 + 暗色模式 + 熔断只读态 + 30 张 1440×900 截帧视觉审查）UI 级别验收与 `UI-FIX-1`/`UI-FIX-2` 闭环回归
- [ ] 待用户审查确认后：先 `git fetch` 并将 `feat/caelum-commerce` rebase 到最新 `origin/main`，重跑 `bun scripts/verify-before-push.mjs` 后再由用户授权推送与触发 CI

---

## 7. 研发模式跨模型独立审计、缺口闭环与 QA 实测增补（`@ e425c4e70`）

为防止“单测全绿但半成品/前后端脱节”，在初始 54 卡合并后严格按「研发模式」追加执行了跨模型三权分立闭环：

1. **4 路只读深度验尸（Claude Code `gpt-6.3-astra high`）**：对照全部 54 张任务卡静态反查出 8 项 P0、27 项 P1 与若干 P2 真实缺口（含视频分析收费却跑模板、3:1 补白图覆写 `referenceVideos`、混合模型报价与时长参数错配、调度绑定/取消竞态、周期分析租约回收缺失、剧本先结算后落盘、`purge=true` 漏保活跃 Run 已成功分段、普通 `EcommerceExecution` 缺终态同步、`ecommerce_agent.go` 残留 `FeatureImageWorkbench`、作品库发营销台参数错配、剧本发成片返回结构错配、视频 Agent 后台 6 子区持久化与三键冲突、自动 i18n 明显误译等）。
2. **先后端补齐 + 独立 Review（Claude Code `gpt-6.3-astra high`）**：拆为 4 张零文件重叠后端卡 `GAP-B1`~`GAP-B4`，逐卡独立 Review 打回修正后合并冻结后端契约并挂接绑定后同步补偿（合并后 `internal/app -race` 307s 全绿）。
3. **后前端补齐（Antigravity `Gemini Helium (High)`）+ 独立 Review（`gpt-6.3-astra high`）**：基于已冻结后端源码拆为 4 张前端卡 `GAP-F1`~`GAP-F4`，全部经独立 Review 打回修正后合并（含 `glossary.json` 73 项误译覆写与 6 语 `i18n` 收口至 `13400/13400, missing=0, stale=0`）。
4. **独立 QA 全量验收（Claude Code `group/deepseek[1m]` / `Deepseek轮回组 high`）**：
   - **QA-A（自动化门禁，`QA_A_VERDICT: PASS`）**：
     - `backend/internal/production/` 改动 `0` 行；品牌词 `meiye|美业` `0` 命中；电商后端 `FeatureImageWorkbench|FeatureVideoWorkbench` `0` 命中；`待补齐|未持久化|electrician|Elektriker|électricien|Check and lock the file` `0` 命中；扩展 ZIP `files=27, zipBytes=46637, violations=0`；
     - 前端：`i18n:check` 6 语 `13400/13400`、`check-changed-formatting.mjs`（vs `main`）、`tsc --noEmit`、`eslint src test`、全量 `bun run test`（**`4016 pass / 0 fail`** across 606 files）、`vite build`（9.94s）全部 PASS；
     - 后端：`gofmt -l .` 空、`golangci-lint` `0 issues`、15 个非 `app` 核心/域包全部 PASS、`internal/handler` 电商套测 PASS（10.98s）、`internal/app -race -timeout 40m` 电商/计费/资源/复刻全集 **`180 PASS / 0 FAIL / 1 SKIP`**（607.47s，零数据竞争）。
   - **QA-B（隔离真实后端全链路 HTTP + 落库冒烟，`QA_B_VERDICT: PASS`）**：
     - 在隔离数据目录与端口 `18089` 真实编译启动 `cmd/server`，执行 **90 项实时 HTTP + SQLite 落库校验，`hardFailures=0`**：覆盖 `GET /api/health`（`127/5/7, ready=true`）、`commerce-health` CLI、首位管理员注册与登录、7 项开关默认全关→热切全开且原生工具箱保持关闭解耦、`agent-readiness`、视频 Agent 后台 6 子区读写与 `/capabilities` 实时联动、3 知识库键（`model` 10 / `replication` 9 / `script` 49）覆写隔离与还原、120 工作流克隆、抖音爆款无 Key 静默降级、详情页规划与 execution 查询、剧本目录（33 技能 + 16 导演法）与角色落库、统一作品库与顶栏活跃作业、成片 `clearBgm: true` 持久化清空、营销活动/设备配对码/扩展 ZIP（魔数 `PK`）与扩展 CORS 禁 `ACAC` / 主站拒扩展 Origin、紧急关闭 5 开关实时 403 拦截与历史只读存活；结束时已彻底停机并清理全部临时目录。
   - **透明披露边界**：`ttsLogicalModelId` 与 `voiceCloneChannelModelId` 已完成后台读写持久化，因当前尚无独立外部 TTS/声音克隆供应商接入，执行链暂不消费该两字段；Linux 容器内 `libass`/`drawtext` + Noto Sans CJK SC 字幕抽帧与真实上游 API Key 联调仍保留在 `pending-test.mdx` 供预发环境复核。

---

## 8. 本地真机 Chrome UI 级别验收与视觉缺陷闭环（`@ b4a49c5b9`）

在隔离编译后端（`127.0.0.1:18089`，SQLite 隔离目录）+ 同源代理前端（`127.0.0.1:15173`，Vite）上，严格按「研发模式」由 `Deepseek轮回组 high` 驱动本机真实 Google Chrome 159（CDP，1440×900）执行全量 UI 验收，并由只读视觉审查子代理逐帧审阅全部 30 张真实截图：

1. **首轮真机 Chrome UI + 30 帧视觉巡检发现**：
   - 功能、网络与写操作刷新持久化全绿（后台 13 页 157 次 API + 前台 15 页 207 次 API 全部 200/304，0 破图、0 白屏、0 ErrorBoundary、0px 水平溢出），但视觉审查与控制台监听精准捕获 **2 项 P1 真实 UI 缺陷**、**8 项 P2 视觉/排版缺陷** 及 **14 条 AntD v6 弃用 `console.error`**：
     - **P1-1**：浅色模式默认 `<Tag>` 黑底黑字不可读（`/shop/detail` 商品图计数与 `/shop/works` 抖音直发包装抽屉 3 处计数徽章）——实锤根因为 `web/src/lib/app-theme.ts` 在 classic 皮肤下显式写入 `colorBgContainer: undefined` 等键，触发 AntD v6.5.1 `FastColor.onBackground(undefined)` 计算出 `#000000`。
     - **P1-2**：`/shop/covers` 默认主标题不可见 + 红色安全区文字压蓝框 + 封面导出 `leafer.export()` 因未装 `@leafer-in/export` 返回 `undefined` —— 独立 Review 揪出真实根因：`leafer-ui` 的 `lineHeight: { type: "percent", value: 120 }` 按倍率算成 `120 × 30px = 3600px` 将标题推出画布外。
     - **P2**：后台顶栏折行与搜索框偏位、右下角悬浮 Agent 遮挡后台操作按钮、任务页 KPI 暴露英文表名、前台 4 页卡片/切换条间距与弹窗 `showCount` 重叠、商业化前后台 5 类 AntD v6 弃用告警。
2. **研发模式闭环修复（`Gemini Helium (High)` 开发 × 独立 `gpt-6.3-astra high` 只读 Review）**：
   - **`UI-FIX-2`（后台 + 全局主题，2 轮 Review `APPROVE` 后合并）**：修复 `web/src/lib/app-theme.ts` 条件展开根治全站浅色 `<Tag>`；在 `/admin` 路由隐藏 `GlobalAgentPanel` 且不改写 `localStorage` 停靠偏好（补充真实 store 状态回归测试）；移除移动端后台无效 Agent 入口、中文化任务 KPI 与筛选文案、修复顶栏与搜索框对齐；`AppModal`/`AppDrawer` 兼容转换并清理后台 AntD v6 弃用属性。
   - **`UI-FIX-1`（前台 P1/P2，3 轮 Review `APPROVE` 后合并）**：修复 Leafer `lineHeight: 1.2` + `strokeAlign: "outside"`；新增离屏 Canvas 2D 封面导出（`cover-export.ts`，等待字体就绪、无辅助线、已配置图片加载失败拒绝导出不静默缺图）；8 种内置比例按安全区重算默认布局并保留草稿默认布局识别（零重叠零越界）；详情/剪辑计数徽章改用双主题高对比度语义 token（超限态 WCAG AA `5.91:1`/`8.78:1`）；修复首页/生图/视频/剧本 4 处间距重叠与前台 AntD v6 弃用属性。
   - 同步 6 语种词条（`13402/13402, missing=0, stale=0`）。
3. **最终回归复测（`Deepseek轮回组 high` + 只读视觉回归审查）**：
   - **静态与单测**：`i18n:check`（13402/13402）、变更格式、`tsc --noEmit`、`eslint`、`vite build`（11.44s）5/5 通过；全量 `bun run test` **`4038 pass / 0 fail`**（608 文件，新增 22 项回归用例）。
   - **Track 1（后台 13 页 + 写操作持久化 + 暗色）**：`ok: true, failures: 0`，**0 条 `console.error`**（原 7 条告警全部清零）。
   - **Track 2（前台 15 页 + 暗色 + 熔断只读锁 + 写操作持久化）**：`ok: true, failures: 0`，**50/50 断言全过**（SectionA 27/27、SectionB 6/6、SectionC 17/17，220 次 API 全 200/304），商业化代码 0 条 `console.error`。
   - **封面真实导出专项（`/shop/covers`）**：切换抖音 9:16（`1080×1920`）→ 点击「导出无辅助线 PNG」→ 弹出 `已导出无辅助线PNG封面（1080×1920）`，`problems=[]`、`bodyHasUndefined=false`。
   - **19 张修复后真机截图逐帧视觉回归**：前台 10/10 全 PASS（2 项 P1 100% 解决），后台 8/9 PASS（悬浮 Agent 遮挡全页消除）。
   - **透明记录残余极轻微 P2**：
     1. `/shop/canvas` 复用的既有上游自由画布组件（`web/src/components/canvas/art-critique/ai-art-critique-modal.tsx`、`toolbars/toolbar-settings-modal.tsx`）残留 1 条 `Modal destroyOnClose` 弃用告警（非本次商业化新增代码）；
     2. `03-admin-ecommerce-workflows.png` 在 1440px 宽度下顶栏分段器末尾「官方预置模板管理 (120)」右侧轻微裁切为 `(1`，不影响点击与功能。
   - 验收完成后已关闭隔离前后端服务进程并清理隔离二进制与临时 SQLite 数据目录。

---

## 9. 真实上游模型全链路联调与 `LIVE-FIX-B1` 缺陷闭环（`@ a59249325`）

在隔离环境（`127.0.0.1:18089` + `127.0.0.1:15173`）接入三组真实上游渠道（生图 `api.lowseek.ai` / `gpt-image-2.6-flare`；视频 `ai.wulusai.com` / `kling-v4.0`，按次计费 `0.132/次` 即 `132,000` microcredits；多模态文本本机网关 `group/deepseek`）执行真实生成、落库、计费结算、异常退款与真机浏览器回显验收：

1. **真实上游首轮全链路实测与暴露的真实 P0/P1 缺陷**：
   - **生图（`gpt-image-2.6-flare`）**：商业主图生成（48.1s，`succeeded`，`50,000` microcredits 精确结算）与详情页调研+5 屏规划+首屏真实出图（45.1s，`succeeded`，`50,000` microcredits 精确结算）均 PASS。
   - **脚本与多平台营销改写（`group/deepseek`）**：商业脚本 7 镜头结构化生成（49.3s，结算 `851` microcredits）与小红书/抖音双平台改写（13.6s，报价 `431`、实扣 `217`、自动退差 `214` microcredits）均 PASS。
   - **多模态参考视频抽帧分析（`group/deepseek`）**：6 帧真实抽帧视觉分析成功产出 2404 字符结构化分镜并结算 `10,000` microcredits；同步验证了超时失败路径 100% 自动退还 `10,000` microcredits。
   - **真实上游视频生成（`kling-v4.0`）暴露 P0 致命缺陷**：上游 `kling-v4.0` 在 ~7 分钟真实生成视频成功并回传后端后，后端在 `mediaStage: "register"` 阶段失败并产生 `uncertain` 计费单——根因为 `backend/internal/app/task_media_assets.go` 的 `mediaTaskProject` 未识别 `VideoReplicationProject`；同时暴露出 3 项关联 P0/P1：媒体恢复成功后复刻分段/电商执行停留在 `failed`、非参考视频模型（如 `kling-v4.0` / `newapi`）对已有参考视频项目强制附带 `referenceVideos` 导致报价被拒、以及多帧推理分析 60s 默认超时偏紧。
2. **按研发模式完成 `LIVE-FIX-B1` 修复与 3 轮独立只读 Review（`cd62590b4` → `2ae85922c` → `a59249325`）**：
   - 由隔离工作树 `gpt-6.3-astra high` 完成修复、返工并执行专项 Go `-race` 与隔离 PostgreSQL 锁竞争测试；经 3 轮独立只读 `gpt-6.3-astra high` Review（前两轮精准揪出恢复与旧失败快照并发竞态、后台补偿缺口、预上传插件 `coolhs-wan3-relay` 探测回归、参考时长准入与额度配置 fail-closed 等问题），第 3 轮复核确认 **`APPROVE`（P0 = 0，P1 = 0）** 后合并回 `feat/caelum-commerce`。
3. **修复后真机实测闭环（零重复计费直接恢复真实 Kling v4.0 成片）**：
   - 重建隔离后端并挂载同一实测 DB，对原 `mediaStage: "register"` 失败的真实 Kling v4.0 任务触发 `POST /api/tasks/:id/recover-media`：
     - 任务直接恢复为 `succeeded`（`mediaStage: "completed"`），关联复刻分段与 Run 自动收敛为 `succeeded`（产出真实 `outputResourceId`）；
     - 实测下载落库文件经 `ffprobe` 确认为完整有效的 **1.48 MB 1280×720 24fps 5.04s H.264 + 音频 MP4**；
     - 8 笔真实上游计费单全量对账：**6 笔 `settled` + 2 笔异常自动 `refunded`（`0 uncertain`、`0 冻结残留`）**，其中 Kling v4.0 精确结算 `132,000` microcredits（`0.132/次`），钱包可用余额精确扣减 `243,068` microcredits（误差为 0）；
   - 已分析 3 秒参考视频项目使用 `kling-v4.0` 发起复刻报价：5 秒越界时间窗正确拦截 `400`，3 秒合法时间窗返回 `200` 精确报价 `132,000` microcredits；
   - 真机 Google Chrome 抽查 `/shop/works`、`/shop/video`、`/marketing`、`/admin/video-agent/overview`、`/admin/video-agent/tasks` 5 条路由：**0 Console Error、0 Page Error、0 HTTP 4xx/5xx、0 破图**，顶部积分实时回显 `1,299.76`；
   - **本地环境边界透明说明**：本机 macOS Homebrew `ffmpeg` 未编译 `libass`/`drawtext` 滤镜，抖音成片字幕/合规条烧录验证依赖生产 Alpine 容器镜像（`backend/Dockerfile`）；此外 `image_to_video` 在使用本地存储时需在生产环境配置 `CANVAS_PUBLIC_BASE_URL` 或对象存储 OSS 供上游拉取参考图。
   - 验收完成后已关闭全部隔离前后端进程，并彻底清除含测试渠道加密库、会话 Cookie、临时二进制与中间脚本的 `.local/tmp/live-*` 文件。
