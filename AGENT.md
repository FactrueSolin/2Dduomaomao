# 项目规则

## 包管理

- **必须使用 pnpm 进行包管理**（安装、添加/移除依赖、运行脚本）。禁止使用 npm / yarn，不要生成 `package-lock.json` 或 `yarn.lock`。
- 本仓库是 pnpm monorepo，工作区由 `pnpm-workspace.yaml` 定义（`shared` / `server` / `client`）。
- 常用命令：
  - 安装依赖：`pnpm install`
  - 给某个包加依赖：`pnpm --filter @hideseek/server add <pkg>`
  - 同时启动服务器与客户端：`pnpm dev`
  - 单元测试：`pnpm test`
  - 类型检查：`pnpm typecheck`
  - 自动截图（目视检查）：`pnpm screenshots`（首次需 `pnpm exec playwright install chromium`）
  - 地图导入（SS14 Saltern，MIT）：`node scripts/import-ss14-map.mjs`，生成 `shared/src/maps/saltern.ts`；许可见 `LICENSE-SS14-MAP.md`

## 网络

- 外网直连失败时按顺序回退：本地代理 `http://127.0.0.1:7892`（curl 加 `-x http://127.0.0.1:7892`）→ 镜像（GitHub raw 用 `https://ghproxy.net/https://raw.githubusercontent.com/...`；Playwright 浏览器用 `PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.npmmirror.com/binaries/playwright`）。

## 目视检查（视觉契约）

改动渲染/HUD/地图后必须重跑截图并逐张目视检查，再交付。`screenshots/` 由 git 追踪（不再 ignore）并用于 README「游戏截图」展示：目视检查通过后把更新后的截图一并提交；README 引用的截图文件名/画面变化时同步更新 README。

1. `pnpm screenshots`：自动起 `DEBUG_ROLES=1` 服务器 + 客户端，两个机器人（追击者/逃跑者）按脚本走完整局，中途加入队友机器人演示命运共同体，输出到 `screenshots/`。首次需 `pnpm exec playwright install chromium`；慢网用镜像或 `PLAYWRIGHT_CHANNEL=msedge`。
2. 逐张检查点：
   - `00-map-debug.png`（服务器整图渲染）：布局连通、维护通道环路、随机出生点示例标记（红=追击者、绿=逃跑者，每次渲染重新抽取，逃跑者距追击者 >10×捕捉范围）、无“假地板”孤岛。
   - `01-start-countdown.png`：开局 5s 大字倒计时，下方卡片介绍本玩家技能（逃跑者=常驻无痕 O + 本局随机进攻技能 I；追击者=众神之父赐我视野 O + 本局随机攻击技能 I + 常驻捕捉 P）；脚本同时断言倒计时期间位置上报被服务器拒收、倒计时时长 5s、卡片文案。
   - `02-hider-view.png` / `03-seeker-fog.png`：两者基线视口尺寸/相机一致；**无视野圆**——迷雾/薄雾只由墙遮挡（视线无距离上限），逃跑者薄雾与追击者盲区一致（多边形内全亮、外薄雾）。
   - `04-hider-trail.png`：15s 痕迹可见（脚本断言最旧痕迹点年龄 >10.5s，证明窗口不是旧的 10s）。
   - `05-seeker-trail-in-fog.png`：远距离（远超旧视野半径）但视线通畅时痕迹仍在迷雾洞内可见（证明无距离上限）；距离不足时捕捉键不亮。
   - `06-hider-skill-no-trail.png`：技能期无新痕迹、旧痕迹自然淡出、按钮“无痕中…”全亮；逃跑者同时显示 I 进攻技能按钮（本局随机）。
   - `07-hider-trail-gap.png`：技能结束后再移动——新痕迹段与技能前痕迹**断开**，无跨越技能缺口的连接线。
   - `08-seeker-skill-zoomout.png`：众神之父赐我视野保持期——相机拉远 ×3 且**所有迷雾清除**（整图可读、含墙后），无圆。
   - `09-hider-seeker-skill.png`：逃跑者视角——众神之父赐我视野期薄雾同步清除（全亮）、无视野圆、追击者技能光环可见。
   - `10-seeker-skill-zoomin.png`：收回动画中途——相机渐近、迷雾渐入，无跳变。
   - `11-seeker-capture-ready.png`：仅距离+视线满足时捕捉键（P）红底发光。
   - `12-round-end-seeker-win.png`：结算遮罩（白卡片/黑主按钮）。
   - `13-lobby.png`：游戏外 UI——大厅卡片（白卡片/黑主按钮/键位说明/玩家列表；房主黑色徽标、仅房主可见的「踢出」按钮、「复制邀请链接」次按钮）。「开始游戏」仅房主可用：成员看到禁用的「等待房主开始…」；脚本断言成员的 start 请求被服务器拒收（回合仍在大厅）。
   - `14-round-end-hider-win.png`：逃跑者胜结算卡片（另一种结算文案）；非房主的「再来一局」为禁用的「等待房主开始下一局」（脚本断言）。
   - `15-reconnect-overlay.png`：断线重连遮罩（自动重连文案）；脚本随后断言重连恢复同一 playerId 与位置。
   - `16-invite-lobby.png`：房主复制邀请链接后，新页面经链接（`?room=…`）预填房间号与本地昵称，受邀者手动确认昵称后点「加入房间」——3 人列表、受邀者为成员而非房主（脚本断言链接含 room 且无 auto、昵称已预填）。
   - `17-kicked-overlay.png`：房主点「踢出」后——被踢者回到加入页（toast 含“移出房间”、可一键重新加入，非永久封禁），房间列表即时移除该成员；脚本断言非房主看不到踢出按钮、被踢者可重新加入。成员亦可用「退出房间」主动退出（同样回到加入页）。
   - `18-join-create.png`：加入页——黑色「加入房间」与白底「创建房间」并排，下方房主说明文案。
   - `19-created-room.png`：点「创建房间」后进入随机 6 位房间号的新大厅，创建者为房主（脚本断言房间号格式与 hostId）。
   - `20-help.png`：游戏说明页——header「游戏说明」打开的玩家向指南（操作/技能/回合流程，数值取自 `RULES` 与技能目录）；脚本断言 header GitHub 链接指向仓库、说明含全部技能文案（含黑夜降临/君临天下）与未命中提醒、Esc 可关闭。此 shot 临时用 1280×2300 视口拍全卡片，其余截图保持 1280×800 基线。
   - `21-hider-blind-range.png`：逃跑者致盲就绪——虚线圆圈指示 5× 捕捉范围，追击者在范围内且视线通畅；I 致盲 / O 无痕双按钮。
   - `22-seeker-blinded.png`：追击者被致盲——视野缩到捕捉范围视野圆（仍被墙遮挡），顶栏「被致盲」徽标与命中提示。
   - `23-seeker-blind-over-eagle.png`：优先级——被致盲期间发动众神之父赐我视野，视野仍为捕捉圆（脚本断言两效果同时生效）。
   - `24-hider-haste.png`：加速保持期——按钮「加速中…」、技能光环、移速 +100%。
   - `25-hider-slow-range.png`：减速就绪范围圆圈（5× 捕捉范围）。
   - `26-seeker-slowed.png`：追击者被减速——紫色虚线环 + 「被减速」徽标，移速降到逃跑者的 90%。
   - `27-hider-blink-dot.png`：闪现就绪——金色小点预览落点（末端在墙上穿墙、地图边界停在墙前）。
   - `28-hider-blink-after.png`：闪现发动后——瞬移落点与金点一致（脚本断言偏差 ≤10px），旧痕迹段与新位置断开。
   - `29-hider-bond-dark.png`：命运共同体范围内无队友——按钮禁用、灰色圆圈（脚本断言 disabled）。
   - `30-hider-bond-ready.png`：队友进入 7× 捕捉范围——圆圈转绿、按钮亮起。
   - `31-hider-bond-after.png`：命运共同体发动后——瞬移到范围内最远队友身旁（脚本断言距离 ≤30px）。
   - `32-seeker-nightfall.png`：追击者黑夜降临保持期——按钮「黑夜降临中…」、技能光环；脚本断言移速 +100%（实测速度 >150px/s）与角色徽标「追击者 · 黑夜降临」。
   - `33-hider-nightfall.png`：逃跑者视角的黑夜降临（渐入完成后）——只看得见自己和自己的轨迹，追击者/其他逃跑者/追击者视野范围全部隐藏，自身周围深色迷雾（颜色更深 20%），顶栏深色「黑夜降临」徽标。
   - `34-seeker-dominion.png`：追击者君临天下保持期——按钮「君临天下中…」。
   - `35-hider-dominion.png`：逃跑者被禁锢——顶栏「被禁锢」徽标；脚本断言按住方向键时位置与速度均为 0，窗口结束后恢复移动。
   - `36-hider-nightfall-ramp.png`：黑夜降临渐入中途——薄雾淡出/深迷雾淡入的交叉渐变、追击者半透明，证明迷雾不是瞬间笼罩（`nightfallFactorAt`，visionRampMs 平滑）。
3. 手动复核：`pnpm dev` → 两个浏览器窗口同房间号 → 开局观察 5s 倒计时锁移动与技能介绍卡、迷雾、痕迹、双技能（O 常驻技能 / I 随机攻击技能）、追击者 P 捕捉键、结算；另验证创建房间→复制邀请链接→新窗口预填房间号/昵称后加入→成员主动退出→房主踢人→被踢者重新加入→房主掉线后房主转移；header「游戏说明」打开/关闭（Esc/遮罩/按钮）正常，说明页打开时游戏按键不生效。
4. 整图也可随时看 http://localhost:8080/debug/map.png 。

## 前端 UI

- 前端使用 **Tailwind CSS v4**（`@tailwindcss/vite` 插件，样式入口 `client/src/style.css`）。
- UI 风格参考 https://actrue.sereniblue.com/ ：浅色白底、`rounded-2xl` 卡片 + `gray-200` 细边框、黑色主按钮、Inter 字体、`backdrop-blur` 半透明遮罩。画布地图配色与之保持一致（浅色地板 + 深色墙体）。
- 动态状态类（`capture-lit` / `skill-ready` / `skill-active` / `badge-*`）定义在 `style.css` 的 `@layer components` 中，由 `main.ts` 切换。
- 常驻 header（`index.html` `#appHeader`）：logo + 标题 + 「游戏说明」按钮 + GitHub 仓库链接（https://github.com/FactrueSolin/2Dduomaomao ，新标签页打开）。HUD 顶栏/toast 已下移避开 header（`top-16` / `top-28`），画布仍全屏铺满，相机/视口基线不变。
- 品牌图标：`client/public/favicon.svg`（矢量）+ `favicon.png`（32×32 回退，由同一 SVG 光栅化），与 header logo 同造型（黑圆角方 + 白「躲」）；改 logo 时两者同步。
- SEO：`client/index.html` head 含 description / OG / Twitter Card / JSON-LD（`VideoGame`）/ `canonical`（归一 `?room=` 邀请链接）与 `noscript` 玩法简介。站点绝对地址唯一来源为 `SITE_URL` 环境变量（构建时传入，`client/vite.config.ts` SEO 插件注入 `__SITE_URL__` 占位符；设置时生成 sitemap.xml 并给 robots.txt 追加 Sitemap 行，未设置回退根相对路径）。分享图 `client/public/og-image.png` 取自 `screenshots/02-hider-view.png`，截图更新后重新复制；玩法文案变更时同步 meta description 与 JSON-LD。
- **SEO 待办（完成前每次交付提醒 FactrueSolin）**：生产域名未提供；部署构建必须传 `SITE_URL`（或拿到域名后写入 `client/vite.config.ts` 默认值）。作者已要求之后提醒其添加生产域名；域名落地并提交 sitemap 到站长平台后删除本条与 README 的待办块。
- **游戏说明页（玩家向游玩指南）**：header「游戏说明」打开 `#help` 遮罩，内容在 `client/src/help.ts` 渲染——介绍操作方式、双角色目标、技能（常驻无痕 / 众神之父赐我视野 / 双方随机攻击技能）与回合流程，不写架构细节，也不公开内部机制（如出生点抽取规则与间距约束——作者决策：属游戏内部机制，无需告知玩家）。数值与键位标签从 `RULES` / `FUNCTION_KEYS` / 技能目录（`shared/src/skills.ts`）派生，调参自动同步；**玩法更新（规则、技能、键位、回合流程等）时必须同步更新游戏说明页的文案与结构**，并重跑 `pnpm screenshots` 目视检查 `20-help.png`。说明页打开期间游戏按键被屏蔽（`Game.setInputBlocked`），Esc/点击遮罩/关闭按钮可关闭。
- 房间管理：首位加入者为房主（`Snapshot.hostId`，服务器权威），房主离开/掉线超时后按加入顺序转移；成员可主动退出（`leave`），房主可踢人（`kick`，仅房主）。开局（`start`，含大厅「开始游戏」与结算「再来一局」）仅房主可发起，服务器拒收非房主请求；客户端对成员禁用两处按钮。踢人/退出都立即释放座位并经 `removed` 消息回到加入页、可重新加入（非永久封禁）；仅重连拒收用 `fatal` 停止自动重连。邀请链接契约为 `?room=CODE`（预填房间号，昵称从 localStorage 自动回填，受邀者手动确认后加入）；创建房间按钮生成随机 6 位码后走同一 join 流程。昵称持久化：用户自设昵称存于 localStorage（`hideseek.name`），自动回填所有昵称输入框，直到下次编辑。
- 键位约定：功能键 **I / O / P** 为三个语义预留槽——**I = 攻击类**（双方开局各随机抽一种攻击技能：追击者从黑夜降临/君临天下等抽取，逃跑者从致盲/加速/减速/闪现/命运共同体抽取）、**O = 逃跑类/技能**（逃跑者无痕常驻 / 追击者众神之父赐我视野）、**P = 特殊**（追击者捕捉 / 逃跑者暂未绑定）；WASD/方向键移动。槽位与角色绑定定义在 `shared/src/input.ts`（`FUNCTION_KEYS` + `ROLE_ABILITIES`），客户端经 `abilityFor(role, code)` 分发，新增技能按语义挂到对应槽，不要散落硬编码按键。加入页、大厅、HUD 底部、游戏说明页四处都要有键位说明，改键时四处同步。
- 技能系统：技能目录集中在 `shared/src/skills.ts`（名称/时长/冷却/范围/命中规则/玩家向摘要）：逃跑者进攻技能在 `COMBAT_SKILLS`，追击者攻击技能在 `SEEKER_ATTACK_SKILLS`（黑夜降临 5s/君临天下 2s，均 CD 45s，未来技能直接加目录条目）。双方名字在游戏内都显示为「玩家名·技能名」（`displayName`）；服务器仲裁命中（范围+视线）、致盲/减速减益时间戳、瞬移落点（`blinkLanding`/`bondLanding`，shared/geometry）与追击者攻击技能窗口（`attackUntil`），客户端只渲染快照/事件。致盲优先于众神之父赐我视野（`seekerVisionAt`）；致盲/减速可空放（仍进冷却），命运共同体范围内无队友不可发动。黑夜降临：追击者移速 ×2，逃跑者视角切换为自身深迷雾（颜色更深 `nightfallFogDarken`）、只见自己与自身轨迹（`nightfallFactorAt` + render，迷雾/实体经 `visionRampMs` 渐入渐出，不瞬间笼罩）；君临天下：逃跑者速度硬归零（`speedMultFor` 返回 0，无滑行）。DEBUG_ROLES=1 时 `join.preferRole` / `join.preferCombat` / `join.preferSpawn`（客户端 URL `spawn=x,y`，固定出生点）与 `debug_skill` 消息按角色目录生效，供截图脚本确定性编排。
