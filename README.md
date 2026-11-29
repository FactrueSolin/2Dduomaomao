# 2D 躲猫猫（Hide & Seek）

2D 多人联机躲猫猫游戏（**地图布局**参考鹅鸭杀、复用 SS14 Saltern 结构；玩法为原创，与鹅鸭杀无关）。pnpm monorepo：`shared`（规则/地图/协议）、`server`（Node + ws 瘦服务器）、`client`（Vite + Canvas + Tailwind v4）。

## 游戏截图

以下均为 `pnpm screenshots` 自动对局实拍（Playwright 驱动两个机器人走完整局，详见「检查」节）：

| 追击者：迷雾只由墙遮挡，无视野圆 | 逃跑者：薄雾与追击者盲区完全一致 |
| :---: | :---: |
| ![追击者迷雾视野](screenshots/03-seeker-fog.png) | ![逃跑者薄雾视角](screenshots/02-hider-view.png) |
| **逃跑者：移动留下最近 15s 痕迹** | **追击者：视线通畅时远距离也能看到痕迹** |
| ![逃跑者痕迹](screenshots/04-hider-trail.png) | ![迷雾中的痕迹](screenshots/05-seeker-trail-in-fog.png) |
| **追击者「鹰眼」：清除全部迷雾 + 相机拉远 ×3** | **靠近且视线内时捕捉键亮起（I 捕捉）** |
| ![鹰眼技能](screenshots/08-seeker-skill-zoomout.png) | ![捕捉就绪](screenshots/11-seeker-capture-ready.png) |
| **回合结算** | **大厅：房主管理 / 邀请链接** |
| ![回合结算](screenshots/12-round-end-seeker-win.png) | ![大厅](screenshots/13-lobby.png) |

整图渲染（SS14 Saltern 空间站结构，160×96 瓦片；红点 = 追击者出生点，绿点 = 逃跑者出生点，黄色 = 维护暗道）：

![Saltern 整图](screenshots/00-map-debug.png)

## 运行

```bash
pnpm install
pnpm dev            # 服务器 http://localhost:8080 + 客户端 http://localhost:5173
```

浏览器打开 http://localhost:5173 ，输入昵称和房间号加入；同一房间号即同一局。至少 2 人可开局。页面顶部 header 提供「游戏说明」（玩家向操作/技能指南）与 GitHub 仓库链接。

## 玩法

- **追击者**（红）：迷雾视野**只由墙遮挡、无距离上限**——视线通畅则任意距离都可见，没有视野圆；极速比逃跑者快 20%。靠近逃跑者 ≤30px 且视线内时捕捉键亮起，按 I 捕捉。**O 键鹰眼技能**：3s 清除所有迷雾 + 相机拉远 ×3（地图缩小三倍、一次看到大块地图），CD 45s；扩/缩各 400ms 平滑动画（迷雾同步淡出/淡入）避免跳变丢失位置感。
- **逃跑者**（绿）：与追击者**同尺寸基线视口、同相机**；视口内叠一层**薄雾**——追击者可见性多边形内完全明亮、多边形外笼罩薄雾（地图仍可读），与追击者自己的盲区完全一致（无视野圆；鹰眼清雾时薄雾同步清除），让逃跑者知道自己是否躲在盲区；移动留下最近 **15s** 的痕迹。**O 键**发动技能：5s 内不留新痕迹，CD 20s；技能结束后新痕迹段与旧段**断开**，不跨缺口连线。
- **移动物理**：速度有加速度（0.2s 达到极速）与摩擦衰减，松手会滑行一小段；撞墙时该轴速度清零。
- **开局倒计时**：回合开始 3s 内锁定移动（服务器拒收位置上报），HUD 大字倒计时。
- **回合**：180s。抓完所有逃跑者则追击者胜，时间到仍有逃跑者存活则逃跑者胜。
- **出生距离 invariant**：逃跑者出生点按“离追击者最远优先”分配，规则常量 `minSpawnDistancePx = 600`（30 格）保证任何逃跑者出生点与追击者出生点距离 ≥600px；单测对当前地图与 6 人满房分配双重断言。
- **断线重连**：掉线保留席位 30s（`reconnectGraceMs`），客户端指数退避自动重连（0.5s→5s），重连恢复同一 playerId/角色/位置；宽限到期才移除并结算（追击者到期判逃跑者胜，最后一名逃跑者到期判追击者胜）。掉线期间角色冻结、渲染半透明加“（掉线）”后缀，仍可被捕捉（熟人局决策，见架构节）。
- 操作：WASD / 方向键移动；功能键 **I / O / P** 是三个语义预留槽（定义于 `shared/src/input.ts` 的 `FUNCTION_KEYS` + `ROLE_ABILITIES`）——**I = 攻击类**（追击者捕捉）、**O = 逃跑类/技能**（双角色主动技能：逃跑者无痕 / 追击者鹰眼）、**P = 特殊预留**（暂未绑定，留给后续技能）。新增技能按语义挂到对应槽，不散落硬编码按键。键位说明在加入页、大厅、HUD、游戏说明页（header「游戏说明」打开，内容见 `client/src/help.ts`）四处可见。

## 地图

当前地图复刻 **SS14 Saltern 空间站**的空间结构（明走廊 + 橙色维护暗道双层环路），160×96 瓦片、TILE=20px：

- 源数据：`scripts/data/saltern.yml`（space-wizards/space-station-14，MIT，见 `LICENSE-SS14-MAP.md`）。
- 导入管线：`node scripts/import-ss14-map.mjs` —— 解码 version 7 chunks（uint16 LE 瓦片 ID + 5 字节元数据），墙由墙实体标记、门实体开洞，BFS 验证连通性（主连通域 ≥90% 地板），自动选出生点，生成 `shared/src/maps/saltern.ts`。
- 原手绘矩形地图保留为 fallback（`buildRectGrid()`），仅供测试与参考。
- 关键决策（review 标注需谨慎）：墙以**墙实体**为准而非 Plating 瓦片（否则无门墙口会被封死）；门实体坐标开洞；BFS 后 <20 格不可达小域折回墙；导入时主域覆盖 <90% 直接报错，单测断言清理后**全连通**（任何地板都可达）。

## 架构

瘦服务器 + 胖客户端（按设计不做反作弊）：

- 客户端本地计算移动/碰撞（加速度物理）、迷雾视野、痕迹、捕捉判定，以 20Hz 上报位置。
- 服务器通过 Pub/Sub 事件总线（`server/src/bus.ts`，可替换为 Redis）以 15Hz 全量广播房间快照，并仲裁必须全局一致的事件：技能时间戳、捕捉结果、回合时钟与胜负。
- 规则常量集中在 `shared/src/rules.ts`；地图为瓦片矩形定义（`shared/src/map.ts`），三端共用。
- **断线处理决策记录**（review 标注的架构决策）：服务器是瘦中继，但席位/角色/回合全局一致，因此掉线不能立即移除（否则瞬时网络抖动直接改变胜负）。选择“宽限期保留席位 + 客户端自动 resume”：`join.resumeId` 重挂同一 player，socket id 与 player id 解耦（`Room.sockets` 映射）；宽限期内位置冻结、不计新痕迹；房间在所有席位清空后才销毁（`room.{code}.empty` 总线事件）。放弃的替代方案：掉线即移除（旧实现，抖动即判负）、服务器托管掉线角色 AI（超出瘦服务器定位）。

## 检查

```bash
pnpm test           # 规则/几何/地图连通性/痕迹单测（vitest）
pnpm typecheck      # 三个包的 tsc 严格检查
pnpm screenshots    # Playwright 自动对局截图 21 张到 screenshots/（首次需 pnpm exec playwright install chromium）
```

`screenshots/` 由 git 追踪并用于上方 README 展示：改动渲染/HUD/地图后重跑截图、目视检查，并把更新后的截图一并提交。

另有整图调试渲染：服务器运行时访问 http://localhost:8080/debug/map.png 。

截图脚本支持 `PLAYWRIGHT_CHANNEL=msedge` 使用系统 Edge；下载 Chromium 可用镜像 `PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.npmmirror.com/binaries/playwright`。

UI 风格参考 https://actrue.sereniblue.com/ （浅色、圆角卡片、黑色主按钮、Inter 字体），详见 `AGENT.md`。

## 后续候选（未实现）

- 多回合轮换角色。
- **回合制双榜单**（review 批注，暂不加入游戏设计）：逃跑者每局按存活时间计分、追击者按抓捕数量计分，回合数量可选；需要回合循环与累计分数广播，等当前单回合玩法稳定后再做。
