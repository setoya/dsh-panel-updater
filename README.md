# 更新器 · dsh-panel-updater

> DeepSeek Harness 的左侧栏更新器：一次点击，看清每个插件的版本、依赖与扩展状态。

[![npm](https://img.shields.io/npm/v/dsh-panel-updater?color=2563eb&logo=npm)](https://www.npmjs.com/package/dsh-panel-updater)
[![license](https://img.shields.io/badge/license-MIT-green)](./LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.1-7c3aed)](https://github.com/deepseek-ai)
[![开放插件市场](https://img.shields.io/endpoint?url=https%3A%2F%2Fdshopen.org%2Fbadge%2Fdsh-panel-updater.json)](https://dshopen.org/zh/plugins/dsh-panel-updater/)

装到十几个插件之后，麻烦的其实只有三件事：**谁该更新**、**为什么不工作了**、**换台电脑怎么搬过去**。更新器把这三件事收进一个面板。

> This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.

---

## 1.1.3 主要变化

- **暂缓单个版本**：待升级的插件可在详情里点「忽略此版本」，只跳过这一个版本，以后发布更新的版本仍会提示。顶部新增「已忽略」分类；被暂缓的版本不会被自动安装，想升级时点「恢复此版本」即可
- **回滚由本面板完成的更新**：普通 registry 安装和 npm 别名安装更新后，详情里会出现「回滚到旧版本」，同样需要二次确认；回滚后会自动暂缓刚退回的新版本，避免自动更新马上又装回来。更新记录只保存在本机
- **操作区更清晰**：每行的「卸载」恢复为常显的独立红色按钮，第一次点变成红底白字「确认」，第二次才执行；确认期间同一行的升级 / 修复暂时让位，避免误点。批量卸载仍是顶部单独的模式
- **宽屏排版收紧**：≥1312px 时名称、扩展健康、版本、状态、升级 / 修复、卸载收在同一行；长包名完整显示，常见预发布版本（如 `5.44.0-rc.1`）也放得下，只有异常长的版本号才用省略号兜底。761–1311px 自动改为两行条目，更窄时再分行
- **刷新更可靠**：卸载与回滚也会推进安装序号；落盘的更新、安装、回滚或卸载结束后，页面只自动重载一次，修复扩展仍然只局部刷新
- 保留 1.1.2 的界面与功能：可点击状态筛选、按语义着色的按钮、「同步与自检」浮层、同步码自动复制并掩码显示、多地址与七个社区预设的插件源管理、云端 / 本地安装位置入口，以及透明底循环箭头图标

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

- **按来源分组**：云端安装 / 本地链接。更新器自己也在本地列表里，但明确标注「不自动更新自身」
- **组内按"需要你处理"排序**：扩展加载失败 → 有可升级版本 → 缺依赖（必需或可选）→ npm 别名查不到版本（需手动升级）→ 其余安静的排后面
- 每行一屏读完：名称与来源标签、扩展健康、版本（可升级时显示 `旧 → 新`）、状态、主操作。宽屏（≥1312px）保持六列对齐；中等宽度（761–1311px）每个插件排成两行，健康、版本和尾部说明收在第二行；≤760px 才改为更紧凑的窄屏排版。只有确实放不下的超长名称或版本才以省略号收尾，相邻列不会重叠
- 顶部状态标签可以直接点：**全部 / 可更新 / 有问题 / 未核对 / 已是最新**，点哪个就只列哪一类，其他分组自动收起
- **点插件行或行尾的箭头**展开详情：简介、依赖完整性、DSH 要求、可用的仓库 / 源 / 本地目录入口、修复步骤与诊断都在这里，不再把每行塞满一排按钮。无论插件来自 npm、Git 还是本地目录，详情里的「本地」都会打开它实际的本机安装位置；本地 `.tgz` 则在资源管理器中定位到该文件

### 更新，但不要打扰你

- **打开面板不会触发一轮完整检查**——先读上一次的结果，秒开不卡；只有报告超过 5 分钟才会静默重查一次
- 开启「按间隔自动检查」后，后台按你设定的间隔静默进行；再开启「发现新版本自动安装」时，发现可升级版本会直接装
- 想手动时：单条「升级」，或标题栏「一键升级（N）」，逐条执行并给出结果；升级成功的行会立刻显示新版本，不用等下一次检查
- **这个版本先不升，以后的新版本照常提示**：展开待升级的插件，点「忽略此版本」即可暂缓这一个版本。它会以「已忽略」状态留在列表和「已忽略」分类里，不自动安装，也不影响同一插件的后续版本；点「恢复此版本」立即解除暂缓
- **升级不满意可以回滚**：由本面板成功更新的普通 registry 安装或 npm 别名安装，在详情中显示「回滚到旧版本」，再点一次确认才执行。回滚后会把刚退掉的新版本记入暂缓列表，自动更新不会立刻把它装回来；以后想再升，点「恢复此版本」即可
- **更新完成后自动刷新页面**：面板等到升级落盘、批量任务结束且没有别的操作在跑，再用一次受保护的页面重载加载新前端；不会在升级请求还没返回时抢跑，也不会因为刷新而重复提交升级。安装或卸载改变了包列表时同样刷新一次；仅修复扩展不刷新
- **已经是最新时按钮是灰的**，不给你点没用的按钮
- **本地安装也能追踪**：`file:` / `link:` 安装的插件，只要它的 `package.json` 指向 GitHub 仓库且该仓库发布了 Release，更新器就会查询最新的 release tag 并下载发布的 `.tgz` 来升级
- **npm 别名也能自动升级**：`name: npm:@scope/real-package` 这种安装，查询和安装都按真实包名走，不再卡在「需手动升级」
- **更新器会检查自己的新版**（npm 上的 `dsh-panel-updater`），但**永远不会自动替换自身**——那会让面板当场消失。想升级它自己：通过 npm 重装，或（开发模式）在仓库里 `git pull` 后重启

### 依赖与扩展，真的会查，也能真的修

- 读每个包自己声明的 `peerDependencies`，并区分**必需**与**可选**：可选依赖缺失只提示「只影响对应附加功能」，不会误报成故障
- 扩展状态读 Loader 真实的 fiber 结果。失败的插件展开后直接给出可执行的修复步骤：只重新挂载那个没有加载成功的扩展（先停用、再启用并核对加载状态），不重装整个插件，也不清空它的数据；完成后展示处理结果
- 缺依赖时展开行内说明：**依赖和插件是什么关系、为什么缺、影响范围**，并给出可复制的命令
- 只有插件市场里确实存在对应包时才出现「安装缺失依赖」按钮——普通库不会假装能装

### 把整套配置搬到另一台设备

- **同步码自动复制**：生成一段 `DSHU1-…` 后直接写入系统剪贴板，带到另一台设备粘贴即可。界面上只显示 `DSHU1-…` 加掩码、字符数和复制状态，**不再把一大串码铺在屏幕上**；需要时仍可点「再次复制」。带勾选列表（全选 / 单选 / 取消 → 确认安装），不需要账号、网盘或文件
- **平台过滤**：码里带每个插件的平台声明，手机端导入时桌面专属插件会被禁用勾选并标注原因，不会硬装
- **本地安装也能搬**：`file:` / `link:` 装的插件会解析出真正的远程源（插件市场条目或仓库地址），新设备据此重新安装；实在没有远程源的才标「需手动拷贝」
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
- 所有行共用同一套排版规则：宽屏下名称、扩展健康、版本、状态、操作始终在同一条竖线上；中等宽度改为规则的两行条目，窄屏再多分一行。各列带宽高余量，常见的 scoped 长包名与预发布版本不会截断或压到相邻列

### 后台自检与同步：收进一个按钮

- 顶部的 **「同步与自检」** 一个按钮打开侧边浮层，里面同时保留后台自检开关、检查间隔、启动时检查、发现新版本自动安装，以及同步码 / 账号快照
- 每项改动即时保存，不需要再点保存按钮。宿主按新设置**立即重排定时器**：关闭间隔自检会取消下一次定时；重新开启会从现在起按新间隔排期；报告里带有下次计划时间供诊断
- 后台一轮检查无论成功、失败都在结束时重新排下一轮，不会因为一次异常就永久停止；旧定时器被清理，不会重复叠加
- 同步码的自动复制、掩码显示、导入预览、账号快照的保存与按需选择都保留；面板只换了更清楚的收纳方式

### 卸载

- **独立卸载**：每行操作位都有红色描边的「卸载」，和该行的「升级」「修复」并排但互不混用。第一次点只会把按钮变成红底白字的「确认」，同一行的升级 / 修复先暂时隐藏，再点一次才真正执行；约 5 秒不操作自动恢复，不会误触
- **批量卸载另有一个入口**：顶部与「一键升级」同高的红底白字「卸载」按钮，点一下进入多选模式，按钮显示「退出」，行内卸载/升级暂时收起，一键升级也会禁用，避免一边选卸载一边误点升级
- 多选模式的浮出操作条显示已选数量，支持全选 / 取消全选；红色 **「卸载所选 (N)」同样需要二次确认**，避免手滑
- 卸载是串行执行的（宿主对安装类操作加锁）。单个卸载成功后只收起那一行；批量卸载会清空选择、退出模式。因为包列表变了，面板会等落盘后自动刷新一次加载最新状态
- **更新器不会卸载自己**：那一行不显示卸载按钮，批量模式也没有可用的勾选框，接口层会直接拒绝——否则面板会当场消失且没有入口再装回来

### 插件源：加入、移除、预设

- 顶部 **「插件源」** 打开管理浮层：列出每个已配置源是否可读、条目数、读取时间、是否沿用缓存；异常源可以单独重试、复制诊断信息，也可以移除（移除同样要二次确认）
- **多种添加方式**：标准 `https://…/index.json` 地址；GitHub 仓库地址 `https://github.com/owner/repo`；`owner/repo` 简写；带分支或子目录的 `https://github.com/owner/repo/tree/<branch>/<path>`；只写域名时自动补全 `https://`
- 可以**一次粘贴多个地址**（换行或空格分隔），也可直接点预设卡片逐家加入，或「加入全部未添加」
- 内置的社区预设覆盖已实测可读的 format=1 索引：dshopen 开放市场、DSH.SO 认证市场与精选榜、dsh.market、Awesome DSH Plugin 主站与 jsDelivr 镜像、DSH Find。是否包含某个具体插件取决于该目录自己；全量索引较大，首次读取会慢一点
- 同一索引重复添加会自动去重；写入由插件市场校验并保存，失败时保留原配置并在面板显示错误。加完后面板会重读源列表；无法访问或非 `format=1` 的索引只会标记为读取失败，不影响其他源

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
| 顶部 | 更新器标题与说明、上次检查时间、「同步与自检」「插件源」「立即检查」 |
| 状态标签 | 可点击的分类筛选与数量；右边的排序、每页条数、一键升级、红底白字的「卸载」 |
| 插件表 | 云端 / 本地两组，每行显示扩展健康、版本、状态和主操作；点行展开详情、修复步骤与诊断 |
| 同步与自检 | 一个浮层：「后台自检」开关组 + 「同步码 / 账号快照」页签 |
| 插件源 | 一个浮层：已配置源列表、多地址输入框、七张社区预设卡片 |
| 问题区与忽略 | 仍保留在列表上方；红色问题 / 黄色提示逐条给阶段、对象、原因与诊断，可忽略或全部忽略 |

按钮按语义配色：升级与生成同步码为品牌强调色、修复与装依赖为琥珀色、卸载为红色语义、仓库与源为中性色。面板同时适配宿主深色与浅色主题，状态色保持红 / 黄 / 绿的固定语义。

---

## 设置项

在顶部「同步与自检」浮层里改，保存到 profile 目录的 `dsh-updater.settings.json`，宿主会立即重排定时器，不需要重启。

| 项 | 说明 | 默认 |
|---|---|---|
| 按间隔自动检查 | 关掉后只有打开面板或手动点才检查 | 开 |
| 检查间隔 | 15 / 30 / 60 / 120 / 240 / 480 / 720 分钟 | 120 分钟 |
| 启动时检查一次 | 启用间隔自检时，DSH 启动约 8 秒后先核对一轮 | 开 |
| 发现新版本自动安装 | 关掉则只查询、不安装 | 开 |
| 已忽略的问题 | 面板底部可一键恢复；存在 `settings.ignored` 里 | 空 |
| 暂缓的插件版本 | 只拦住指定的 `插件名@版本`；可在该插件详情里随时恢复；存在 `settings.ignoredVersions` 里 | 空 |

配置文件：`<profile>/dsh-updater.settings.json`（`autoCheck` / `autoUpdate` / `checkOnStartup` / `intervalMinutes` / `ignored` / `ignoredVersions`）。

---

## 隐私与安全

- **每个接口都要求 DSH 的浏览器会话**：通过 `ctx.connection.admit` 校验签名 cookie、Host 与 Origin，未登录请求返回 `401`，跨站或被 DNS rebinding 的 Host 返回 `403`，不做「只查回环地址」的放行
- **没有回环兜底**：回环地址只证明请求来自本机，而 rebinding 页面、本机恶意进程、跨站请求同样来自本机，所以当前 profile 若没有 `connection` 服务，接口一律返回 `503`，不提供任何未认证的通道
- 只访问 npm registry、GitHub（查询 Release 并下载可信发布资产）与你配置的插件源索引，没有任何统计上报
- **打开目录只允许三处**：当前 profile（含云端安装的 `node_modules` 目录）、DSH home、以及本机 `file:` / `link:` 安装的位置；所有路径都要先通过目录白名单校验，网络共享路径（`\\host\share`）一律拒绝，避免把本机凭据交给远程主机
- 同步码只在你自己的设备之间传递，**不经过任何服务器**
- 账号快照写在本机 DSH home 的更新器同步目录，不上传
- 更新与回滚记录写在本机 `<profile>/dsh-updater-history.json`，只含插件名、版本、时间、更新类型与落盘结果，不含下载地址、凭据或账号信息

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
- **回滚有边界**：只支持由本面板更新且当前仍停在新版本的普通 registry 与 npm 别名安装；来源已经变化时不提供回滚。GitHub Release 资产升级只记审计记录，不保留旧 tarball，所以不能自动回退；安装 / 卸载本身也不是版本回滚
- 更新器**不会操作自身**（不自动替换），但会检查自己的新版并提示；要更新它：npm 安装用 `dsh plugin add dsh-panel-updater@latest`，开发模式在仓库里 `git pull` 后重启

---

## English

A sidebar updater for DeepSeek Harness. It reads every plugin in your profile, compares versions against npm and your configured plugin indexes, installs newer versions silently, and checks two things most tools ignore: **peer dependencies** (required vs optional) and **extension load state**. Problems you care about name the stage, the target and the raw diagnostic, with a one-click repair next to each; problems you do not care about can be dismissed and restored at will. Version 1.1.3 adds per-version holds with an Ignored filter, two-step rollback for registry and npm-alias updates made by the panel (with the rejected version held so automatic updates do not immediately reinstall it), an always-visible two-step uninstall button that yields the action slot while armed, and a wider single-line table plus a two-line medium-width layout. Version 1.1.2 rebuilt the panel around readable rows with clickable status filters and colour-coded actions, folded background checks and sync into one sheet, added multi-address and preset source management, refreshes the page after changes, and keeps full sync codes off screen after copying them to the clipboard. The list sorts by name or install time, pages 10/20/30 rows, uninstalls one plugin alone or several at once behind a two-step confirmation, and an unreachable plugin source offers a ready-made diagnosis prompt.

Colours follow the theme rather than fighting it: surfaces, text, borders and the accent all come from the theme's own tokens, with a fallback for each, and the light/dark fallback is picked at runtime from the theme's body-text luminance. Status colours are deliberately **not** themeable — an error is red and a warning is orange in every theme.

Every route is admitted through the Host's browser session (`ctx.connection.admit`): an unauthenticated request gets `401`, a cross-site or rebinding Host gets `403`.

```powershell
dsh plugin add dsh-panel-updater
```

Requires DSH `>=0.2.2-rc.1 <0.4.0-0 || >=0.3.0-rc.1 <0.4.0-0`, desktop and web.

---

## 许可证

[MIT](./LICENSE)
