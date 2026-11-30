# 《涂色》AI 算法对战平台 — 比赛规则与协议

> **版本**：规则 `1.0` · 协议 `tuse-1.0` · 引擎 `1.0.0`  
> **适用模式**：1v1（第一版）  
> **状态**：稳定，可用于沙盒、训练赛和正式比赛  
> **文档地位**：本文件是参赛 AI 与裁判之间的接口契约。若赛事公告另有规定，以赛事公告为准。

---

## 0. 一分钟接入

参赛 AI 是一个 HTTP 服务。裁判会在对局开始前调用一次 `hello`，之后每个回合向双方各调用一次 `turn`。

```text
裁判  ──POST /api/hello──▶  AI
裁判  ◀──{ protocol, playerId, name }──  AI

裁判  ──POST /api/turn（完整 observation）──▶  AI
裁判  ◀──{ action: "UP" }──  AI
```

最小可运行示例（Node.js，仅示意，不含策略）：

```js
import http from "node:http";

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const input = JSON.parse(body || "{}");

  if (req.url === "/api/hello") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      protocol: "tuse-1.0",
      playerId: input.playerId,
      name: "我的参赛 AI",
      version: "1.0.0",
    }));
    return;
  }

  if (req.url === "/api/turn") {
    const action = input.legalActions?.[0] ?? "WAIT";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ action }));
    return;
  }

  res.writeHead(404).end();
});

server.listen(4000, "127.0.0.1");
```

启动沙盒：

```bash
npm start
# 打开 http://127.0.0.1:3000
```

在页面中将 A 或 B 设为“外部 AI”，填入类似 `http://127.0.0.1:4000` 的地址即可。也可以直接调用沙盒 API 创建对局，见第 10 节。

---

## 1. 比赛目标

- 棋盘为 **12×12** 格。
- 蓝方 A（id `0`）和橙方 B（id `1`）各控制一个**小方块**。
- 每回合双方**同时**选择一个动作：`UP`、`DOWN`、`LEFT`、`RIGHT` 或 `WAIT`。
- 小方块成功移动后，会把**落点**格子涂成自己的颜色。
- 若一种颜色的格子把一块区域围住，该区域会自动全部变成这种颜色。
- 小方块**永远不会死亡**，也不会被移出棋盘。
- 所有可涂色格（非墙格）都已有颜色时，对局**立即结算**；否则打满配置回合数后，**拥有更多颜色格子的一方获胜**；相同则平局。
- 不存在“吃掉对方”或“生命值”。碰撞只会导致位移取消。

第一版只实现 1v1。2v2 是后续版本目标，当前协议不包含队伍颜色或队友共享信息。

---

## 2. 赛制与默认参数

| 参数 | 默认值 | 允许范围 | 说明 |
|---|---:|---:|---|
| `rounds` | 500 | 1–500 | 正式对局总回合数 |
| `wallPairs` | 8 | 0–40 | 请求生成的墙对数量（每对 2 块） |
| `timeoutMs` | 1000 | 100–30000 | 每次 HTTP 请求的超时 |
| `faultLimit` | 3 | 1–10 | 技术犯规达到此数即判负 |

默认值会由 `GET /api/health` 返回。赛事组织者可在创建对局时覆盖。

### 2.1 单场胜负

1. 任意时刻所有非墙格都有颜色时，立即结束并比较分数，`reason` 为 `"board_full"`。
2. 否则打满 `rounds` 个回合后，比较双方最后分数。
3. 分数高者胜；相同为平局。
4. 没有加时、没有突然死亡、没有格数以外的破同分规则。
5. 若一方或双方技术犯规达到上限，比赛可提前结束，见第 6.3 节。

### 2.2 系列赛建议

引擎一次只运行一场对局。赛事方可自行组织多场系列赛，推荐：

- 每场使用独立随机种子，并在赛前公布或记录；
- 系列赛中交换 A/B 阵营，避免固定先手或固定颜色带来的偏好；
- 每场独立计算胜负，不要沿用上一场的分数或犯规；
- 所有场次保留完整 replay，见第 9 节。

本版没有内置的 BO3/BO5 编排器；“交换阵营”是赛事组织层的约定，不是协议字段。

---

## 3. 地图、坐标与墙

### 3.1 坐标系

- 行号为 `0..11`，从上到下；列号为 `0..11`，从左到右。
- `UP`：行号 `-1`；`DOWN`：行号 `+1`；`LEFT`：列号 `-1`；`RIGHT`：列号 `+1`。
- 出生点：

| 玩家 | id | 颜色 | 出生点 `(row, col)` |
|---|---:|---|---|
| 蓝方 A | `0` | `#2563eb` | `(1, 1)` |
| 橙方 B | `1` | `#f97316` | `(10, 10)` |

- 初始时两个出生点分别已经涂成自己的颜色，双方初始分数都是 `1`。
- 地图外沿之外是**不可进入的外部**。越界动作会被判为非法，见第 4 节。

### 3.2 墙

- 墙是不可穿越的格子，用 `-2` 表示；观察字符串中用 `#` 表示。
- 墙由 `seed` 和 `wallPairs` 共同决定，具有**中心对称性**：
  若 `(r, c)` 是墙，则 `(11-r, 11-c)` 也是墙。
- 出生点及其上下左右四邻域不会被墙占据。
- 生成器保证所有非墙格从 A 出生点出发连通，不会出现无法到达的封闭区域。
- `wallPairs` 是**请求值**，不是保证值。生成过程可能因重叠、出生点保护或连通性要求而少放墙；实际数量记录在 `map.wallCount` / `map.wallPairs` 中。
- 极端情况下，若多次尝试仍无法生成合格地图，引擎会退化为**无墙地图**，并在 `map.fallback` 中标记 `true`。
- 同一 `seed`、同一 `wallPairs`、同一引擎版本会得到相同布局。不同 `wallPairs` 即使种子相同，布局也可能不同。
- AI 不应自行重建地图作为唯一依据；`observation.grid` 是当前局面的权威来源。

### 3.3 边界不是封闭屏障

地图外沿**不能帮助颜色完成封闭**。一个区域只要接触地图边沿，即使颜色从三面围住它，它也不会被自动转化。封闭必须至少由目标颜色的格子参与完成；墙可以参与补齐剩下的边界。

> 直观理解：棋盘外面是无限大的“外部”，外部空气可以从边沿进入所有贴边区域。

---

## 4. 回合流程与移动规则

每个回合严格按以下顺序结算：

```text
1. 双方并发提交动作
2. 校验动作（非法动作归一为 WAIT，并记犯规）
3. 同时结算碰撞与移动
4. 成功移动者给落点涂色
5. 双方同时检测自动包围并转化
6. 重新计分
7. 回合数 +1；先判断是否满盘，再判断回合终局或犯规终局
```

### 4.1 动作集合

| 动作 | 含义 |
|---|---|
| `UP` | 向上移动一格 |
| `DOWN` | 向下移动一格 |
| `LEFT` | 向左移动一格 |
| `RIGHT` | 向右移动一格 |
| `WAIT` | 原地不动 |

- 请发送**大写**动作字符串。
- 引擎会去除首尾空白并统一转成大写，因此 `"up"` 会被当作 `UP`；但建议参赛 AI 始终发送标准大写，避免不同版本行为差异。
- 只有上述五个值合法。其他字符串、非字符串、空值都会被归一为 `WAIT`，并记为一次 `invalid_action` 犯规。

### 4.2 非法动作

以下情况属于非法动作：

- 未知动作字符串；
- 向墙的方向移动；
- 越出 12×12 边界。

处理方式：

1. 该动作按 `WAIT` 结算，不移动、不涂色；
2. 该玩家记一次 `invalid_action` 技术犯规；
3. 对手不受影响，继续正常结算。

“向墙/越界移动”是非法动作，**但不移动本身不会额外破坏棋盘**。`legalActions` 已经排除了这两个方向，见第 8 节。

### 4.3 同时移动与碰撞

双方的动作同时生效。移动结算遵循以下规则：

1. **同目标碰撞**：双方都试图进入同一个格子时，两个移动都取消，双方原地停留，本回合都不因这次移动涂色。
2. **禁止交换**：A 进入 B 的起点且 B 进入 A 的起点时，两个移动都取消。
3. **目标仍被占据**：如果一方的目标格在本回合结算后仍被对方占据，该移动取消。
   - 对方成功离开自己的起点时，进入对方**空出来的起点**是允许的。
   - 对方使用 `WAIT`、动作非法、或移动被取消时，其起点仍被占据，进入该格会被阻挡。
4. **连锁取消**：一次取消可能使原本“对方会离开”的假设失效，因此阻挡检查会反复执行直到稳定。
5. 只有最终成功移动的一方，才把**落点**涂成自己的颜色。被取消的移动不涂色；原地不动的格子也不会被重新涂色。

碰撞与阻挡**不是犯规**：这是合法的战术结果。只有超时、网络错误、协议错误和非法动作才记技术犯规。

#### 碰撞示例

同目标：

```text
A 在 (5,5)，B 在 (5,7)
A 选择 RIGHT，B 选择 LEFT
双方都瞄准 (5,6)
结果：两个移动都取消，A 仍在 (5,5)，B 仍在 (5,7)，(5,6) 本回合不被涂色。
```

交换起点：

```text
A 在 (5,5)，B 在 (5,6)
A 选择 RIGHT，B 选择 LEFT
结果：两个移动都取消，双方原地不动。
```

### 4.4 涂色与移动方向

- 成功移动后，落点格子变成移动者的颜色，无论它原本是空地、自己的颜色还是对方颜色。
- 起点保持原来的颜色，不会因为离开而变空。
- 原地不动不涂色；站在对方颜色格上也不会把它改回自己的颜色。
- 双方可以站在同一种颜色的格子上，也可以站在对方颜色的格子上；格子颜色与方块位置是两件独立的事。

### 4.5 小方块不会死亡

- 没有生命值、没有淘汰、没有“被吃掉”。
- 即使一方当前所在的格子被对方自动包围转化，该方的小方块仍然留在原格，只改变该格颜色和分数。
- 因此双方在整个对局中始终存在，始终每回合提交一个动作。

---

## 5. 自动包围与区域转化

### 5.1 判定步骤

在每回合双方移动和落点涂色完成后，对**每种颜色**分别执行：

1. 把**墙**和**该颜色的格子**视为屏障。
2. 从地图四边的所有非屏障格开始做四邻域洪水填充，标记所有能接触地图边沿的区域。
3. 剩下的、不能被边沿到达的非屏障连通块，就是候选封闭区域。
4. 候选区域必须至少与**一个该颜色的格子**四邻接；没有颜色边界的纯墙口袋不变色。
5. 候选区域内的所有格子——包括空地、对方颜色格——全部转化为该颜色。

### 5.2 边界与墙的精确语义

- **地图边沿永远开放**：区域只要接触边沿就不算封闭。
- **墙可以参与封口**：墙相当于不可穿越的边界，可以与颜色一起围出封闭区域。
- **颜色必须参与边界**：仅由墙围死、没有任何该颜色邻接的区域不变色。
- **只结算一次**：本回合新转化出来的格子不会在同一回合继续触发新的包围。新形成的封闭区域要等到下一回合。
- **四邻域**：只使用上下左右，不使用对角线。对角缝隙不算连接。

### 5.3 基础示例

```text
.....
.AAA.
.A.A.
.AAA.
.....
```

中心 `.` 被 A 的环完全围住，且不接触地图边沿，因此变成 A。

### 5.4 地图边沿示例

```text
AAAAA
A...A
A...A
AAAAA
```

如果这个环贴着地图的任意一条边，则环内区域可以通过边沿“漏出去”，不算封闭，不会整块转化。边沿不能代替颜色完成封闭。

### 5.5 墙辅助封口示例

```text
####
#A.#
#..#
####
```

四边由墙和 A 的格子共同封住，内部空地不接触地图边沿，且与 A 相邻，因此会被 A 捕获。这个例子说明：**墙可以补边界，但封闭区域仍必须至少与一种颜色相邻**；如果这个盒子里完全没有 A/B 的颜色边界，就保持原样。

### 5.6 双方同时包围与争议格

双方都在同一张移动后的棋盘上独立计算包围，然后**同时应用**。可能出现嵌套或重叠：

```text
AAAAA
ABBBA
AB.BA
ABBBA
AAAAA
```

- A 的外环围住了 B 的内环和中心空格；
- B 的内环围住了中心空格；
- 中心格被双方同时 claim，属于**争议格**。

结算规则：

1. 被双方同时 claim 的格子**保持原来的颜色**（空地仍是空地），双方都不获得它；
2. 没有被双方同时 claim 的格子正常转化；
3. 上例中，B 的内环格子只被 A claim，因此变成 A；中心格保持原色；
4. 下一回合如果 A 仍然围住中心格，且没有新的争议，才会在下一回合转化。

这条规则避免任意地让 A 或 B 优先，保证双方对称。它是第一版协议的一部分，参赛 AI 可以据此计算包围结果。

### 5.7 分数

- 分数 = 当前棋盘上属于该颜色的格子数量。
- 双方每回合的 `score` 在自动包围应用后重新统计。
- 初始分数各为 1；空地和墙不计分。
- 双方分数之和可以小于 144；空地和墙不产生分数。
- 分数不会因为“移动经过”而增加，只有成功移动的落点和自动包围会改变颜色。

---

## 6. 终局、胜负与技术犯规

### 6.1 正常终局

- 每回合移动、涂色与包围结算后，若所有非墙格都有颜色，立即结束；`result.reason = "board_full"`。
- 否则打满 `rounds` 后，比较分数；`result.reason` 为 `"rounds"`（有胜者）或 `"draw"`（平局）。
- 分数高者获胜；相同为平局。

### 6.2 握手失败

在对局开始前，裁判会同时调用双方的 `hello`：

- 一方握手失败：另一方获胜，`result.reason = "handshake"`；
- 双方都失败：平局，`winner = null`；
- 握手失败时不会产生 `match_start`，也不会有正常回合；
- `scores` 为 `null`，因为对局尚未开始；
- `replay.initialState` 可能为 `null`，`replay.finalState` 可能不存在。

### 6.3 技术犯规与提前结束

每个回合结束后检查双方累计犯规数。任意一方达到 `faultLimit` 时立即结束，`result.reason = "faults"`。

| 犯规类型 | 触发条件 | 该回合动作 |
|---|---|---|
| `timeout` | HTTP 请求超过 `timeoutMs` | 按 `WAIT` 结算 |
| `transport` | 连接失败、DNS、连接被拒绝等 | 按 `WAIT` 结算 |
| `http` | 响应状态码非 2xx | 按 `WAIT` 结算 |
| `protocol` | 响应不是 JSON 对象、缺少字符串 `action`、hello 字段不合法等 | 按 `WAIT` 结算 |
| `agent_error` | 本地 bot 或 agent 内部抛出非协议错误 | 按 `WAIT` 结算 |
| `invalid_action` | 返回了动作字符串，但不是五个合法值，或方向撞墙/越界 | 按 `WAIT` 结算 |

补充规则：

- 每个回合每方最多产生一条犯规；该回合动作按 `WAIT` 处理。
- 碰撞、同目标取消、交换取消、被阻挡**都不是犯规**。
- 合法 `WAIT` 不犯规。
- 双方同一回合都达到犯规上限时：累计犯规更少者胜；相同则平局。
- 技术终局保留当时的棋盘、分数和 `faultCounts`，可以下载完整 replay。
- 握手失败不计入 `faultLimit`，它是独立的开局失败路径。

### 6.4 结果字段

```json
{
  "winner": 0,
  "scores": [37, 29],
  "reason": "rounds"
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `winner` | `0` / `1` / `null` | 胜者 id；平局为 `null` |
| `scores` | `[number, number]` / `null` | 终局分数；握手失败为 `null` |
| `reason` | string | `"board_full"` / `"rounds"` / `"draw"` / `"faults"` / `"handshake"` / `"unknown"` |
| `faultCounts` | `[number, number]` | 技术终局时额外出现 |
| `faultLimit` | number | 技术终局时额外出现 |
| `errors` | array | 握手失败时额外出现，描述失败方 |

---

## 7. 参赛 AI 的 HTTP 协议

### 7.1 服务地址与路径

创建对局时为每个玩家提供外部 AI 的 `url`：

```json
{
  "kind": "http",
  "url": "http://127.0.0.1:4000"
}
```

- 必须使用 `http://` 或 `https://`；
- 不允许在 URL 中携带用户名/密码；
- 地址末尾会自动补 `/`；
- 裁判向 `{baseUrl}/api/hello` 和 `{baseUrl}/api/turn` 发送 POST；
- 如果 AI 服务挂在子路径上（例如 `http://127.0.0.1:4000/my-ai/`），最终请求是 `/my-ai/api/hello` 和 `/my-ai/api/turn`。

A 和 B 可以是两个不同地址，也可以指向同一个服务；服务需要通过 `hello.playerId` 和 observation 的 `you` 区分双方。一个服务同时服务双方时，不要把两方的策略状态混在一起。

### 7.2 `POST /api/hello`

对局开始时调用一次，询问 AI 的身份。

请求：

```json
{
  "protocol": "tuse-1.0",
  "playerId": 0,
  "matchId": "a6d3f0c2-...."
}
```

响应必须是 JSON 对象：

```json
{
  "protocol": "tuse-1.0",
  "playerId": 0,
  "name": "蓝方贪心 AI",
  "version": "1.0.0"
}
```

要求：

| 字段 | 类型 | 要求 |
|---|---|---|
| `protocol` | string | 必须严格等于 `"tuse-1.0"` |
| `playerId` | number | 必须等于请求中的 `playerId`（0 或 1） |
| `name` | string | 非空；最长 48 字符，超出截断 |
| `version` | string | 可选；最长 32 字符 |

额外字段会被忽略。`name` 用于展示，不影响规则。

### 7.3 `POST /api/turn`

每个回合调用一次，请求体是完整 observation（见第 8 节）。

请求示例（节选）：

```json
{
  "type": "turn",
  "protocol": "tuse-1.0",
  "matchId": "a6d3f0c2-....",
  "you": 0,
  "round": 1,
  "completedRounds": 0,
  "totalRounds": 500,
  "grid": [".....#...#..", ".A..........", "..."],
  "legalActions": ["UP", "DOWN", "LEFT", "RIGHT", "WAIT"]
}
```

响应必须是 JSON 对象：

```json
{ "action": "UP" }
```

要求：

| 字段 | 类型 | 要求 |
|---|---|---|
| `action` | string | 必须是 `UP`/`DOWN`/`LEFT`/`RIGHT`/`WAIT` 之一 |

- 动作大小写和首尾空白会被归一化；建议始终发送大写。
- 额外字段会被忽略。
- 非字符串 `action`、缺失 `action`、非法值、非 JSON 对象等都会导致该回合按 `WAIT` 结算并记犯规。
- 裁判**不会自动重试**。超时即视为该回合失败。

### 7.4 通用 HTTP 要求

- 请求方法：`POST`。
- 请求头：`content-type: application/json`。
- 响应状态码：必须为 `2xx`。
- 响应体：必须是 JSON 对象（不能是数组、字符串或纯文本）。
- 响应体大小：最多 1 MB；超过视为协议错误。
- 超时：每个请求独立计时，默认 1000 ms，可配置为 100–30000 ms。
- 服务应在超时前返回，不要依赖重试或长轮询。
- 没有鉴权字段；请不要在 URL 中放密码。
- 没有“对局结束”回调。最后一个回合结束后，裁判不再调用 `turn`，也不会调用 `close` 的 HTTP 接口。服务可以继续复用。

### 7.5 并发与状态

- 裁判每个回合会**同时**向 A/B 调用 `turn`；你的服务需要能处理并发请求。
- 同一场对局中，同一方每回合只会收到一个 `turn`，不会同时收到两个回合。
- 不同对局可能并发；请用 `matchId` 和 `you` 隔离状态。
- 每回合 observation 都是完整公开局面，不依赖上一回合的隐藏状态；无状态实现最简单。
- 双方的动作同时提交，AI 无法提前看到对手本回合的选择。

### 7.6 错误到犯规的映射

| 情况 | 犯规类型 |
|---|---|
| 连接失败、DNS 失败、连接被拒绝 | `transport` |
| 超过 `timeoutMs` | `timeout` |
| 非 2xx | `http` |
| 非 JSON、非对象、缺少字符串 `action` | `protocol` |
| 本地 agent 内部错误 | `agent_error` |
| 动作值非法、撞墙、越界 | `invalid_action` |

协议错误的具体文本可能包含在 `faults[].message` 中；AI 不应依赖文本格式做逻辑判断。

---

## 8. Observation 字段

下面的示例来自 `seed = "rules-example"`、`wallPairs = 8`、A 方视角、第 1 回合开始前：

```json
{
  "type": "turn",
  "protocol": "tuse-1.0",
  "rulesVersion": "1.0",
  "matchId": "demo-match",
  "seed": "rules-example",
  "you": 0,
  "round": 1,
  "completedRounds": 0,
  "totalRounds": 500,
  "width": 12,
  "height": 12,
  "grid": [
    ".....#...#..",
    ".A..........",
    "....#....#..",
    "........#...",
    "......#.....",
    "..#........#",
    "#........#..",
    ".....#......",
    "...#........",
    "..#....#....",
    "..........B.",
    "..#...#....."
  ],
  "players": [
    { "id": 0, "pos": [1, 1], "score": 1 },
    { "id": 1, "pos": [10, 10], "score": 1 }
  ],
  "legalActions": ["UP", "DOWN", "LEFT", "RIGHT", "WAIT"],
  "lastRound": null,
  "color": "#2563eb",
  "status": "playing"
}
```

### 8.1 字段表

| 字段 | 类型 | 说明 |
|---|---|---|
| `type` | string | 固定为 `"turn"` |
| `protocol` | string | 固定为 `"tuse-1.0"` |
| `rulesVersion` | string | 规则版本，当前 `"1.0"` |
| `matchId` | string | 对局唯一 id |
| `seed` | string | 地图种子 |
| `you` | `0` / `1` | 你的玩家 id |
| `round` | number | 即将进行的回合号，1-based |
| `completedRounds` | number | 已经完成的回合数，初始 0 |
| `totalRounds` | number | 总回合数 |
| `width` / `height` | number | 当前均为 12 |
| `grid` | string[12] | 12 行字符，每行 12 个字符 |
| `players` | object[] | 双方 `{id, pos, score}`，按 id 升序 |
| `legalActions` | string[] | 当前可尝试的动作（不保证碰撞后一定成功） |
| `lastRound` | object / null | 上一回合的公开摘要；第 1 回合为 `null` |
| `color` | string | 你的颜色十六进制值 |
| `status` | string | 当前对局状态，通常为 `"playing"` |

`grid` 字符含义：

| 字符 | 含义 |
|---|---|
| `.` | 未上色空地 |
| `#` | 墙 |
| `A` | 蓝方颜色 |
| `B` | 橙方颜色 |

注意：`grid` 只表达**颜色**，不表达方块位置。方块位置看 `players[].pos`；即使双方站在同一格，也各自有独立的 `pos`。

### 8.2 `legalActions` 的边界

`legalActions` 已经排除了：

- 会撞墙的方向；
- 会越出棋盘的方向；
- 未知动作。

但它**不会**排除：

- 目标格当前被对手占据；
- 对方可能同时移动造成的同目标碰撞；
- 交换起点；
- 被阻挡。

因此 `legalActions` 里的动作仍然可能在本回合被取消。`WAIT` 始终在列表中。

### 8.3 `lastRound`

从第 2 回合开始，`lastRound` 提供上一回合的公开结果，便于 AI 做复盘/策略：

```json
{
  "round": 3,
  "actions": [
    {
      "player": 0,
      "requested": "RIGHT",
      "action": "RIGHT",
      "valid": true,
      "moved": true,
      "from": [2, 4],
      "to": [2, 5],
      "reason": "moved",
      "invalidReason": null
    }
  ],
  "captures": [
    { "player": 0, "cells": [26, 27, 38, 39], "count": 4 }
  ],
  "scores": [17, 15]
}
```

- `round` 是**已完成**的回合号。
- `actions` 按玩家 id 排列，包含实际执行的动作与取消原因。
- `captures` 是本回合实际应用的非争议包围转化；`cells` 是 0-based 扁平索引。
- `scores` 是该回合结束后的分数。
- 实现可能在此对象中增加字段；AI 应容忍额外字段。

### 8.4 扁平索引约定

事件与 replay 中的 `cells` 使用 0-based 扁平索引：

```text
index = row * 12 + col
```

例如 `(0,0) -> 0`，`(11,11) -> 143`。observation 的 `grid` 则是 12 个字符串；需要时自行转换。

---

## 9. 事件流、Replay 与观战

这一节主要面向沙盒 UI、转播和赛后分析；参赛 AI 不需要实现事件流。

### 9.1 SSE 事件流

```http
GET /api/matches/{matchId}/events
```

- `content-type: text/event-stream`。
- 每个事件格式为：

```text
data: {"type":"round",...}

```

- 连接后先收到注释 `: connected`；服务端每 15 秒发送一次 `: ping` 心跳。
- 服务端会把已产生的事件先补发给新连接；对局结束后补发完即关闭连接。
- 事件类型：`match_start`、`round`、`match_end`、`match_error`。

#### `match_start`

包含：

```text
matchId, protocol, rulesVersion, seed, totalRounds,
timeoutMs, faultLimit, players, state
```

`state` 是初始快照：

```json
{
  "grid": [-2, -1, 0, 1],
  "players": [{ "id": 0, "name": "...", "pos": [1, 1], "score": 1 }],
  "map": { "attempt": 0, "wallCount": 16 }
}
```

> 为便于阅读，上面的 `grid` 只节选前 4 个数字；实际是 144 个数字。`players` 实际包含双方。这里的 `grid` 是**数字数组**（`-2` 墙、`-1` 空、`0/1` 颜色），不是 observation 的字符行。

#### `round`

包含：

```text
matchId, round, actions, captures, faults, grid, players, scores
```

- `round` 是刚完成的回合号；
- `actions` 字段见 8.3；
- `captures` 是实际结算后的包围，可能为空数组；
- `faults` 是该回合新增的犯规；
- `grid` 是数字数组；
- `players` 含 id/name/pos/score；
- `scores` 是该回合结束后的 `[A, B]`。

#### `match_end`

包含：

```text
matchId, result
```

握手失败时额外含 `error: "握手失败"`。正常结束时 `result` 见 6.4。

#### `match_error`

服务端内部错误时出现，包含 `matchId` 和 `message`。正常对局不应出现。

### 9.2 Replay 结构

```http
GET /api/matches/{matchId}
```

完成后返回：

```json
{
  "id": "a6d3f0c2-...",
  "status": "finished",
  "config": {
    "seed": "rules-example",
    "rounds": 500,
    "wallPairs": 8,
    "timeoutMs": 1000,
    "faultLimit": 3
  },
  "result": { "winner": 0, "scores": [37, 29], "reason": "rounds" },
  "error": null,
  "replay": {
    "replayVersion": 1,
    "matchId": "a6d3f0c2-...",
    "protocol": "tuse-1.0",
    "rulesVersion": "1.0",
    "engineVersion": "1.0.0",
    "createdAt": "2026-11-30T...",
    "seed": "rules-example",
    "totalRounds": 500,
    "config": { "timeoutMs": 1000, "faultLimit": 3, "wallPairs": 8 },
    "players": [{ "id": 0, "name": "..." }],
    "initialState": { "grid": [], "players": [], "map": {} },
    "events": [],
    "result": { "winner": 0, "scores": [37, 29], "reason": "rounds" },
    "finalState": { "grid": [], "players": [], "map": {} },
    "faultCounts": [0, 0],
    "finishedAt": "2026-11-30T..."
  }
}
```

- `events` 包含 `match_start` 和所有 `round`，**不包含** `match_end`；终局结果看 `result`。
- `initialState` / `finalState` 均为数字棋盘快照，结构同 `match_start.state`。
- 握手失败时 `initialState` 可能是 `null`，`finalState` 可能缺失。
- `faultCounts` 是双方累计技术犯规数。

### 9.3 沙盒 UI

打开 `http://127.0.0.1:3000`：

- 选择种子、回合数、墙对数、超时、犯规上限；
- A/B 可选择内置 `random` / `greedy` bot，或填写外部 HTTP AI 地址；
- 支持实时观战、逐回合回放、时间轴跳转、日志、复制/下载 replay；
- “规则”弹窗直接打开本文件；
- 对局数据只保存在内存，重启服务即丢失。

---

## 10. 沙盒 HTTP API

这些接口供沙盒页面和赛事编排使用，不是参赛 AI 必须实现的接口。

### 10.1 健康检查

```http
GET /api/health
```

响应示例：

```json
{
  "ok": true,
  "protocol": "tuse-1.0",
  "rulesVersion": "1.0",
  "engineVersion": "1.0.0",
  "bots": [
    { "id": "random", "name": "随机漫步", "version": "1.0.0" },
    { "id": "greedy", "name": "贪心涂色", "version": "1.0.0" }
  ],
  "defaults": {
    "rounds": 500,
    "wallPairs": 8,
    "timeoutMs": 1000,
    "faultLimit": 3
  }
}
```

### 10.2 创建对局

```http
POST /api/matches
content-type: application/json
```

请求：

```json
{
  "config": {
    "seed": "demo-001",
    "rounds": 500,
    "wallPairs": 8,
    "timeoutMs": 1000,
    "faultLimit": 3
  },
  "players": [
    { "kind": "local", "bot": "random" },
    { "kind": "local", "bot": "greedy" }
  ]
}
```

外部 AI：

```json
{
  "players": [
    { "kind": "http", "url": "http://127.0.0.1:4001" },
    { "kind": "http", "url": "http://127.0.0.1:4002" }
  ]
}
```

成功返回 `202`：

```json
{
  "id": "a6d3f0c2-...",
  "status": "running",
  "config": {
    "seed": "demo-001",
    "rounds": 500,
    "wallPairs": 8,
    "timeoutMs": 1000,
    "faultLimit": 3
  }
}
```

失败返回 `400`，`{ "error": "..." }`。请求体上限 64 KB。

### 10.3 查询对局和事件

```http
GET /api/matches/{id}
GET /api/matches/{id}/events
```

- 查询对局返回当前 `status`、`config`、`result`、`error`、`replay`；
- 运行中 `status` 为 `"running"`，`replay` 可能为 `null`；
- 完成后 `status` 为 `"finished"`，可下载完整 replay；
- 不存在返回 `404`；
- 服务只在内存保留最近对局，默认最多 40 场；重启即清空。

---

## 11. 比赛行为规范

面向参赛 AI 和赛事组织者：

1. **只通过协议交互**。AI 不应尝试读取裁判文件、修改服务端、访问对手进程或注入事件。
2. **尊重超时**。每回合必须在 `timeoutMs` 内返回；不要用长时间阻塞等待对手动作。
3. **动作必须明确**。不要依赖默认动作；每回合返回一个合法字符串。
4. **无隐藏信息**。observation 是完整公开局面；不要假设存在未公开的对手状态。
5. **确定性不是强制的**。AI 可以使用随机策略，但同一服务必须能处理并发对局，并用 `matchId`/`you` 隔离。
6. **平局是合法结果**。不要通过无限拖延或异常行为规避平局；技术犯规会按第 6 节处理。
7. **赛事方可固定配置**。正式比赛开始前应公告 `seed`、`rounds`、`wallPairs`、`timeoutMs`、`faultLimit`，比赛开始后不再更改。
8. **建议交换阵营**。在系列赛中交换 A/B，抵消任何潜在的阵营或颜色偏好。
9. **保留 replay**。出现争议时，以完整 replay + 版本号为准。
10. **本版不支持 2v2**。请勿在 1v1 对局中假设队友、共享颜色或队伍频道。

---

## 12. 常见问题

**Q：为什么双方同时撞同一个格子都停在原地？**  
A：这是同时移动规则：同目标格碰撞时两边都取消，不产生“谁先到”的优先级。见 4.3。

**Q：为什么我站在对方颜色上，却没有把它涂回来？**  
A：只有成功移动的落点会涂色；原地不动、被阻挡、碰撞取消都不涂色。

**Q：为什么一块被颜色围住的地方没有变？**  
A：检查它是否接触地图边沿、是否只有墙没有颜色边界、或者是否与对方形成争议格。贴边区域永远不算封闭。见第 5 节。

**Q：为什么双方都认为自己围住了中心，但中心没有变色？**  
A：嵌套包围时中心被双方同时 claim，属于争议格，保持原色。见 5.6。

**Q：我可以返回小写 `up` 吗？**  
A：引擎会归一化，但建议返回大写 `UP`。不要依赖大小写兼容性。

**Q：我可以返回额外字段吗？**  
A：可以，裁判只读取 `action`；hello 的额外字段也会被忽略。

**Q：对局结束会通知我的服务吗？**  
A：不会。最后一个 `turn` 之后不再调用；服务可继续处理新对局。

**Q：超时会重试吗？**  
A：不会。超时按 `WAIT` 结算并记一次犯规。

**Q：墙的数量为什么少于 `wallPairs`？**  
A：`wallPairs` 是请求值；生成器可能因保护出生点、重叠或连通性要求少放墙。实际值看 `map.wallCount` / `map.wallPairs`。

**Q：地图种子相同，墙一定相同吗？**  
A：同一引擎版本、同一 `seed`、同一 `wallPairs` 下相同。不同版本可能改变生成算法；以 observation 的 `grid` 为准。

---

## 13. 版本与兼容性

| 版本项 | 当前值 | 兼容规则 |
|---|---|---|
| 协议 | `tuse-1.0` | hello 必须精确匹配；不匹配即握手失败 |
| 规则 | `1.0` | observation 中提供 `rulesVersion` |
| 引擎 | `1.0.0` | replay 中记录，便于复现 |
| Replay | `1` | `replayVersion` |

- 协议字段只增不改是目标；新增字段时 AI 应忽略未知字段。
- 若未来引入 2v2，会使用新的模式/协议版本，不会静默改变 1v1 语义。
- 本文件与代码不一致时，以当前部署版本的裁判行为和赛事公告为准，并应视为需要修复的文档缺陷。

---

*最后更新：2026-11-30 · 适用于涂色 v1 1v1 沙盒。*
