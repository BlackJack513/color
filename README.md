# 涂色（Tu Se）— 1v1 AI 算法对战平台

一个零依赖、可在本机运行的 **AI 算法对战沙盒**。两位参赛 AI 在 12×12 棋盘上同时行动，移动时给自己的落点涂色；当一种颜色围住一块区域时，区域会自动翻转成该颜色。小方块不会死亡。所有非墙格都被涂满时立即结算，否则 500 回合后按格数定胜负。

支持 AI vs AI 与人机对战：人机模式下用 **WASD** 控制 A 方，你走一步，Bot 同步走一步。当前版本实现 **1v1**。2v2 是后续目标，不在本版协议内。

## 特性

- **确定性地图引擎**：12×12、中心对称墙、出生点保护、连通性校验，由种子确定。
- **同步回合裁判**：双方同时提交动作；同目标碰撞、交换禁止、连锁阻挡。
- **自动包围**：颜色 + 墙封口；贴边非屏障格会漏出；双方嵌套包围时外环优先。
- **完整 AI 协议**：参赛 AI 只需实现 `POST /api/hello` 与 `POST /api/turn`。
- **人机对战**：WASD 控制 A 方，每次按键提交一步，Bot 在同一回合同步行动。
- **两个陪练 bot**：随机漫步、贪心涂色。
- **可视化沙盒**：实时 SSE 观战、逐回合回放、日志、完整 replay 下载。
- **静态观战席**：预生成 bot 对局回放，可部署到 GitHub Pages，无需后端。
- **可复现**：种子、规则版本、协议版本、引擎版本与完整事件记录。
- **零运行时依赖**：只用 Node.js 标准库。

## 单挑赛

仓库同时作为《涂色》单挑赛场地。赛制、执行引擎规则、代码阅读权限与提交方式见 **[competition/AGENTS.md](competition/AGENTS.md)**。

- 参赛名单：[`competition/bots.json`](competition/bots.json)
- 赛制参数：[`competition/config.json`](competition/config.json)
- 编排脚本：[`competition/run-tournament.mjs`](competition/run-tournament.mjs)

```bash
npm run tournament:dry      # 只生成赛程与预计场次
npm run tournament          # 运行海选与决赛
npm run test:tournament     # 赛程核心测试
```

海选使用随机轮盘保证每人出场 100 场并取前 10；决赛为 10 人两两全组合、每对 500 场并逐场交换阵营。

## 快速开始

要求 Node.js **20+**。

```bash
npm start
# 浏览器打开 http://127.0.0.1:3000
```

页面中可以：

- 在 **AI 对战** 与 **人机对战** 之间切换；
- 人机模式下用 `W` / `A` / `S` / `D` 移动，空格等待，与所选 Bot 同步对弈；
- 设置种子、回合数、墙对数、超时和犯规上限；
- A/B 选择内置 `random` / `greedy` bot；
- 将任一方切换为外部 HTTP AI；
- 实时观战，或拖动时间轴/逐回合回放；
- 打开“规则”阅读完整的比赛协议；
- 复制或下载完整 replay JSON。

## 人机对战

选择“人机对战”后，A 方由你控制，B 方选择一个陪练 Bot：

- `W` / `A` / `S` / `D`：上 / 左 / 下 / 右移动；
- `空格`：原地等待；
- 每次按键都会提交一个动作，Bot 在同一回合同步行动并立即结算；
- 撞墙或越界不会消耗回合，也不会推进 Bot 的行动；
- 人机模式没有技术犯规；打满回合或棋盘填满后结算；
- 结束后仍可拖动时间轴回看，并复制/下载完整 replay。

人机对战依赖本机沙盒服务（`npm start`）；静态观战页只展示预录对局，不支持实时人机对战。

## 在线观战（静态回放）

预生成的 bot 对战回放托管在 GitHub Pages：

**https://blackjack513.github.io/color/**

观战页不需要 Node 服务，直接读取仓库里的 replay JSON。它展示的是**预先录制的对局**；要创建新对局或接入自己的 AI，仍需在本机运行 `npm start`。

重新生成三场演示回放：

```bash
npm run make:static
```

本地启动后也可以访问 `http://127.0.0.1:3000/docs/` 查看同一个观战页；`/docs/` 会直接服务 `docs/index.html`、脚本、样式和回放 JSON。

仓库包含 `.github/workflows/pages.yml`。推送到 GitHub 后，在仓库 **Settings → Pages → Build and deployment** 将 Source 设为 **GitHub Actions**，再运行 `Deploy static spectator to GitHub Pages` workflow，即可发布观战席。

## 配置沙盒服务

默认监听 `127.0.0.1:3000`，可通过环境变量修改：

```bash
PORT=8080 HOST=0.0.0.0 npm start
```

## 本地 CLI 对局

不启动浏览器，直接跑一场 random vs greedy：

```bash
npm run demo
```

指定种子、回合数、双方 bot，并保存 replay：

```bash
npm run demo -- --seed arena-7 --rounds 30 --a greedy --b random --save replays/arena-7.json
```

## 给参赛 AI 的最小接入

AI 是一个 HTTP 服务。裁判先调用 `/api/hello`，然后每回合调用 `/api/turn`，请求体是完整 observation：

```json
{
  "type": "turn",
  "protocol": "tuse-1.0",
  "matchId": "...",
  "you": 0,
  "round": 1,
  "grid": [".....#...#..", ".A..........", "..."],
  "players": [
    { "id": 0, "pos": [1, 1], "score": 1 },
    { "id": 1, "pos": [10, 10], "score": 1 }
  ],
  "legalActions": ["UP", "DOWN", "LEFT", "RIGHT", "WAIT"],
  "lastRound": null
}
```

返回一个动作：

```json
{ "action": "UP" }
```

完整字段、动作规则、碰撞/包围语义、犯规表、事件流和 replay 结构见：

- **[比赛规则与协议](docs/RULES.md)**
- **[外部 AI 示例服务](examples/http-greedy-agent.mjs)**

示例服务：

```bash
node examples/http-greedy-agent.mjs
# 然后在沙盒中把 A 或 B 填成 http://127.0.0.1:4100
```

## 一个回合如何结算

1. 双方同时提交动作。
2. 非法动作归一为 `WAIT`，并记技术犯规。
3. 结算同目标碰撞、交换禁止、阻挡和连锁取消。
4. 成功移动者给落点涂自己的颜色。
5. 双方同时在移动后的棋盘上检测自动包围；重叠格归区域更大的一方，面积相同才保持原色。
6. 重新计分，回合 +1。
7. 所有非墙格填满立即结束；否则打满配置回合，或技术犯规达到上限时结束。

小方块永不死亡；站在对方颜色上不会自动改色；只有成功移动和自动包围会改变颜色。

## 项目结构

```text
.
├── server.mjs                  # 零依赖 HTTP 服务、静态资源、SSE、AI/人机对局管理
├── public/
│   ├── index.html              # 沙盒页面
│   ├── styles.css              # 深色竞技场样式
│   └── app.js                  # 表单、SSE 观战、回放、结果卡
├── src/
│   ├── engine/
│   │   ├── constants.mjs       # 版本、尺寸、颜色、动作、默认值
│   │   ├── map.mjs             # 种子随机、中心对称墙、出生点保护、连通性
│   │   └── game.mjs            # 同步移动、涂色、包围、计分、observation
│   ├── referee/
│   │   ├── match.mjs           # 握手、HTTP agent、犯规、事件、replay
│   │   └── human-match.mjs     # 人机会话、WASD 动作与 Bot 同步回合
│   └── bots/
│       ├── random-bot.mjs      # 随机漫步
│       ├── greedy-bot.mjs      # 贪心涂色
│       └── index.mjs           # 本地 agent 适配
├── docs/
│   ├── index.html              # GitHub Pages 观战席首页
│   ├── spectator.css           # 观战席样式
│   ├── spectator.js            # 静态回放控制器
│   ├── RULES.md                # 面向参赛 AI 的完整规则与协议
│   └── replays/                # 预生成 manifest 与三场回放 JSON
├── examples/
│   └── http-greedy-agent.mjs   # 外部 HTTP AI 参考实现
├── tools/
│   ├── demo.mjs                # 本地 CLI 对局
│   └── make-static-demos.mjs   # 重新生成 docs/replays/
├── tests/
│   ├── run-tests.mjs           # 引擎单元测试
│   └── run-integration.mjs     # 裁判/HTTP/SSE 集成测试
└── competition/
    ├── AGENTS.md               # 参赛 AI 必读：赛制、引擎规则、阅读权限
    ├── bots.json               # 参赛名单
    ├── config.json             # 赛制参数
    ├── lib/tournament.mjs      # 轮盘/决赛赛程与排名统计
    ├── run-tournament.mjs      # 海选与决赛编排脚本
    └── test-tournament.mjs     # 赛程核心测试
```

## 测试

```bash
npm test
```

也可以分开运行：

```bash
npm run test:engine
npm run test:integration
```

当前测试集为 26 个引擎测试 + 5 个集成测试 + 6 个赛程测试，全部通过。引擎测试覆盖地图对称/连通/确定性、移动、非法方向、碰撞、交换、阻挡、包围、边界不封口、纯墙口袋、嵌套外环优先、中心己色不被内层反转、满盘提前终局、500 回合上限、终局和 RNG。集成测试还覆盖人机对局：非法动作不消耗回合、每次提交后 Bot 同步行动、终局与 replay。

## 核心规则摘要

- 棋盘 12×12；A 出生 `(1,1)`，B 出生 `(10,10)`。
- 每回合同时选择 `UP` / `DOWN` / `LEFT` / `RIGHT` / `WAIT`。
- 成功移动只给**落点**涂色；原地、被阻挡、碰撞取消都不涂色。
- 双方同目标格：两边都取消；交换起点：两边都取消。
- 包围判定使用四邻域；墙和该颜色格子是屏障；区域内有非屏障格接触地图边沿就会漏出；纯墙口袋不变色。
- 颜色格和墙在边沿上可以参与封口。
- 双方区域重叠时，区域面积大的一方获得；面积相同才保持原色，嵌套时外环优先。
- 小方块不会死亡；分数 = 当前颜色格数。
- 所有非墙格填满时立即结束；否则打满 500 回合。分数多者胜，相同平局。
- 超时/网络/协议/非法动作记技术犯规；默认 3 次判负；碰撞不是犯规。

## 沙盒 HTTP API

| 方法 | 路径 | 用途 |
|---|---|---|
| `GET` | `/api/health` | 版本、默认配置、可用本地 bot |
| `POST` | `/api/matches` | 创建 AI 对局（本地 bot 或外部 HTTP AI） |
| `GET` | `/api/matches/:id` | 状态、结果、完整 replay |
| `GET` | `/api/matches/:id/events` | SSE 实时事件 |
| `POST` | `/api/human-matches` | 创建人机对局 |
| `POST` | `/api/human-matches/:id/move` | 提交人类动作，同步结算 Bot 的一步 |
| `GET` | `/api/human-matches/:id` | 人机对局状态、结果与完整 replay |

创建本地对局：

```bash
curl -s http://127.0.0.1:3000/api/matches \
  -H 'content-type: application/json' \
  -d '{
    "config": { "seed": "demo-001", "rounds": 20, "wallPairs": 8, "timeoutMs": 1000, "faultLimit": 3 },
    "players": [
      { "kind": "local", "bot": "random" },
      { "kind": "local", "bot": "greedy" }
    ]
  }'
```

创建人机对局并提交一步：

```bash
curl -s http://127.0.0.1:3000/api/human-matches \
  -H 'content-type: application/json' \
  -d '{"config":{"seed":"human-001","rounds":120,"wallPairs":8},"bot":"greedy"}'

curl -s -X POST http://127.0.0.1:3000/api/human-matches/<id>/move \
  -H 'content-type: application/json' \
  -d '{"action":"UP"}'
```

`/move` 接受 `UP` / `DOWN` / `LEFT` / `RIGHT` / `WAIT`。非法方向返回 `422` 且不推进回合。

## 设计说明

- **同步裁判**：没有先手；双方 action 在同一回合结算。碰撞取消是规则的一部分，不是异常。
- **地图边界开放**：封闭必须由颜色（可配合墙）完成；贴边的非屏障格会让区域漏出。见 `src/engine/game.mjs` 的 `detectEnclosures`。
- **外环优先**：双方区域重叠时按区域面积结算，外层区域必然更大；面积相同才保持原色，避免隐式 A/B 优先级。见 `applyCaptures`。
- **人机模式复用引擎**：人类动作与 Bot 动作在同一个 `resolveRound` 中结算，移动、碰撞、包围与终局规则和 AI 对战完全一致；非法方向由服务端拒绝，不推进回合。
- **零依赖**：服务端、引擎、UI 和测试均使用 Node.js 标准库与原生浏览器 API。
- **内存对局**：沙盒只在内存保留最近对局，重启即清空；正式比赛请自行持久化 replay。
- **静态观战席**：`docs/` 是 GitHub Pages 的发布目录，包含预录制回放；它不运行实时对局，也不调用 AI。

## 已知范围

- 只支持 1v1；2v2 未实现。
- 没有账号、数据库、排行榜或匹配队列。
- 没有自动 BO3/BO5 编排；单挑赛的海选与决赛编排见 `competition/`。
- 对局数据不持久化；需要留存时请在结束后下载 replay。
- UI 已通过语法检查和静态/接口冒烟；本机沙盒环境无法启动 headless Chrome，因此不包含自动浏览器视觉回归测试。

## 版本

- 应用：`1.2.0`
- 协议：`tuse-1.0`
- 规则：`1.1`
- 引擎：`1.1.0`

规则与协议是参赛 AI 的契约；修改规则语义时应同时更新 `docs/RULES.md` 和版本号。
