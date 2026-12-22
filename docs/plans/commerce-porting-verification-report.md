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
- [ ] 待用户审查确认后：先 `git fetch` 并将 `feat/caelum-commerce` rebase 到最新 `origin/main`，重跑 `bun scripts/verify-before-push.mjs` 后再由用户授权推送与触发 CI
