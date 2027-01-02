# 结构与验证地图

这份地图帮助定位行为、理解状态归属，并在改动后选对验证方式。功能与用户边界以 [README](../README.md) 为准；这里讲的是实现结构。

## 产物与源码

- **`lib/index.js`** 是宿主入口和组合根，只负责稳定导出面；不要在这里堆业务逻辑。
- **`lib/*.js`** 是宿主侧领域模块，纯 ESM、零第三方依赖。`lib/checkpoints.js` 刻意保持独立，只依赖 Node 内置模块，便于单独审查恢复安全。
- **`src/client/*.js`** 是浏览器侧源码片段。DSH 把客户端作为单个 classic script 加载，因此根目录的 **`client.js` 是生成产物**（由 `tools/build-client.mjs` 组装），不要直接修改。
- **`tools/*.mjs`** 是仓库内的构建、结构检查和回归测试；它们不随 npm 包发布。

## 后端模块地图

| 模块 | 负责的问题 |
| --- | --- |
| `app.js` / `activation.js` / `scheduler.js` | 每次 `apply(ctx)` 的组合、并发锁与排队、后台检查与重试调度 |
| `routes.js` / `http.js` | 16 条认证路由、请求边界与响应、凭据/来源脱敏、本地路径展示保护 |
| `constants.js` / `util.js` / `paths.js` / `semver.js` | 纯常量与基础工具；版本比较、profile 路径解析 |
| `settings.js` | 设置的默认值、归一化、按文件路径缓存的原子读写 |
| `manifests.js` / `health.js` / `ignore.js` | 插件 manifest 与来源分类、扩展健康、忽略/恢复状态 |
| `specs.js` / `versions.js` / `market.js` | 安装规格与替换规则、registry 版本/宿主兼容性、市场索引 |
| `engine.js` | 单轮检查 `runOnce` 的编排（读状态、查版本、生成报告） |
| `release.js` | npm / GitHub 版本查询、可信下载 URL、发布归档安装与下载目录清理 |
| `run-action.js` / `actions-upgrade.js` / `actions-rollback.js` / `actions-maintenance.js` | 单插件动作分发、升级、回滚/恢复点、修复/卸载 |
| `restore.js` / `checkpoints.js` | 更新前恢复点、失败恢复、任意版本回滚与校验型文件兜底 |
| `bulk.js` / `account.js` / `transfer.js` / `source-config.js` | 批量升级与取消、账号快照同步、同步码导入导出、插件源配置 |
| `history.js` / `self-update.js` / `results.js` / `rows.js` / `report.js` | 更新历史、自更新一次性交接、结果结算与报告结构 |

`engine.js` 仍是最大的业务编排模块（约 700 行）；继续拆它需要传递大量阶段状态，暂时以清晰函数边界和测试覆盖优先。客户端按 store、API、actions、selectors、样式、视图与插件生命周期拆分；`15-page.js` 仍承载主要 React 页面状态机。

## 状态归属

- **跨插件重载共享**：报告快照、更新历史缓存、自更新状态、清单/市场缓存、`packagesBusy` 安装互斥锁。它们属于进程内的宿主状态，不能放进某次 `apply` 的闭包。
- **每次激活私有**：`activation.js` 中的检查队列、`inFlight` / `retryPending`、`actionInFlight`、批量取消标志和两个重试定时器。`apply` 清理时必须撤销定时器，不能把旧闭包的锁遗留到下一次激活。
- **客户端 store**：`src/client/05-store.js`。状态修改统一走 `commit`，读取状态做单调请求/报告代次淘汰，避免旧响应覆盖新报告。

## 不能省略的顺序

1. 路由先做宿主认证与请求方法/大小检查，再做忙碌锁与参数校验；所有路由都经 `ctx.connection.admit(admissionFacts(request))`。
2. 包管理器变更前必须拿 `beginPackages` 互斥锁，并在 `finally` 中释放；检查/源重试/账号应用与动作之间要串行或排队。
3. 升级前在适用条件成立时保存校验型恢复点；失败时先尝试包管理器回滚，再尝试校验文件兜底；回滚前先给当前版本保存安全点。
4. 宿主报告与磁盘实际版本不一致时先结算外部更新，不能把已经装好的目标版本再回滚掉。
5. 恢复点清理必须保护 `needs-recovery` 点、本次新点和当前恢复目标；空间不足拒绝新建，不删已有目标。

## 改动时怎么验证

```powershell
node tools/build-client.mjs          # 只在改了 src/client 后运行
npm run check                       # 架构/导出/路由/无环 + 生成物是否最新
npm test                            # 全部行为、安全、兼容与压力测试
npm pack --dry-run                  # 核对发布包包含哪些文件
```

`tools/architecture-check.mjs` 会检查：后端模块语法、相对导入只在 `lib/` 内、无循环依赖、`checkpoints.js` 不依赖其它业务模块、16 条 exact 路由、9 个公开导出与 24 个 `internals` 键、入口行数预算。行为回归在 `tools/backend-test.mjs`、`checkpoints-test.mjs`、`recovery-audit-test.mjs`、`restore-test.mjs`、`security-hardening-test.mjs`、`stress-test.mjs` 与客户端/主题脚本中。

测试必须使用临时 `DSH_PROFILE_DIR` / 临时目录；不要对真实 profile 做安装、回滚或自更新试验。界面截图若来自夹具，要明确标注为示意。
