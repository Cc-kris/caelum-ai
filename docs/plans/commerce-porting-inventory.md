# Caelum AI Commerce 迁入基线与 Mye V11.2 包级差异映射清单（CE-001）

> 本文档为任务卡 **CE-001** 的唯一交付物，记录 `caelun-ai` 当前基线与只读参考仓库 `Mye V11.2`（`WMRBYY/Mye-e-commerce-Agents-full-process`）之间的精确包级差异、31 张新增持久化表与 4 张存量表增量列、前端路由与静态资源映射、原生锚点状态、`/api/*` 路由冲突扫描以及品牌残留替换清单。本文档不包含任何业务源码或迁移脚本修改。

## 1. 仓库基线快照

| 维度 | 实测值 | 说明 |
| --- | --- | --- |
| 目标仓库 `main` Commit | `ea55d171f2dd8539a455c9b675652fb83dbc5917` | 标题：`fix(release): 直接发送失败转排队时保留手动预算快照` |
| 当前工作树分支 / HEAD | `feat/ce-001` / `30841179041702f09b662180c80a2e9317c0d2f1` | 基于 `feat/caelum-commerce`，已合入 CE-003、CE-004、CE-005、CE-006、CE-007、CE-009、CE-011、CE-012、CE-014、CE-018 |
| `VERSION` | `v1.4.3` | 与任务卡基线一致 |
| `CurrentSchemaVersion`（实测） | **`127`** | 位于 `backend/internal/database/migrations.go:16`（任务卡标题简写为 `v128`，以代码实测 `127` 为准，主账本冻结不动） |
| `schemaMigrations` 数量 | `126` 项（版本范围 `v1`..`v127`） | 上游账本严格冻结，禁止向其中追加电商迁移项 |
| `yingceSchemaMigrations` 数量 | `5` 项 | `v1: official_assets`、`v2: official_asset_recommendations`、`v3: official_character_snapshots`、`v4: official_recommendation_consent`、`v5: membership_cards` |
| 独立电商迁移账本 | `caelum_commerce_schema_migrations`（`v1`..`v7`） | 已由 CE-011/CE-012 落地于 `backend/internal/database/caelum_commerce_bootstrap.go`，通过 `migrations.go:1505` 薄钩子 `migrateCaelumCommerceSchema(tx)` 挂载 |
| 参考仓库 `Mye V11.2` | `3fadf6807068849c25c3e9c308c217af79d67fe6` / `VERSION=V11.2` | 只读参考源，不直接覆盖任何现有文件 |

> **基线差异提示**：
> 1. 任务卡描述的 `CurrentSchemaVersion=128` 实为代码中的 `127`；所有后续任务卡均以 `127`（冻结）+ `caelum_commerce_schema_migrations v1~v7` 为准。
> 2. 工作树内 `web/node_modules` 为指向主仓 `node_modules` 的符号链接，仅用于本地执行 `bun run typecheck`，不纳入 Git 提交。

---

## 2. 后端域包 Diff 与重命名映射

### 2.1 存量 6 个后端域包 Diff 表

| 包路径 | Caelum 文件数 | Mye 文件数 | 相同 | 差异 | 仅 Caelum | 仅 Mye | 处理方式与关键差异 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `backend/internal/ecommerceagent` | 35 | 36 | 0 | 35 | 0 | 1 | **增量合并**：Mye 新增 `reference_planning.go`；其余 35 个文件均存在内容差异（含 `charge.go`、`contract.go`、`platform_knowledge.json`、`prompt_builders.go` 等），严禁整包覆盖，须保留 Caelum 现有计费与 Bug 修复边界。 |
| `backend/internal/ecommercecatalog` | 6 | 8 | 1 | 5 | 0 | 2 | **增量合并**：Mye 新增 `detail_topics.go`、`detail_topics_test.go`；`catalog.go`、`playbooks.go`、`data/LICENSE.txt`、`data/source.json` 存在差异。 |
| `backend/internal/ecommerceknowledge` | 5 | 5 | 1 | 4 | 0 | 0 | **增量合并**：差异文件为 `bundle.go`、`bundle_test.go`、`bundle/README.md`、`bundle/manifest.json`（保留 `//go:embed bundle/knowledge.json.gz`）。 |
| `backend/internal/ecommerceskills` | 19 | 19 | 9 | 10 | 0 | 0 | **增量合并**：差异文件为 `catalog.go`、`catalog.json`、`catalog_test.go`、`copywriting.go`、`product_analysis.go`、`refresh_seeds.py`、`skill.go`、`skills_test.go`、`source.go`、`visual_strategy.go`。 |
| `backend/internal/poselibrary` | 6 | 6 | 0 | 6 | 0 | 0 | **增量合并**：全部 6 个文件（`admin.go`、`catalog.go`、`files.go`、`importer.go`、`service.go`、`sync.go`）需配合 `library` 字段（姿势库/服装库复用）做增量合并。 |
| `backend/internal/production` | 23 | 24 | 0 | 23 | 0 | 1 | **严格保留短剧包不动 / 目标映射重命名**：在 Caelum 与 Mye 中 `internal/production` 均被全部 48 个短剧文件（47 个 `internal/app/drama_*.go`/`cloud_agent_drama_*.go`/`provider_drama_references*.go` + `internal/handler/drama_settings_presets_test.go`）引用；Mye 仅多出 `style_catalog_test.go`（74 行）与 `prompts.go`（`+1` 行差异）。工程红线：严禁修改 `backend/internal/production/`；若后续电商/视频剧本能力需要迁入 Mye `production` 域逻辑，必须独立落至 `backend/internal/commerceproduction/`。 |

### 2.2 5 个新增后端域包清单

| 目标包路径（Caelum） | Mye 源路径 | Mye 文件数 | 状态 | 内容摘要与重命名/迁移规则 |
| --- | --- | ---: | --- | --- |
| `backend/internal/videoparser` | `backend/internal/videoparser` | 30 | 待迁入 | 参考视频链接解析与平台适配（抖音、B站、快手、小红书、TikTok、YouTube、Instagram、微博、X、西瓜、视频号），含 `egress.go` SSRF 防护与 `browser*.go` 无头抓取；迁入时需清理 3 个文件中的旧标识（见 §6）。 |
| `backend/internal/videocompare` | `backend/internal/videocompare` | 4 | 待迁入 | 原片/成片分屏对比渲染（`render.go`、`aspect_test.go`、`render_test.go`、`stream_test.go`）。 |
| `backend/internal/viraldirector` | `backend/internal/viraldirector` | 42 | 待迁入 | 爆款导演知识库与技能 Markdown（`ancient_commerce.go`、`drama_commerce.go`、`formats.go`、`knowledge.go`、`structure.go` 及 `skills/` 下 36 个提示词文件）。 |
| `backend/internal/commerceproduction` | `backend/internal/production`（隔离映射） | 24（含隔离重命名） | 待按需隔离迁入 | 强制替换规则：`package production` → `package commerceproduction`，`import "yingce/backend/internal/production"` → `import "yingce/backend/internal/commerceproduction"`；绝不与短剧 `internal/production` 混用。 |
| `backend/internal/cliprender` | `backend/internal/cliprender` | 5 | 待迁入 | 成片渲染子进程管理与效果测试（`render.go`、`process_unix.go`、`process_windows.go`、`render_test.go`、`effects_test.go`）。 |

### 2.3 后端 `internal/app/` 增量文件概览（参考）

`internal/app/*.go` 实测：Caelum `910` 个，Mye `1362` 个，仅 Mye 存在 `464` 个（含测试文件）。按业务前缀归类如下（部分文件跨前缀计数）：

- `video_replication`：`138` 个
- `viral`：`80` 个
- `ecommerce`：`45` 个（含 `commerce` 关键词共 `51` 个）
- `studio`：`43` 个
- `shop_`：`27` 个（含 `clip` 关键词共 `30` 个）
- `douyin`：`16` 个
- `marketing`：`10` 个
- `bria`：`2` 个
- 其余（`cloud_agent_*`、`analytics_*`、`admin_*` 等）：`110` 个

`internal/handler/*.go` 实测 Mye 独占 `15` 个文件：
`admin_profile_moderation.go`、`canvas_template_routes.go`、`douyin.go`、`ecommerce_text.go`、`marketing.go`、`marketing_extension_bundle.go`、`shop_clip.go`、`shop_clip_knowledge.go`、`shop_clip_pricing.go`、`shop_workflow_routes.go`、`studio_assets.go`、`video_comparison_download.go`、`video_replication.go`、`video_replication_identification.go`、`yoru_assistant.go`。

---

## 3. 31 张新增表 + 4 张存量表增量列清单

> 以下全部模型与 `v1`~`v7` 迁移已在 CE-011/CE-012 落地于 `backend/internal/database/caelum_commerce_bootstrap.go` 与对应 `backend/internal/model/*.go` 中。`database.Models()` 与 `migrate-sqlite-postgres` 通过 `commerceModels()` 统一复用。

### 3.1 4 张存量表增量列（迁移 `v1` / `v2`）

| 存量表 / 模型 | 归属模型文件 | 迁移版本 | 新增列（字段 → 列名 / 默认值） | 索引与 SQLite/PG 说明 |
| --- | --- | --- | --- | --- |
| `pose_library_sources`（`PoseLibrarySource`） | `models_pose_library.go` | `v1` | `Library` → `library`（`size:24;not null;default:'pose'`，回填 `'pose'`） | `CREATE INDEX IF NOT EXISTS idx_pose_library_sources_library ON pose_library_sources (library)`（双库通用） |
| `pose_library_items`（`PoseLibraryItem`） | `models_pose_library.go` | `v1` | `Library` → `library`（`size:24;not null;default:'pose'`，回填 `'pose'`） | `CREATE INDEX IF NOT EXISTS idx_pose_library_items_visible_lib ON pose_library_items (library, enabled, status, system)`（双库通用） |
| `ecommerce_projects`（`EcommerceProject`） | `models_ecommerce.go` | `v2` | `SourceModule` → `source_module`（`size:32;not null;default:'ecommerce'`，回填 `'ecommerce'`）；`CoverResourceID` → `cover_resource_id`（`size:36`） | `CREATE INDEX IF NOT EXISTS idx_ecommerce_projects_source_module ON ecommerce_projects (source_module)`（双库通用） |
| `ecommerce_agent_runs`（`EcommerceAgentRun`） | `models_ecommerce_agent.go` | `v2` | `SourceModule` → `source_module`（`size:32;not null;default:'ecommerce'`，回填 `'ecommerce'`）；`SearchUsed` → `search_used`（`not null;default:false`，回填 `false`） | 无新增复合索引 |

### 3.2 31 张新增业务表（迁移 `v2`~`v7`）

| # | 表名 | 模型名 | 归属模型文件 | 迁移版本 | 关键索引与 SQLite/PG 差异索引 |
| ---: | --- | --- | --- | --- | --- |
| 1 | `ecommerce_executions` | `EcommerceExecution` | `ecommerce_execution.go` | `v2` | `idx_ecommerce_exec_user_status(user_id, status)`、`user_id`、`status` |
| 2 | `shop_batch_jobs` | `ShopBatchJob` | `ecommerce_execution.go` | `v2` | `uniqueIndex: idx_shop_batch_job_idem(user_id, idempotency_key)`、`idx_shop_batch_job_user_status(user_id, status)` |
| 3 | `shop_batch_items` | `ShopBatchItem` | `ecommerce_execution.go` | `v2` | `uniqueIndex: idx_shop_batch_item_row(batch_id, row_index)`、`idx_shop_batch_item_batch_status(batch_id, status)` |
| 4 | `shop_workflow_submissions` | `ShopWorkflowSubmission` | `models_shop_workflow.go` | `v3` | `idx_shop_wf_sub_user_created(user_id, created_at)`、`idx_shop_wf_sub_status_featured(status, featured)` |
| 5 | `shop_workflow_catalog_states` | `ShopWorkflowCatalogState` | `models_shop_workflow.go` | `v3` | 主键/常规字段索引（`models_shop_workflow.go` 共 10 个索引字段） |
| 6 | `video_replication_projects` | `VideoReplicationProject` | `models_video_replication.go` | `v4` | `idx_vr_proj_user_updated(user_id, updated_at)` |
| 7 | `video_replication_analyses` | `VideoReplicationAnalysis` | `models_video_replication.go` | `v4` | `idx_vr_analysis_status_lease(status, lease_expires_at)` |
| 8 | `video_replication_runs` | `VideoReplicationRun` | `models_video_replication.go` | `v4` | `uniqueIndex: idx_vr_run_idem(user_id, idempotency_key)`；**双库差异部分唯一索引**：`idx_video_replication_run_active(project_id)` — SQLite 使用 `WHERE is_active = 1`，PostgreSQL 使用 `WHERE is_active = true` |
| 9 | `video_replication_segments` | `VideoReplicationSegment` | `models_video_replication.go` | `v4` | `uniqueIndex: idx_vr_seg_version(run_id, segment_index, version)`；**双库差异部分唯一索引**：`idx_vr_seg_active(run_id, segment_index)` — SQLite 使用 `WHERE is_active = 1`，PostgreSQL 使用 `WHERE is_active = true` |
| 10 | `video_replication_run_events` | `VideoReplicationRunEvent` | `models_video_replication.go` | `v4` | `idx_vr_run_events_run_id(run_id)` |
| 11 | `video_replication_voices` | `VideoReplicationVoice` | `models_video_replication.go` | `v4` | 常规字段索引 |
| 12 | `shop_script_projects` | `ShopScriptProject` | `models_shop_script.go` | `v5` | `idx_shop_script_proj_user_updated(user_id, updated_at)` |
| 13 | `shop_script_characters` | `ShopScriptCharacter` | `models_shop_script.go` | `v5` | 常规外键索引 |
| 14 | `shop_clip_projects` | `ShopClipProject` | `shop_clip.go` | `v5` | `idx_shop_clip_proj_user_updated(user_id, updated_at)` |
| 15 | `shop_clip_resources` | `ShopClipResource` | `shop_clip.go` | `v5` | `idx_shop_clip_res_proj_order(project_id, sort_order)` |
| 16 | `shop_clip_attempts` | `ShopClipAttempt` | `shop_clip.go` | `v5` | `idx_shop_clip_att_proj_status(project_id, status)`、`idx_shop_clip_att_status_lease(status, lease_expires_at)` |
| 17 | `douyin_hot_items` | `DouyinHotItem` | `douyin.go` | `v6` | `uniqueIndex: idx_douyin_hot_external(external_id)`、`idx_douyin_hot_list(blocked, category, published_at)` |
| 18 | `douyin_hot_analyses` | `DouyinHotAnalysis` | `douyin.go` | `v6` | `uniqueIndex(item_id)` |
| 19 | `douyin_sync_configs` | `DouyinSyncConfig` | `douyin.go` | `v6` | `uniqueIndex(category)` |
| 20 | `douyin_sync_runs` | `DouyinSyncRun` | `douyin.go` | `v6` | 常规字段索引 |
| 21 | `douyin_user_bookmarks` | `DouyinUserBookmark` | `douyin.go` | `v6` | `uniqueIndex: idx_douyin_bookmark_user_item(user_id, item_id)` |
| 22 | `marketing_platform_configs` | `MarketingPlatformConfig` | `models_marketing.go` | `v7` | `uniqueIndex(platform_key)` |
| 23 | `marketing_model_settings` | `MarketingModelSetting` | `models_marketing.go` | `v7` | `uniqueIndex(scope)` |
| 24 | `marketing_campaigns` | `MarketingCampaign` | `models_marketing.go` | `v7` | `idx_mkt_campaign_user_updated(user_id, updated_at)` |
| 25 | `marketing_assets` | `MarketingAsset` | `models_marketing.go` | `v7` | 常规字段索引 |
| 26 | `marketing_platform_drafts` | `MarketingPlatformDraft` | `models_marketing.go` | `v7` | `uniqueIndex: idx_mkt_draft_campaign_platform(campaign_id, platform_key)` |
| 27 | `marketing_devices` | `MarketingDevice` | `models_marketing.go` | `v7` | `uniqueIndex(token_hash)`、`idx_mkt_device_user_status(user_id, status)` |
| 28 | `marketing_device_pairings` | `MarketingDevicePairing` | `models_marketing.go` | `v7` | `uniqueIndex(code)`、`idx_mkt_pairing_status_exp(status, expires_at)` |
| 29 | `publish_schedules` | `PublishSchedule` | `models_marketing.go` | `v7` | `idx_pub_sched_user_time(user_id, scheduled_at)`、`idx_pub_sched_status_time(status, scheduled_at)` |
| 30 | `publish_jobs` | `PublishJob` | `models_marketing.go` | `v7` | `idx_pub_job_device_status(device_id, status)` |
| 31 | `publish_job_logs` | `PublishJobLog` | `models_marketing.go` | `v7` | 常规字段索引 |

> **SQLite / PostgreSQL 迁移兼容性结论**：`createActiveUniqueIndex` 在 `caelum_commerce_bootstrap.go:130-140` 已按 `tx.Dialector.Name() == "postgres"` 自动切换布尔字面量（`is_active = true` vs `is_active = 1`）。其余 29 张表使用 GORM 标准标签索引，大文本字段统一 `type:text`，无 PostgreSQL 专属 `jsonb` 强依赖，双库兼容。

---

## 4. 前端路由与静态资源映射表

### 4.1 路由映射表（13 条主要新路由 + 存量 `/ecommerce` + 后台路由）

对比 `web/src/router.tsx`：Caelum 共 `96` 条路由，Mye 共 `111` 条路由。

| 类别 | 路由路径 | Mye 源模块 | 迁入策略 |
| --- | --- | --- | --- |
| 存量保留 | `/ecommerce` | `web/src/pages/ecommerce`（Caelum 71 文件 / Mye 156 文件） | 增量合并并保留现有权限、路由与计费边界 |
| 新路由 1 | `/shop` | `web/src/pages/shop` | 迁入电商工作台总入口（Caelum 不改变 `/` 默认重定向，按产品策略挂接） |
| 新路由 2 | `/shop/*` | `web/src/pages/shop` | 迁入电商子功能（脚本/剪辑/复刻/工作流等） |
| 新路由 3 | `/shop/canvas` | `web/src/pages/shop` | 迁入电商画布列表（注意与 `/canvas` 路径守卫解耦，已在 CE-003 落地 `commerce-route-scope.ts`） |
| 新路由 4 | `/shop/canvas/:id` | `web/src/pages/shop/shop-project-entry` | 迁入电商画布项目详情 |
| 新路由 5 | `/marketing` | `web/src/pages/marketing` | 迁入营销工作台（用户端） |
| 新路由 6 | `/marketing/:tab` | `web/src/pages/marketing` | 迁入营销工作台子标签页 |
| 新路由 7 | `/guide/canvas` | `web/src/pages/guide` | 评估按需迁入（含 2 个文件命中旧品牌词，迁入须替换） |
| 新路由 8 | `/works/:id` | `web/src/pages/works` | 评估按需迁入模板作品页（无旧品牌词命中） |
| 新路由 9 | `/admin/ecommerce/workflows` | `web/src/pages/admin/shop-workflows-page.tsx` | 迁入工作流审核管理（CE-009 导航分组已预留） |
| 新路由 10 | `/admin/ecommerce/douyin` | `web/src/pages/admin/douyin-page.tsx` | 迁入抖音爆款中心管理 |
| 新路由 11 | `/admin/ecommerce/features` | `web/src/pages/admin/ecommerce-features-page.tsx` | 迁入电商功能开关管理 |
| 新路由 12 | `/admin/video-agent/:section`（含 `/admin/video-agent` 重定向） | `web/src/pages/admin/video-replication-page.tsx` | 迁入视频复刻管理（`ecommerce/video`、`video-replication` 保持兼容跳转） |
| 新路由 13 | `/admin/marketing-workbench`（含 `/admin/marketing` 重定向） | `web/src/pages/admin/marketing-workbench-page.tsx` | 迁入营销工作台后台配置 |
| 后台附属 | `/admin/garment-library` | `web/src/pages/admin/pose-library/garment-library-page.tsx` | 迁入服装库管理（复用 `poselibrary` + `library='garment'`） |
| 非核心/可选 | `/privacy`、`/admin/template-reviews`、`/admin/profile-moderation`、`/admin/settings/storage-quota`、`/admin/settings/yoru` | 对应页面 | 暂不强制迁入；`/admin/settings/yoru` 与小影命名体系无关，遵循 CE-007 无损隐藏策略 |

### 4.2 静态资源与共享 JSON 清单

#### 前端 `web/public/` 静态资源对比

| 目录 | Caelum 文件数 | Mye 文件数 | 仅 Mye | Mye 体积 | 迁入与风险说明 |
| --- | ---: | ---: | ---: | ---: | --- |
| `web/public/commerce/` | 51 | 330 | 279 | 48.97 MB | 增量补齐 279 个资源文件；品牌词扫描 `0` 命中 |
| `web/public/commerce-workflows/` | 0 | 240 | 240 | 22.05 MB | 全量新增；品牌词扫描 `0` 命中 |
| `web/public/commerce-fonts/` | 0 | 4 | 4 | 23.67 MB | 全量新增（成片字幕/海报字体）；品牌词扫描 `0` 命中 |
| `web/public/shop-covers/` | 0 | 11 | 11 | 0.17 MB | 全量新增；品牌词扫描 `0` 命中 |
| `web/public/ecommerce-models/` | 14 | 14 | 0 | 28.02 MB | **文件集完全一致**，无需重复拷贝 |
| `web/public/home-showcase/`、`login-showcase/`、`inspiration-thumbs/`、`assets/` | 0 | 72 / 5 / 23 / 162 | 全部 | 118.35 MB | 属于 Mye 站点展示素材，**默认不迁入** |

#### 后端共享 JSON 文件与根 `Dockerfile` 核查

Mye `backend/internal/` 较 Caelum 多出 `5` 个 JSON 文件（Caelum 21 个，Mye 26 个）。经全量检索 `//go:embed`，**全部 5 个新增 JSON 均为编译期嵌入**，运行时不读取磁盘路径：

| Mye 新增 JSON 路径 | 加载方式 | 位置 | 根 `Dockerfile` 是否需新增 `COPY` |
| --- | --- | --- | --- |
| `backend/internal/app/bria_api_catalog.json` | `//go:embed bria_api_catalog.json` | `bria_api_catalog.go:10` | **否**（随 Go 二进制嵌入；仅前端构建阶段读取的 JSON 才需在根 `Dockerfile` `COPY`） |
| `backend/internal/app/github_director_skills.json` | `//go:embed github_director_skills.json` | `studio_github.go:10` | **否** |
| `backend/internal/app/shop_clip_knowledge/knowledge.json` | `//go:embed shop_clip_knowledge/knowledge.json` | `shop_clip_knowledge.go:22` | **否** |
| `backend/internal/app/studio_catalog.json` | `//go:embed studio_catalog.json` | `studio_catalog.go:34` | **否** |
| `backend/internal/app/studio_github_routes.json` | `//go:embed studio_github_routes.json` | `studio_github.go:46` | **否** |

> 根 `Dockerfile` 第 21-24 行已包含 `platform_knowledge.json`、`appearance_theme_packs.json`、`agent_workspace_pages.json`、`video_model_presets.json`。`backend/Dockerfile` 通过 `COPY backend ./` 全量拷贝源码进行构建，已覆盖全部 `//go:embed` JSON。
> 若需对齐 Mye 的可选视频解析工具链，`backend/Dockerfile` 需注意 Mye 额外安装了 `tini`、`font-noto-cjk-extra`、`tesseract-ocr-data-chi_sim`、`tesseract-ocr-data-eng` 及可选 `python3` + `yt-dlp` venv（CE-018 已合入基础 `chromium`/`python3`/`fontconfig`/`font-noto-cjk`，后续按解析需求补齐）。

---

## 5. API 路由冲突扫描（`/api/*`）

对比 `backend/internal/handler/*.go` 路由注册实测：Caelum `759` 条，Mye `918` 条，仅 Mye 存在 `176` 条（电商/视频/抖音/营销/工作流/成片/姿势库/工作室相关共 `130` 条）。

### 5.1 冲突检测结论

| 检查项 | 结果 | 说明 |
| --- | --- | --- |
| 同方法 + 规范化路径 参数名/处理函数冲突 | **0 项冲突** | 全部交集路由路径与参数名一致 |
| Mye 参数路由遮蔽 Caelum 静态路由 | **0 项冲突** | 无 `:param` 覆盖 Caelum 既有静态路径 |
| Mye 独占路由按模块分布（重点） | `130` 条 | `video_replication.go` (57)、`marketing.go` (44)、`ecommerce.go` (8)、`shop_clip.go` (6)、`shop_workflow_routes.go` (5)、`yoru_assistant.go` (4)、`studio_assets.go` (2)、`user_data.go` (2)、`ecommerce_text.go` (1)、`shop_clip_knowledge.go` (1) |
| **标红需决策/改名路由** | `4` 条 `/yoru/*` | `yoru_assistant.go` 注册的 `GET /public/yoru`、`GET /admin/settings/yoru`、`PUT /admin/settings/yoru`、`POST /yoru/messages` 绑定 Mye 品牌助手，**不迁入**（若后续需要通用助手配置应改用 Caelum 命名空间） |
| 抖音路由注册核查 | 需注意前缀 | `handler/douyin.go` 使用动态 `base` 变量注册 `GET <base>/:board/:id/play`（主列表路由通过 `Register*` 在组合根挂载），迁入时需确认挂载在 `/api/douyin` 与 `/api/admin/douyin` 且不与 `/api/ecommerce` 冲突 |

---

## 6. 原生锚点文件清单与改动状态

| 类别 | 锚点文件 | 总行数 | 改动上限建议 | 当前 `feat/caelum-commerce` 状态 |
| --- | --- | ---: | --- | --- |
| 后端骨架 (1/5) | `backend/internal/database/migrations.go` | 1803 | ≤ 25 行薄钩子 | **已落地（CE-011）**：仅挂载 `migrateCaelumCommerceSchema(tx)` 与状态字段 |
| 后端骨架 (2/5) | `backend/internal/database/caelum_commerce_bootstrap.go` | 312 | 新增独立文件 | **已落地（CE-011/CE-012）**：含 31 模型列表与 `v1`~`v7` 迁移 |
| 后端骨架 (3/5) | `backend/internal/repository/resource_reference.go` | 627 | ≤ 60 行 | 待接入（须覆盖全部新增表资源引用防误删检查） |
| 后端骨架 (4/5) | `backend/cmd/migrate-sqlite-postgres/main.go` | 542 | ≤ 30 行 | 待复核（须通过 `database.Models()` 覆盖全部 31 张新表） |
| 后端骨架 (5/5) | `backend/internal/service/aliases_*.go` | — | 仅再导出 | 已部分落地（`aliases_consts.go`、`aliases_types.go`） |
| 运行时准入 (1~5) | `backend/internal/platform/feature_availability.go` 等 | 356 | ≤ 100 行 | **部分落地（CE-014）**：电商功能开关与任务创建解耦已接入；批次调度器 `commerce_runtime.go` 待迁入（禁撞 `ActiveTaskLimit=5`） |
| 存量模型 (1~3) | `models_pose_library.go`、`models_ecommerce.go`、`models_ecommerce_agent.go` | — | 各 ≤ 10 行增量列 | **已落地（CE-012）** |
| 前端壳体/开关 | `user-layout.tsx`、`caelum-app-shell.tsx`、`caelum-top-nav.tsx`、`commerce-sidebar-nav.tsx`、`creation-history-sidebar.tsx`、`admin-shell.tsx`、`admin-commerce-nav.tsx`、`commerce-route-scope.ts`、`admin-return-route.ts`、`workspace-routes.ts`、`user-data.ts`、`canvas-cloud-agent-panel.tsx` 等 | — | 模块化新增为主 | **主体已落地（CE-003~CE-009）**；待接入 `router.tsx` 新路由与页面组件 |
| 部署配置 (1~4) | `Dockerfile`、`backend/Dockerfile`、`docker-compose.deploy.yml`、`nginx.conf` | — | ≤ 40 行/文件 | **部分落地（CE-018）**：工具链、环境变量与定向流代理已合入；`Dockerfile` 无需因 5 个嵌入 JSON 增改 |

---

## 7. 旧品牌词残留扫描与替换清单（Mye V11.2）

正则扫描：`meiye|美业|\bmye\b|yoru`（忽略大小写）。

| 目录 | 文件名命中 | 内容命中文件数 | 总匹配数 | 代表样本与替换要求 |
| --- | ---: | ---: | ---: | --- |
| `extensions/meiye-marketing-assistant/` | **34** | **25** | **188** | 目录名、manifest、zip 文件名及脚本注释全部须重命名为 `caelum-marketing-assistant` / `Caelum` |
| `web/src/pages/marketing/` | 0 | 7 | 22 | `extension-pairing-modal.tsx:65/111/162/167/281/297` 等须替换包名与展示文案 |
| `web/src/pages/shop/` | 0 | 11 | 17 | `detail-handoff.ts:9` 的 `localStorage` 前缀 `meiye.shop.detail.handoff:` 须改为 `caelum.shop.detail.handoff:` |
| `web/src/pages/ecommerce/` | 0 | 4 | 10 | `agent-feed.tsx:81` 类名 `commerce-yoru-glow` 等须去除旧助手标识 |
| `web/src/pages/guide/` | 0 | 2 | 5 | `canvas-guide.tsx:202`、`canvas-guide-figures.tsx:480` |
| `backend/internal/videoparser/` | 0 | 3 | 5 | `browser.go:81/105` 临时目录前缀 `meiye-browser-*`、`douyin_channels_test.go:336` 测试域名、`platforms_test.go:264` 测试连接串 |
| `web/src/pages/drama/` | 0 | 1 | 1 | `drama-composer.tsx:50` |
| `web/public/commerce*` & `shop-covers/` | 0 | 0 | 0 | 无命中 |
| `backend/internal/{viraldirector,videocompare,cliprender}` | 0 | 0 | 0 | 无命中 |

---

## 8. 基线验证命令与原始输出摘要

全部命令均在隔离工作树 `/Users/mac/Documents/Dev/caelun-ai/.local/worktrees/ce-001` 内实测执行：

1. **短剧包引用边界检查**

   ```bash
   rg -n "internal/production" backend/
   ```

   - 退出码：`0`
   - 命中文件数：`48`（47 个 `backend/internal/app/{cloud_agent_drama_*,drama_*,provider_drama_references*}.go` + 1 个 `backend/internal/handler/drama_settings_presets_test.go`），全部属于短剧域，无电商/视频复刻耦合。

2. **后端数据库与迁移基线测试**

   ```bash
   cd backend && go test ./internal/database/... -count=1
   ```

   - 退出码：`0`
   - 原始输出：

   ```text
   ok  	yingce/backend/internal/database	13.698s
   ```

3. **前端类型检查**

   ```bash
   cd web && bun run typecheck
   ```

   - 退出码：`0`
   - 原始输出：

   ```text
   $ tsc --noEmit
   ```

---

## 9. 完成定义（DoD）自检

- [x] 已输出 `docs/plans/commerce-porting-inventory.md`，覆盖 6 个存量后端域包、5 个新增后端域包（含 `internal/commerceproduction` 隔离重命名规则）、31 张新表 + 4 张存量表增量列、前端 13 条新路由及静态资源/嵌入式 JSON/品牌词/API 冲突清单。
- [x] 严格未修改任何业务源码或数据库迁移代码，仅新增本文档。
- [x] 如实记录 `CurrentSchemaVersion=127`（对比卡片简写 `128`）及 `feat/caelum-commerce` 已合并前置任务状态。
- [x] 全部 3 条基线验证命令已真实执行并记录原始输出，全部通过。

---

## Phase 0 阶段验收签核（CE-002 / #10）

- **验收状态**：✅ 通过（Coordinator 实测核验）
- **签核核查项**：
  - [x] **Schema 基线冻结无误**：`VERSION=v1.4.3`，主账本 `CurrentSchemaVersion=127`（`schemaMigrations` 126 项）与 `yingceSchemaMigrations` 5 项均零修改；独立电商迁移账本 `caelum_commerce_schema_migrations`（v1~v7）已通过 `CE-011` / `CE-012` / `CE-013` 落地并经 `migrate-schema up/status/verify` 实测返回 `{"current":127,"expected":127,"yingceCurrent":5,"yingceExpected":5,"commerceCurrent":7,"commerceExpected":7,"ready":true}`。
  - [x] **`backend/internal/production/` 零覆盖确认**：48 处引用全部归属短剧域；Mye 同名包严格映射至 `backend/internal/commerceproduction/`。
  - [x] **31 张新表 + 4 张存量表增量列零漏表**：已与 `database.Models()`（`schema.go`）及 `cmd/migrate-sqlite-postgres/commerce_tables.go` 交叉核验，`go test ./cmd/migrate-sqlite-postgres/... ./internal/database/...` 全绿。
  - [x] **零命名/路由冲突确认**：Mye V11.2 与 Caelum `/api/*` 路由同方法+路径冲突 `0` 项；Phase 1~6 任务卡按独立 worktree 分片并行，无并行写冲突。
