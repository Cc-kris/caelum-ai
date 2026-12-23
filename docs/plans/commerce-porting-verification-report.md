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
   - **透明披露边界**：`ttsLogicalModelId` 与 `voiceCloneChannelModelId` 已完成后台读写持久化，因当前尚无独立外部 TTS/声音克隆供应商接入，执行链暂不消费该两字段；真机 Chrome 浏览器交互视觉抽检与 Linux 容器内 `libass`/`drawtext` + Noto Sans CJK SC 字幕抽帧仍保留在 `pending-test.mdx` 供预发环境复核。
