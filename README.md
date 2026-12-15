# 更新器 · dsh-panel-updater

> DeepSeek Harness 的左侧栏更新器：一次点击，看清每个插件的版本、依赖与扩展状态。

[![npm](https://img.shields.io/npm/v/dsh-panel-updater?color=2563eb&logo=npm)](https://www.npmjs.com/package/dsh-panel-updater)
[![license](https://img.shields.io/badge/license-MIT-green)](./LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.1-7c3aed)](https://github.com/deepseek-ai)
[![开放插件市场](https://img.shields.io/endpoint?url=https%3A%2F%2Fdshopen.org%2Fbadge%2Fdsh-panel-updater.json)](https://dshopen.org/zh/plugins/dsh-panel-updater/)

装到十几个插件之后，麻烦的其实只有三件事：**谁该更新**、**为什么不工作了**、**换台电脑怎么搬过去**。更新器把这三件事收进一个面板。

> This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.

---

## 安装

```powershell
dsh plugin add dsh-panel-updater
```

也可以在 DSH 的「插件」页搜索 `dsh-panel-updater`。

装好后左侧栏会出现一个循环箭头图标，点开就是面板。

---

## 它能做什么

### 一眼看清所有插件

- **按来源分组**：云端安装 / 本地链接 / Git 副本 / 本插件
- **组内按"需要你处理"排序**：扩展加载失败 → 有可升级版本 → 缺依赖（必需或可选）→ npm 别名查不到版本（需手动升级）→ 其余安静的排后面
- 每行给出：名称、当前版本、最新版本、状态、来源标识（`npm` / `本地` / `git`）
- **点名称**打开插件介绍页；旁边还有「仓库」「源」按钮；本地安装的会直接**打开系统资源管理器**定位到文件

### 更新，但不要打扰你

- **打开面板不会触发检查**——只读上一次的结果，秒开不卡；只有报告超过 5 分钟才会静默重查一次
- 检查在后台按你设定的间隔静默进行，发现新版本直接装
- 想手动时：单条「升级」，或标题栏「一键升级（N）」，逐条执行并给出结果；升级成功的行会立刻显示新版本，不用等下一次检查
- 出现「已安装新版本，刷新页面后生效」时，点「立即刷新」只重载页面（让新的前端代码生效），刷新后若有刚更新的行，面板会自动再查一次，提示自动消失，不需要再手动点「检查」
- **已经是最新时按钮是灰的**，不给你点没用的按钮
- **本地安装也能追踪**：`file:` / `link:` 安装的插件，只要它的 `package.json` 指向 GitHub 仓库且该仓库发布了 Release，更新器就会查询最新的 release tag 并下载发布的 `.tgz` 来升级
- **npm 别名也能自动升级**：`name: npm:@scope/real-package` 这种安装，查询和安装都按真实包名走，不再卡在「需手动升级」
- **更新器会检查自己的新版**（npm 上的 `dsh-panel-updater`），但**永远不会自动替换自身**——那会让面板当场消失。想升级它自己：通过 npm 重装，或（开发模式）在仓库里 `git pull` 后重启

### 依赖与扩展，真的会查

- 读每个包自己声明的 `peerDependencies`，并区分**必需**与**可选**：可选依赖缺失只提示「只影响对应附加功能」，不会误报成故障
- 扩展状态读 Loader 真实的 fiber 结果，失败的行标红并可「修复」（重新挂载）
- 缺依赖时展开行内说明：**依赖和插件是什么关系、为什么缺、影响范围**，并给出可复制的命令
- 只有插件市场里确实存在对应包时才出现「装依赖」按钮——普通库不会假装能装

### 把整套配置搬到另一台设备

- **同步码**：生成一段 `DSHU1-…`，复制到另一台设备粘贴即可。带勾选列表（全选 / 单选 / 取消 → 确认安装），不需要账号、网盘或文件
- **平台过滤**：码里带每个插件的平台声明，手机端导入时桌面专属插件会被禁用勾选并标注原因，不会硬装
- **本地安装也能搬**：`file:` 装的插件会解析出真正的远程源（插件市场条目或仓库地址），新设备据此重新安装；实在没有远程源的才标「需手动拷贝」
- **账号快照**（可选）：以登录账号为键保存在本机，放进 OneDrive / 坚果云 等同步盘即可多机共享。卡片会明确告诉你属于哪种情况——DSH 目前没有云端配置存储，这一点不会含糊

### 出问题能定位，而不是只亮个红点

- 每条问题都给出三层：**阶段**（源查询 / 更新 / 插件清单 / 检索插件源…）→ **对象**（哪个插件或哪个索引地址）→ **原因**，原始诊断可展开查看
- **红点 = 真问题**（挡住更新），**黄点 = 提示**（不影响更新，例如某个插件源暂时连不上）
- 插件源偶尔超时会**沿用上次成功抓到的数据**，并标出「沿用 hh:mm 的数据」，不会因为一次抖动就报警
- 每条问题旁边直接给修复按钮：「重试」「重试源」「修复」
- **不想看的问题可以「忽略」**：忽略后面板和侧栏图标都不再提示，写入设置、重启依然有效；同一问题在之后的检查里也不会再冒出来。底部显示「已忽略 N 条问题 · 恢复显示」，点一下立刻回来——不需要重新检查
- 插件源读不到时，除了「重试源」还有**「代处理」**：复制一段排查指令（连通性、返回格式、鉴权、路径是否失效）到新对话，让 DeepSeek 帮你定位

### 列表：排序与分页

- 排序：**默认（需要处理的优先）/ 名称 / 安装时间 新→旧 / 旧→新**
- 每页 **10 / 20 / 30 条**，超过一页时底部出现「上一页 / 第 i / n 页 / 下一页」
- 所有行共用同一套固定列宽，无论某一行有多少说明文字，名称、当前版本、最新版本、状态始终在同一条竖线上

### 卸载

- 每行最右边有「卸载」，**两步确认**：第一次点亮成「确认卸载」，5 秒内再点才真正移除，超时自动恢复，避免手滑
- 点表头「名称」左边的框进入**多选模式**，每行出现勾选框；此时卡片标题栏出现红色的「卸载选中 (N)」，点了逐个卸载
- 卸载是串行执行的（宿主对安装类操作加锁），完成后自动清空选择、列表刷新
- **更新器不会卸载自己**：那一行没有勾选框，接口层也会直接拒绝——否则面板会当场消失且没有入口再装回来

### 主题：跟着主题走，而不是跟主题对着干

面板不写死配色，每个颜色都是"**先问主题，再用自己的兜底**"：

| 颜色 | 来源 |
|---|---|
| 面板底 / 卡片底 / 边框 / 正文 | 主题的 `bg-layer-*`、`border-l*`、`label-*` |
| 按钮强调色 | 主题的 `brand-primary`，主题没定义时按明暗给不同默认值 |
| 实心按钮上的文字 | 主题的 `label-primary-inverted`（主题保证它是"品牌色上的反色文字"） |
| **红 / 橙 / 绿 状态色** | **固定不变**——"错误就是红、警告就是橙"是通用语义，主题不能把它改掉 |

深色和浅色主题会自动拿到不同的兜底值（运行时读取正文色亮度判断），所以社区主题基本都能直接适配。

### 版本要求不满足时

某个新版本要求更高版本的 DSH 时，更新器会：

1. **不尝试安装**（避免每次都失败），这个版本也不计入「一键升级」的数量
2. 把升级按钮变成禁用的「升级不可用」，悬停显示需要的 DSH 范围
3. 在问题区留一条橙色提示，写明「要求 DSH >=x.y.z，当前 a.b.c，已跳过升级」

装不上是宿主版本的问题，不是插件本身的问题。**升级 DSH 后不需要手动清什么**：检查时会读取当前运行的宿主版本，与当初拒绝它的版本比对，一旦不一致就重新尝试安装。插件自己发布新版本时同样会自动重试。

### 交给 DeepSeek 处理，结果会同步回来

插件的「代处理」和插件源的「代处理」都是复制一段指令到新对话，由 DeepSeek 真正执行 `pnpm add` 之类的操作。那些操作发生在面板之外，所以：

- 面板打开时会检查报告的年龄，**超过 5 分钟就静默重新检查一次**，于是你看到的总是处理之后的状态
- 想立刻看到结果，点「立即检查」即可
- 指令末尾已经写明这一点，AI 处理完也会提醒你回来看

---

## 界面速览

| 区域 | 内容 |
|---|---|
| 顶部 | 上次检查时间（含触发来源）、「立即检查」 |
| 后台自检 | 三个滑动开关（按间隔自动检查 / 启动时检查一次 / 发现新版本自动安装），**检查间隔在卡片标题右侧选择**，改动即时生效并保存 |
| 问题区 | 红色问题 / 黄色提示，逐条给阶段、对象、原因、诊断与修复按钮；每条可「忽略」，卡片头可「全部忽略」 |
| 插件表 | 按来源分组的列表，标题栏可选「排序」「每页条数」与「多选卸载」，每行带状态、来源、版本与操作按钮（含两步确认的「卸载」） |
| 同步 | 「同步码 / 账号快照」两个页签 |
| 插件源 | 每个索引是否可用、条目数、更新时间；可就地「重试源」「代处理」「移除」，也可新增源 |

按钮按语义配色：升级为蓝色实心、修复与装依赖为黄色、导出为绿色、仓库与源为中性色。开关的开启态是压暗过的品牌色，深色主题下不会刺眼但依然一眼可辨。

---

## 设置项

在面板「后台自检」里改，保存到 profile 目录的 `dsh-updater.settings.json`，宿主会立即重排定时器，不需要重启。

| 项 | 说明 | 默认 |
|---|---|---|
| 按间隔自动检查 | 关掉后只有打开面板或手动点才检查 | 开 |
| 检查间隔 | 15 / 30 / 60 / 120 / 240 / 480 / 720 分钟（在卡片标题右侧选） | 60 分钟 |
| 启动时检查一次 | DSH 启动约 8 秒后跑一轮 | 开 |
| 发现新版本自动安装 | 关掉则只查询、不安装 | 开 |
| 已忽略的问题 | 面板底部可一键恢复；存在 `settings.ignored` 里 | 空 |

配置文件：`<profile>/dsh-updater.settings.json`（`autoCheck` / `autoUpdate` / `checkOnStartup` / `intervalMinutes` / `ignored`）。

---

## 隐私与安全

- **每个接口都要求 DSH 的浏览器会话**：通过 `ctx.connection.admit` 校验签名 cookie、Host 与 Origin，未登录请求返回 `401`，跨站或被 DNS rebinding 的 Host 返回 `403`，不做「只查回环地址」的放行
- **没有回环兜底**：回环地址只证明请求来自本机，而 rebinding 页面、本机恶意进程、跨站请求同样来自本机，所以当前 profile 若没有 `connection` 服务，接口一律返回 `503`，不提供任何未认证的通道
- 只访问 npm registry 与你配置的插件源索引，没有任何统计上报
- **打开目录只允许三处**：当前 profile、DSH home、以及本机 `file:` 安装的插件目录；网络共享路径（`\\host\share`）一律拒绝，避免把本机凭据交给远程主机
- 同步码只在你自己的设备之间传递，**不经过任何服务器**
- 账号快照写在本机 profile 目录，不上传

---

## 兼容性

- **DSH**：`>=0.2.2-rc.1 <0.4.0-0 || >=0.3.0-rc.1 <0.4.0-0`（同一条范围写在 `engines.dsh` 与 `dsh.engines.dsh`，并保留 `dsh.compatibility.dsh`）
- **平台**：桌面端（Windows / macOS / Linux）与 Web 界面（`dsh.compatibility.profiles = ["desktop","web"]`）

---

## 已知限制

说清楚比藏起来好：

- **npm 别名安装**现在也能自动升级（按真实包名查版本，按 `别名@npm:真实包@版本` 安装）
- **本地安装**（`file:` / `link:`）只要 `package.json` 指向 GitHub 仓库且仓库有 Release，就能追踪 release tag 并下载发布的 `.tgz` 升级；没有 Release 的仍然标「本地安装，无源可拉取」
- **GitHub 匿名 API 限流**（每小时 60 次）：配额用完后改从 GitHub 发布页读取 tag 和资产（不占 API 配额）；连发布页也拿不到时才标「GitHub 查询被限流，稍后自动重试」，并在配额窗口重开后自动再查一次
- **官方自带的 bundle**（`@deepseek-ai/*` 等）不出现在列表里——它们随 DSH 安装发布，不归更新器管
- **普通库依赖**不能作为插件安装，只给可复制的命令
- **账号快照不是云同步**：DSH 不提供云端配置存储，快照只在本机；跨设备要么用同步码，要么把它放进同步盘
- 更新器**不会操作自身**（不自动替换），但会检查自己的新版并提示；要更新它：npm 安装用 `dsh plugin add dsh-panel-updater@latest`，开发模式在仓库里 `git pull` 后重启

---

## English

A sidebar updater for DeepSeek Harness. It reads every plugin in your profile, compares versions against npm and your configured plugin indexes, installs newer versions silently, and checks two things most tools ignore: **peer dependencies** (required vs optional) and **extension load state**. Problems you care about name the stage, the target and the raw diagnostic, with a one-click repair next to each; problems you do not care about can be dismissed and restored at will. The list sorts by name or install time, pages 10/20/30 rows, uninstalls one plugin alone or several at once behind a two-step confirmation, an unreachable plugin source offers a ready-made diagnosis prompt, and the whole setup travels to another device as a single sync code.

Colours follow the theme rather than fighting it: surfaces, text, borders and the accent all come from the theme's own tokens, with a fallback for each, and the light/dark fallback is picked at runtime from the theme's body-text luminance. Status colours are deliberately **not** themeable — an error is red and a warning is orange in every theme.

Every route is admitted through the Host's browser session (`ctx.connection.admit`): an unauthenticated request gets `401`, a cross-site or rebinding Host gets `403`.

```powershell
dsh plugin add dsh-panel-updater
```

Requires DSH `>=0.2.2-rc.1 <0.4.0-0 || >=0.3.0-rc.1 <0.4.0-0`, desktop and web.

---

## 许可证

[MIT](./LICENSE)
