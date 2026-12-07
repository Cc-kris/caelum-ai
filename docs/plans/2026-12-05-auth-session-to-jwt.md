# 登录流程：Session → JWT 改造计划（含测试）

状态：待确认（目标仓库/过渡策略/令牌时效三项待拍板）
日期：2026-12-05

## 0. 目标与范围

把 Caelum AI 的登录鉴权从「服务端 DB 会话 + Cookie」改为「JWT（无状态 access token + 可撤销 refresh token）」，
覆盖密码登录、注册、第三方登录（OIDC / LinuxDO / WeChat）、WebSocket 鉴权、前端请求封装，并补齐自动化测试。

不在本次范围：用户权限模型、计费、密码策略、登录限流策略本身（保持现状行为）。

## 1. 现状（已核实的代码事实）

后端仓库：`/Users/mac/Documents/Dev/caelun-ai/backend`（Go module `yingce/backend`，go 1.25）
前端：`/Users/mac/Documents/Dev/caelun-ai/web`（React + TS）

| 事实 | 位置 |
|---|---|
| 会话 cookie 名 `open_ai_canvas_session`，值格式 `<sessionID>.<token>` | `backend/internal/auth/auth.go:24`、`:592` |
| 会话有效期 30 天 | `backend/internal/auth/auth.go:26` (`sessionMaxAge`) |
| 会话落库：表 `auth_sessions(id,user_id,token_hash,expires_at)` | `internal/model/models_identity.go`、`internal/database/schema.go`、迁移见 `internal/database/profile_migration_test.go` |
| 创建会话 | `internal/auth/auth.go:545` `createAuthSession` → `repo.CreateAuthSessionForUser` |
| 校验会话 | `internal/auth/auth.go:489` `CurrentUser`：解析 cookie → `repo.AuthSession` → `HashToken` 比对 → 过期清理 → 取 user |
| 登录 / 注册入口 | `internal/auth/auth.go:369` `Login`、`:169` `Register`，返回 `AuthSessionResult{User, Session, MaxAgeSecs}` (`:85`) |
| HTTP 路由与 cookie 下发/清除 | `internal/handler/auth.go`：`/auth/register`(:35)、`/auth/login`(:120)、`/auth/logout`(:164)、`/auth/session`(:172)；辅助函数 `setSessionCookie` / `clearSessionCookie` / `sessionCookie` / `currentUser` |
| 登出与撤销 | `internal/auth/auth.go:465` `LogoutForExpectedUser` → `repo.RevokeAuthSessionWithLog`；改密码/禁用用户会撤销会话（`internal/app/admin_user_disable_session_test.go`） |
| 第三方登录 | OIDC / LinuxDO / WeChat 回调最终同样走 `createAuthSession`（`internal/auth/oidc.go`、`linuxdo.go`、`wechat.go`） |
| WebSocket | `internal/handler/canvas_realtime.go`，`github.com/coder/websocket`；浏览器 WS 无法自定义 Authorization 头，现有依赖 Cookie 头（测试见 `canvas_realtime_test.go`） |
| 前端请求 | `web/src/services/api/request.ts:47` axios `withCredentials: true`；`web/src/services/api/auth.ts` 调 `/auth/login`、`/auth/session` |
| 依赖现状 | `backend/go.mod` 无 JWT 库；`go.sum` 里 `golang-jwt/jwt/v5` 只有 go.mod 哈希、无模块 zip（模块缓存为空）→ 优先用标准库实现 HS256，避免联网拉依赖 |

## 2. 设计决策（默认值 = 建议，需确认）

1. **令牌模型**：access token（HS256，默认 TTL 2h）+ refresh token（默认 TTL 30 天，与原 `sessionMaxAge` 对齐）。
   refresh token 以 `jti` 落库（复用 `auth_sessions` 语义改造成 refresh 记录表），支持轮换与撤销。
2. **传递方式**：`Authorization: Bearer <access token>`；refresh token 走 `httpOnly` Cookie（防 XSS 读取长效凭证）。
3. **过渡期双轨**：鉴权层优先 Bearer，未命中时回退旧 cookie 会话；开关 `APP_AUTH_MODE=session|jwt|both`，默认 `both`，
   稳定后切 `jwt`，再下一个版本删除旧会话路径。
4. **密钥**：`APP_JWT_SECRET`（≥32 字节），启动时强校验；缺失则拒绝启动（生产）/ 开发模式自动生成并落盘本地文件。
5. **撤销语义**：无状态 access 无法即时吊销 →
   - logout：撤销 refresh + 把 access `jti` 写入 denylist（TTL = access 有效期）；
   - 改密码 / 禁用用户 / 管理员封禁：撤销该用户全部 refresh（复用现有 `RevokeAuthSession` 语义）；
   - denylist 优先用已有 Redis 依赖 `github.com/redis/go-redis/v9`，无 Redis 时降级为 DB 表。
6. **WebSocket**：token 通过 `Sec-WebSocket-Protocol` 传递（浏览器 WS 可控），后端校验后再 accept；不再依赖 Cookie。
7. **兼容接口**：保留 `GET /auth/session`（返回当前用户）；新增 `POST /auth/refresh`、`POST /auth/logout-all`；
   旧 cookie 用户首次请求时「一次性换发」JWT（写新 refresh 记录并保留旧会话可用）。

## 3. 实施步骤（分阶段，每阶段可独立验证 / 回滚）

**Phase 0 — 基础设施**
- 新增 `backend/internal/auth/jwt.go`：HS256 签发/校验（`crypto/hmac` + `base64url` + `encoding/json`，无新依赖）
- 新增 `backend/internal/auth/jwt_test.go`：签发-校验闭环、过期、篡改签名、`alg=none`、错误密钥、claims 缺失/类型错误
- 配置：`backend/internal/config` 增加 `JWT_SECRET` / `JWT_ACCESS_TTL` / `JWT_REFRESH_TTL` / `AUTH_MODE`，启动自检 + 日志输出模式（不打印密钥）

**Phase 1 — 签发**
- `AuthSessionResult` 扩展为 `{User, AccessToken, RefreshToken, ExpiresIn, MaxAgeSecs}`；保留 `Session` 字段一个过渡周期
- `Login` / `Register` / OIDC / LinuxDO / WeChat 回调改为签发 JWT；`/auth/login`、`/auth/register` 响应体新增 token 字段

**Phase 2 — 鉴权链改造**
- 抽出统一身份入口 `currentPrincipal(c)`：Bearer → JWT 校验；回退 cookie → 现有会话校验（`AUTH_MODE=both` 时）
- 所有现调用 `currentUser(c, svc)` 的 handler 改为走统一入口（保证只有一处分支逻辑）
- 新增 `POST /auth/refresh`：校验 refresh（签名 + jti 落库有效性 + 未撤销）→ 轮换（旧 refresh 立即作废）→ 返回新 access/refresh
- WebSocket 鉴权改 token

**Phase 3 — 撤销与登出**
- `/auth/logout`：撤销 refresh + denylist access jti + 清 cookie
- `/auth/logout-all`：撤销该用户全部 refresh（复用现有 `RevokeAllSessions` 语义）
- 改密码 / 禁用用户 / 管理员封禁：撤销全部 refresh + denylist 其未过期 access（复用现有触发点）

**Phase 4 — 数据层**
- 迁移 `auth_sessions` → `refresh_tokens(id=jti, user_id, token_hash, expires_at, revoked_at, created_at, rotated_to)`
- 迁移脚本沿用 `internal/database/migrations.go` 既有机制；过渡期同时读旧表
- 旧表在 `AUTH_MODE=jwt` 稳定运行一个发布周期后再提删除任务

**Phase 5 — 前端**
- `web/src/services/api/request.ts`：axios 请求拦截器注入 `Authorization`；401 时用 refresh 单飞续期（并发请求排队，成功后重放原请求，失败则跳登录页）
- `web/src/services/api/auth.ts`：登录/注册保存 access（内存 + 可选 sessionStorage）；refresh 由 httpOnly Cookie 管理
- WS 连接 URL/子协议携带 token
- 登出调用 `/auth/logout` 并清本地状态

**Phase 6 — 测试（本次重点）**
- 单元：`backend/internal/auth/jwt_test.go`（上述清单）
- 服务层：`backend/internal/auth/auth_jwt_flow_test.go`：login → access 校验 → refresh → 轮换 → 旧 refresh 重放被拒 → logout 后 refresh 失败 → 禁用用户后 refresh 失败
- 中间件/handler：`backend/internal/handler/auth_jwt_middleware_test.go`：无 token 401、坏 token 401、过期 401、正常 200、过渡期 cookie 仍可用、`alg=none` 攻击被拒
- WS：`canvas_realtime_test.go` 增加 token 鉴权用例（无 token 拒绝、合法 token 正常）
- 回归：现有依赖 Cookie 的用例（`auth_profile_test.go`、`team_assets_test.go`、`canvas_operations_test.go` 等）在双轨模式下必须全绿
- 前端：`web` 侧 vitest 覆盖「401 → 自动 refresh → 原请求重放」与「refresh 失败 → 跳登录页」
- 验收命令：`cd backend && go test ./internal/auth/... ./internal/handler/... ./internal/app/...`（改造前先跑一次记录基线）

**Phase 7 — 收尾**
- 观测：登录/刷新失败埋点复用现有 `login_logs`
- 文档：`docs/` 更新认证说明与迁移指引（外部接入方如何从 Cookie 切 Bearer）
- 开关默认收敛到 `jwt`，旧会话路径与 `auth_sessions` 表进入待清理

## 4. 风险与取舍

- **无状态与即时吊销冲突**：靠 refresh 表 + denylist 兜底；denylist 依赖 Redis 时需确认部署拓扑，否则降级 DB。
- **双轨期逻辑分叉**：必须收敛到单一 `currentPrincipal` 入口，禁止在 handler 内散落 cookie/Bearer 判断。
- **第三方登录遗漏**：OIDC/LinuxDO/WeChat 任一漏签发都会导致「登录成功但立刻 401」，测试需覆盖三条链路。
- **WS 传 token 的泄漏面**：URL query 会进日志，优先用子协议；日志脱敏走现有 `internal/util/logredact`。
- **依赖风险**：`golang-jwt/jwt/v5` 不在模块缓存且可能无网 → 默认标准库实现；若确认可联网，可换成 `golang-jwt/jwt/v5` 减少自研风险。
- **兼容窗口**：旧客户端（桌面端 / 外部脚本）仍带 cookie → `AUTH_MODE=both` 至少保留一个发布周期。

## 5. 验收标准

1. 无 Cookie 情况下可完成「登录 → 携带 Bearer 访问受保护接口 → 续期 → 登出」全流程。
2. access 过期返回 401 且前端自动续期成功；refresh 被撤销/重放返回 401 并跳登录页。
3. 登出、改密码、禁用用户后，相关 refresh 立即失效，access 在 denylist TTL 内被拒。
4. 旧 Cookie 客户端在 `AUTH_MODE=both` 下行为不变（现有用例全绿）。
5. `go test` 全量通过，新增测试覆盖 Phase 6 全部清单；WS 用 token 可正常连接。
6. 密钥、token 不出现在日志/错误信息中。
