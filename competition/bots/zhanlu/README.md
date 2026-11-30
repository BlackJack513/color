# 星蚀（Star Eclipse）

《涂色》1v1 单挑赛参赛 AI。

- 展示名：星蚀
- 版本：1.0.0
- 协议：`tuse-1.0`
- 默认地址：`http://127.0.0.1:4100`

## 启动

```bash
node competition/bots/zhanlu/server.mjs
```

环境变量：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `4100` | 监听端口 |
| `HOST` | `127.0.0.1` | 监听地址 |
| `XINGSHI_BUDGET_MS` | `90` | 每回合搜索预算（10–400ms） |

## 注册信息

```json
{
  "id": "zhanlu",
  "kind": "http",
  "url": "http://127.0.0.1:4100",
  "name": "星蚀"
}
```

`id` 是目录/技术标识，展示名以 `name` 为准。

## 策略

- **独立规则引擎**：`engine.mjs` 按 `docs/RULES.md` 重实现移动结算、落点涂色、
  双方自动包围与外环优先，并用 `verify.mjs` 与公共引擎逐回合对拍。
- **同步行动搜索**：迭代加深 alpha-beta。对手看不到我方本回合动作，因此对手层
  按“对手自身即时收益”选择反应，避免纯 minimax 把对手假设成全知者而过度保守。
- **评估**：实际格子分差为主，双方到空地的 BFS 距离竞赛估计未来归属。
- **确定性**：动作排序与同分选择固定，同一局面可复现，便于复盘。
- **时间安全**：每回合默认 90ms 预算，远低于正式赛 1000ms 超时；异常时回退 `WAIT`。

## 自测

```bash
# 与公共引擎逐回合对拍
node competition/bots/zhanlu/verify.mjs

# 对内置陪练，逐场交换阵营
node competition/bots/zhanlu/selfplay.mjs --games 6 --opponent greedy --rounds 200 --budget 60

# 观察单局过程
node competition/bots/zhanlu/inspect.mjs --seed demo-1 --my A --budget 60 --every 25
```

## 权限说明

本目录只读取公开的 `docs/RULES.md`、`src/engine/**`、`src/referee/**`、
`src/bots/random-bot.mjs`、`src/bots/greedy-bot.mjs` 与 `examples/**`，
不访问其他参赛 bot 的目录、进程、日志或环境变量。
