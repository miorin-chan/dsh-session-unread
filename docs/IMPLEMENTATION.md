# 实现说明

本文记录 `@miorin/dsh-session-unread` 的架构、宿主与客户端协作协议以及所依赖的当前 DSH 宿主契约，
以便后续升级 DSH 时核对不变量。

## 架构总览

插件保持完全增量式（additive）边界，不修改或替换内置的 `@deepseek-ai/dsh-client-ui-session-status`，
使原生侧栏行、搜索结果、右键菜单、快捷键、`dsh-watched-sessions`、
`dsh-collapsed-sidebar-status` 与 `dsh-workspace-switcher` 全部继续共享唯一的 `useSessionStatus` 状态源。

- `src/lib/protocol.ts`：配置结构、校验函数、持久化记录结构与 `/api/dsh-session-unread/guard` 请求解析。
- `src/lib/ledger.ts`：纯逻辑宿主状态机，协调持久化 KV 表、`SessionStatusService.mark` 与原生入场清除保护。
- `src/lib/read-tracker.ts`：纯逻辑客户端阅读条件求值器，计算滚底几何和严格连续停留时间。
- `src/host/index.ts`：Cordis 宿主插件，声明易变 `Config`（`.volatile()`），
  打开 `storageDomain` 域 `dsh_session_unread`，订阅 `ctx.sessionStatus.follow()` 与全局 `session/event`，
  并注册认证 Fetch 路由。
- `src/client/observer.ts`：客户端观察器，监听 `mainView` 会话切换、面板覆盖、窗口焦点与主聊天滚动容器。
- `src/client/settings.tsx`：挂载在 `plugins.bundle.config` 插槽的原生风格设置面板，
  拆分为「未读会话设置」（持久化开关）与「已读条件」（聚合包内保留子节标题，提供连续停留、停留时长、
  满足其他条件后滚到底部与回复已读独立开关）。

## 原生 `acknowledge.ts` 保护机制

在当前 DSH 中，`@deepseek-ai/dsh-client-ui-session-status` 会在满足以下条件时自动清除未读：

1. 自然完成未读（`manualUnread === false && completedTurn > readTurn`）：
   - `UiSessionStatus` 在 `id === viewing` 时立即隐藏自然未读。
   - `acknowledge.ts` 在切换到会话时调用 `settleEntry()`，因 `manualUnread` 为 `false` 会立即清空 `entered`，
     下一帧发送 `{ type: 'acknowledge', throughTurn }`（宿主端会保留 `manualUnread`）。
   - 因此客户端在 `sessions.list` 变更同步发送 `enter` 时，
     宿主立即将目标提升为 `manualUnread: true`（同时保留原有 `completedTurn` 与 `failed`），
     原生随后的 `acknowledge` 不会清除标记。
2. 手动或重启恢复未读（`manualUnread === true`）：
   - `acknowledge.ts` 保留 `entered = sessionId`，并在打开后的首个动画帧发送一次 `{ type: 'read', throughTurn }`。
   - 宿主在收到 `enter` 后为该 `(sessionId, clientId)` 挂起一次性保护令牌，
     捕获这唯一一次自动清除并立即在宿主进程内重标 `unread`（若原生 `read` 抢先到达，
     则借助 `1500 ms` 内的 `recentClears` 竞态窗口且仅当 `wasUnread === true` 时恢复）。
   - 保护令牌在消耗后或视图稳定 `600 ms` 后立即解除（`disarm`），
     之后用户通过右键菜单或快捷键触发的「标为已读」直接生效并删库。
3. 自动已读回执：
   - 客户端满足浏览条件时，`clear` 必须携带已看到的最大 `turn/end` 轮次 `throughTurn`。
     尚未看到结束事件时填 `0`，仅可清除没有已知完成轮次的提醒。
     新回合结束时重新计时，替换会话绑定后也要核对轮次。
   - 宿主在解除保护、删库和发送 `read` 前，核对状态流、持久化记录和已收到但状态流尚未跟上的 `turn/end`。
     任一轮次高于回执就忽略该回执，因为原生 `read` 即使限制了 `throughTurn`，仍会清除 `manualUnread`。
     即使关闭持久化，宿主也在内存中保留待同步的轮次，忽略更早的状态帧。
   - 原生 `mark` 暂不可用时保留持久化记录，宿主返回 `503`。
     会话已删除时清理残留记录。已删除、轮次过旧和受手动未读保护的回执均正常应答，客户端停止重发。
   - 客户端同时只发送一条自动已读回执。
     网络异常或 HTTP `408`、`429`、`5xx` 时，从 `1` 秒开始逐次加倍等待，最长 `30` 秒。
     等待期间继续跟踪焦点和滚动，计时结束后按当前阅读状态、配置和视图重新判定。
     新回合结束、切换会话、页面离开、已读、关闭浏览条件或停用插件时，取消待发重试并中止旧请求。
4. 当前会话内手动「标为未读」：
   - 宿主账本观察到未读 `false -> true`，且该变化既不来自入场保护的重新标记，
     也不是新完成回合（`completedTurn` 未增加），就把它记为用户手动「标为未读」。
     首次收到状态前按已读、轮次 `0` 处理。
     只有此后新进入会话、且入场时带有未读提醒的客户端才能自动清除这条标记，离开时清除该客户端的资格。
     即使最初的 `enter` 因断网丢失，未登记客户端的延迟 `clear` 也不会清除手动标记。
     读状态恢复、回复触发已读或新回合结束时解除保护。
   - 原生入场 `acknowledge` 与宿主保护的重新标记只产生普通的读状态变化，不会被误判为手动未读；
     因此即使重新标记晚于客户端的 `600 ms` 解除窗口到达，也不会让本次停留永久失去自动已读能力。

## 依赖的宿主 DOM 标记

`src/client/observer.ts` 通过以下当前 DSH 内部 DOM 属性定位主聊天滚动区（升级 DSH 时需复核）：

- `[data-conversation-content][data-conversation-variant="main"][data-content-phase="active"]`
- `data-conversation-session`
- `[data-conversation-scroll]`
- `[data-chat-flow]`、`[data-chat-turn-spacer]`

滚底判定沿用 DSH `use-chat-reading.ts` 的 `FOLLOW_THRESHOLD = 24` px，
并在计算有效内容高度时减去折叠动画占用的 `spacerHeight`。
`ReadConditionTracker.evaluate` 仅在所有其他启用的浏览条件（如 `requireDwell`，
默认 `1` 秒）均已满足后才检查当前是否处于底部，不锁存提前碰底状态；
仅当当前打开的会话为未读且启用了至少一项浏览条件（`requireDwell || requireBottom`）时才挂载 `MutationObserver`、
`ResizeObserver` 与滚动监听，空闲会话零额外开销。
插件启用期间，宿主始终保护原生 `acknowledge.ts` 入场清除行为；停用插件即可恢复原生打开即已读。
同一窗口的客户端模块复用守卫标识。切换会话或收到 `pagehide` 时向宿主发送 `leave`。
停用时宿主释放守卫和路由，客户端只清理本地订阅、观察器和定时器，避免向已注销的路由发送请求。
