> 友情链接：[LINUX DO](https://linux.do/) · 本项目认可并链接 LINUX DO 社区。

<div align="center">
  <img src="https://raw.githubusercontent.com/setoya/dsh-panel-updater/v1.2.6/docs/assets/readme-banner.svg" width="920" alt="dsh-panel-updater — 该更新的更新，该保留的保留。">
  <h1>dsh-panel-updater</h1>
  <p><strong>DeepSeek Harness 的侧栏更新器：看清版本、依赖和扩展；每一次操作，都留下可验证的退路。</strong></p>
  <p>
    <a href="https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/README.md"><strong>简体中文</strong></a> · <a href="https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/README.en.md">English</a>
  </p>
  <p>
    <a href="https://www.npmjs.com/package/dsh-panel-updater"><img src="https://img.shields.io/npm/v/dsh-panel-updater?style=flat-square&logo=npm&color=2563eb" alt="npm 版本"></a>
    <a href="https://github.com/setoya/dsh-panel-updater/releases/latest"><img src="https://img.shields.io/github/v/release/setoya/dsh-panel-updater?style=flat-square&label=release&color=8b5cf6" alt="GitHub Release"></a>
    <a href="https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/LICENSE"><img src="https://img.shields.io/badge/license-MITNC--1.0-red?style=flat-square" alt="MIT + NO CLAUDE License"></a>
    <a href="https://github.com/setoya/dsh-panel-updater"><img src="https://img.shields.io/github/stars/setoya/dsh-panel-updater?style=flat-square&logo=github&label=stars&color=7c3aed" alt="GitHub 星标"></a>
    <a href="https://dshopen.org/zh/plugins/dsh-panel-updater/"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fdshopen.polang.workers.dev%2Fbadge%2Fdsh-panel-updater.json&amp;style=flat-square" alt="开放插件市场"></a>
  </p>
</div>

`dsh-panel-updater` 是 DeepSeek Harness 的插件管理面板。它把插件版本、依赖完整性和扩展加载状态放在同一个地方：能更新、能查明为什么没加载、能修复，也能在变更前后保存并校验本地恢复点。

装到十几个插件之后，麻烦的其实只有三件事：**谁该更新、为什么不工作了、出问题怎么退回去**。更新器围绕这三件事工作，同时提供插件源管理、跨设备迁移和可选择的自动更新。

> 本文介绍插件当前的安装、功能和边界。各版本的具体变化、修复与升级提醒记录在 [GitHub Releases](https://github.com/setoya/dsh-panel-updater/releases)；界面展示见[预览图库](https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/docs/PREVIEWS.md)。

---

## 核心能力

### 一眼看清每个插件

- **按来源分组**：云端安装与本地链接分开显示。更新器自己也在列表里，npm 安装时可以从面板更新；本地目录、链接、Git 与 `.tgz` 源码安装只展示状态，不会被覆盖源码。
- **把需要处理的排前面**：扩展加载失败、有可升级版本、缺少依赖、无法自动解析的 npm 别名会优先显示，其余插件安静排在后面。
- **四列只读列表**：名称与来源、扩展健康、版本、状态。宽面板四列对齐；窄面板自动折成两行，仍保留版本和状态。
- **状态筛选**：全部、可更新、有问题、未核对、已忽略、已是最新。数量为零的辅助分类自动隐藏；无法自动核对来源的插件可在详情里忽略该次提示，忽略后收入「已忽略」筛选，不影响新的可更新版本，并可随时恢复核对。
- **详情就地展开**：点任意行、插件名或箭头，查看简介、依赖、DSH 要求、诊断与逐插件操作。列表不设单独的操作列，也不在每行重复摆按钮。
- **排序与分页**：按默认优先级、名称、安装时间排序；每页 10 / 20 / 30 条；页脚显示当前进程实际加载的更新器版本。

### 更新、暂缓与回滚

- **自动检查，也可随时手动**：打开面板先显示已保存的报告，不阻塞界面；开启“按间隔自动检查”时由后台定时器负责，打开面板只读取结果；关闭定时检查时，报告超过五分钟才会在打开面板时静默复查。可以按间隔后台检查、启动时检查，并选择是否自动安装。每项设置立即保存并重排定时器，不会叠加任务。
- **普通更新**：在详情里点「升级到此版本」，或点标题栏「一键升级（N）」批量处理。npm registry、npm 别名、受支持的 npm registry 归档（官方 npm / npmmirror 的 `.tgz`）以及 GitHub Release 归档来源可被追踪。
- **批量有进度，也能停**：批量运行时显示已完成数量、当前插件和「停止后续」。已经开始的包操作与失败恢复会完整结束，随后不再启动下一项；剩余插件保留待升级状态。
- **只暂缓一个版本**：点「忽略此版本」只跳过该插件当前的候选版本，以后发布的新版本仍会提示；随时可以从详情点「恢复 <版本号>」。
- **回滚到任意更早的已发布版本**：普通 npm registry、npm 别名和受支持的 npm registry 归档安装可在详情打开历史版本列表，搜索并选择目标版本，确认后由 DSH 校验和安装。只列出可作为 DSH 插件包的版本；回滚失败会尝试恢复，成功后暂缓刚退出的版本，避免立即被自动更新装回来。
- **失败如实显示**：错误说明阶段、对象和原因；失败行保留当前可用版本与重试入口，不会伪装成「已是最新」。

### 先留退路：校验型本地恢复点

- **何时保存**：对普通 npm registry、npm 别名、受支持的 npm registry 归档和 GitHub Release 归档安装，更新或回滚前自动保存恢复点；也可以在详情里手动「保存恢复点」。每个插件最多保留 8 份，受文件数、单包大小和总大小上限约束。
- **里面有什么**：已安装插件的文件、逐文件 SHA-256 清单、版本与来源元数据，以及该次包操作涉及的 profile 声明文件。来源地址里的凭据会被移除。
- **怎么查看和还原**：状态下方直接提示可用恢复点数量；展开后查看来源版本、目标版本、文件数、大小、时间和状态。可「还原到此版本」「再次还原」或只删除那份备份；已经成功恢复过的点会保留。
- **还原本身也留后路**：还原前先备份当前版本，再重新校验所选恢复点的文件哈希，随后经 DSH 安装并核对磁盘版本。还原失败也会尝试回到操作前的状态。
- **失败自动兜底**：单次升级、自动更新、批量升级或回滚失败时，先尝试用刚保存的恢复点还原；批量中各项独立恢复，不阻断其余项目。包管理器恢复失败时才尝试用校验通过的本地文件兜底，并在必要时明确提示重启。损坏、正在使用或等候恢复的备份不会被悄悄删除。
- **边界**：恢复点只保存在本机，不是整个 profile 或外部数据的事务快照；不包含会话、凭据、用户文档或任意插件运行数据。文件兜底若恢复配置声明，可能覆盖同一时刻对同一批声明文件的其它改动。本地目录、链接源码、Git、非 npm registry 归档的普通 URL 安装和更新器自身不会生成本地恢复点。

### 更新器也能安全更新自己

npm 安装的更新器会出现自己的升级提示。展开自己的行点「更新并重载」，或交给后台自动安装；DSH 替换包后热重载面板，不需要手工重装或 `git pull`。

自更新有一次性的版本交接记录：新实例接管后确认「已更新并载入新版本」。若安装失败、宿主未能激活或两阶段间中断，旧进程保持可用，问题区给出原因与「重试更新」，不会对同一个失败版本后台紧循环重装。

顶部「一键升级」只批量处理其它插件，不把正在运行的更新器自己夹进批处理。更新器自身可以暂缓或恢复某个新版本，但只支持向前更新，不提供自身回滚、卸载或删除权限；本地、链接、Git 与不受支持的自更新归档安装始终只检查，不覆盖。

### 依赖与扩展：检查，也能修

- 区分 **必需的 peer dependencies** 与 **可选的 peer dependencies**。缺可选依赖只说明会限制哪些附加功能，不误报成插件损坏。
- 扩展健康来自 Loader 真实的 fiber 加载结果；已安装但未启用的插件会标为“未启用”，不会被误报为加载中。每个插件行最右侧都有独立的胶囊「开关」，可直接启用或关闭整个插件；关闭后即刻更新状态，重载需要 DSH 重启时也会明确提示。在桌面端，所有要求重启 DSH 才生效的提示旁都提供「重启 DSH」按钮，点击后由本地助手延迟关闭并重新启动应用；普通浏览器宿主没有该能力时不会显示按钮。失败的插件会展开具体修复步骤：只重新挂载未加载的扩展，重新核对状态，不重装整个插件，也不清空数据。
- **不把未确认当成功**：宿主超时、取消或结果不明但目标版本已经完整安装时，行状态显示“未确认”，提供“重新检查”和可用的“回滚旧版”，不会自动把已完成安装回退。安装目录缺文件或入口时显示“安装不完整”，提供同版本“重新安装”、回滚与重新检查；重新安装走真实包安装，普通修复仍只重新挂载扩展。
- 缺必需依赖时解释依赖关系、缺失原因与影响，并给出可复制的处理方式。只有插件市场确实提供对应 DSH 包时才出现「安装缺失依赖」，普通库不会冒充可安装插件。

### 插件源、问题诊断与跨设备迁移

- **插件源**：管理多个 npm 之外的目录索引，查看是否可读、条目数、读取时间与是否使用缓存。支持完整 `index.json` 地址、GitHub 仓库 / `owner/repo`、分支子目录与多地址粘贴；内置 dshopen、DSH.SO 认证与精选、dsh.market、Awesome DSH Plugin 主站与 jsDelivr 镜像、DSH Find 等实测 `format=1` 预设。自动去重，单个源失败不影响其它源。
- **问题可操作**：红点表示阻断问题，黄点表示提示；每条错误可展开原始诊断，按情况重试、重试源、修复或忽略。临时断线的索引会沿用上次成功数据并标明时间；忽略的问题保存在设置里，可随时在底部恢复显示。
- **交给 DeepSeek**：需要外部执行的诊断可复制成新对话指令；关闭“按间隔自动检查”时，面板重新打开且报告超过五分钟会自动静默复查，让面板状态与外部操作对齐。
- **同步码**：生成 `DSHU1-…` 后直接复制到剪贴板，界面只显示掩码和长度。在另一台设备粘贴后预览并勾选要安装的插件；码记录平台声明，跨平台不兼容的插件会被标注。码只在设备间传递，不经过服务器。
- **账号快照**：可选的本机 JSON 快照，可放进你自己的同步盘。DSH 没有内置云端配置存储，更新器不会声称已经云同步。
- **本地安装可迁移**：`file:` / `link:` 插件会尝试从市场条目或 `package.json` 仓库地址解析远程来源，供新设备重新安装；确实找不到远程来源时才要求手动拷贝。

### 界面与主题

面板适配 DSH 的桌面与 Web 界面，默认跟随宿主配色：背景、文本、边框和强调色优先取当前主题 token，主题缺少时使用按明暗计算的兜底。**红 / 橙 / 绿只表达错误、警告、成功等固定状态语义**，不会被主题改成不可辨认的颜色。

宽面板的列表保持四列数据并在最右侧提供独立的开关列，窄面板会把开关与状态一起紧凑重排；同步码、插件源和后台自检收进两个按钮打开的浮层。卸载统一从标题栏红色「卸载」进入多选模式，需再次确认才执行；更新器不会卸载自己。

![恢复点面板：列表提示可回滚版本与恢复点数量，展开后可还原或删除](https://raw.githubusercontent.com/setoya/dsh-panel-updater/v1.2.6/docs/previews/v1.2.0-restore-points.png)

*界面示意使用只读夹具和虚构数据，不代表当前机器的安装或运行状态。更多状态见[预览图库](https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/docs/PREVIEWS.md)。*

---

## 安装

```powershell
dsh plugin add dsh-panel-updater
```

也可以在 DSH 的「插件」页搜索 `dsh-panel-updater`，或从 [npm](https://www.npmjs.com/package/dsh-panel-updater) / [GitHub Releases](https://github.com/setoya/dsh-panel-updater/releases) 获取。装好后左侧栏出现循环箭头图标，点开即进入面板。

**环境要求**

- DSH：`>=0.2.2-rc.1 <0.4.0-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-rc.1`。
- Profile：`desktop` 与 `web`；运行时 Node.js 20+。
- 不依赖第三方运行时包；前端随插件发布，不需要单独构建。

**DSH 0.4 与未来版本**

- 从 DSH 0.4 起不再设置人工的“未来版本上限”。更新器启动时会实际探测宿主 `pluginManager`、`pluginMarket` 与版本来源，报告真实宿主版本与已发现的能力；不猜测接口一定存在。
- 若新版 DSH 暂时缺少 `updateBundle`、`installBundle`、`removeBundle` 或重新挂载接口，面板仍可查看、筛选和检查版本，但对应写操作会停用并在问题区说明缺少哪个接口，服务器端也会拒绝调用，不会尝试后留下半更新状态。
- 0.3 的 HTTP 准入继续使用 `connection.admit`；认证服务键优先使用 0.4 的 `connection:authentication`，旧版则回退 `connection.authentication`。这不是绕过宿主认证，所有管理路由仍由宿主判定请求。

---

## 设置速览

以下选项可从顶部的「同步与自检」浮层修改，保存到 `<profile>/dsh-updater.settings.json`。

| 设置项 | 行为 | 默认 |
|---|---|---|
| 按间隔自动检查 | 关闭后，打开面板仅在报告超过五分钟时查询，也可随时点「立即检查」 | 开 |
| 检查间隔 | 15 / 30 / 60 / 120 / 240 / 480 / 720 分钟 | 120 分钟 |
| 启动时检查一次 | 启用自动检查时，DSH 启动约 8 秒后在后台核对 | 开 |
| 发现新版本自动安装 | 开启后安装可升级项；本地与 Git 源码始终不覆盖 | 开 |
| 已忽略问题 | 保存在 `ignored`；可从面板底部恢复显示 | 空 |
| 已忽略插件版本 | 保存在 `ignoredVersions`，只拦住指定的 `插件名@版本` | 空 |
| 已忽略未核对提示 | 保存在 `ignoredChecks`，只收起 `插件名@当前版本` 的未知来源提示；不隐藏可更新版本 | 空 |

---

## 隐私、安全与边界

- **接口要求宿主认证**：所有路由经 `ctx.connection.admit` 校验 DSH 浏览器会话以及 cookie、Host、Origin。未认证请求返回 `401`，跨站或 DNS rebinding 的 Host 返回 `403`；当前 profile 没有认证服务时返回 `503`，没有「只认回环地址」的退路。
- **外部网络范围有限**：只访问 npm、GitHub（查询 Release 与下载发布归档）以及你主动配置的插件源；没有遥测或统计上报。
- **本机路径按真实路径校验**：「本地」入口只允许当前 profile、DSH home 和实际的本地 `file:` / `link:` 目录；校验前先解析符号链接与目录联接，拒绝网络共享路径，避免通过链接跳出白名单。
- **安装来源只接受受支持的形式**：安装 spec 只接受受支持的 registry、npm 别名、Git（https/ssh）与 HTTPS 归档；拒绝本地路径、URL 用户信息、危险协议以及凭据型 query/fragment。同步码导入只保留通过校验的来源，账号快照导出与预览不包含凭据。
- **状态文件原子写入**：设置、更新历史、自更新交接与账号快照都先写临时文件，再原子替换；历史、自更新交接和账号快照会保留上一份可读的 `.bak`，主文件损坏时可回退到最近一份可读备份（设置文件没有备份回退）。
- **请求与下载有上限**：更新器 API 的请求体上限为 512 KiB；GitHub Release 归档只从 GitHub 的 HTTPS 主机下载，最多跟随 5 次重定向，并对声明大小与实际读取字节数执行 80 MiB 上限检查。
- **历史与恢复点留在本机**：
  - `<profile>/dsh-updater-history.json` 保存插件名、来源、操作版本、时间、类型与结果，不存下载地址或凭据。
  - `<profile>/dsh-updater-checkpoints/` 保存受校验的本地恢复点。默认每个插件最多 8 份、单包 256 MiB、合计 512 MiB、单包文件枚举上限 30,000；不上传，也**不备份**会话、凭据、用户文档或任意插件运行数据。恢复前按清单校验插件包与声明文件的摘要；清理时跳过标记为 `needs-recovery` 的旧点和本次目标，空间不足时拒绝新建恢复点，不删除已有目标。
  - `<profile>/dsh-updater-self-update.json` 保存一次性自更新交接的版本、阶段与结果，不存下载地址、token 或路径；更新器不为自身写回滚历史。
- **取消与并发语义**：宿主返回 `cancelled` 时按失败回滚，不写入成功历史；并发检查会在当前操作结束后排队执行一次新的检查，`retry-sources` 与检查、变更操作串行执行。
- **回滚不是重装任何来源的万能按钮**：任意旧版回滚仅适用于普通 npm registry、npm 别名和受支持的 npm registry 归档（GitHub Release `.tgz`、目录、Git 及无法识别的归档安装没有 npm 历史）。安装或卸载本身不算回滚；改变安装来源后不沿用旧来源的更新记录。
- **部分能力依赖外部服务**：GitHub 匿名 API 有频率限制，达到后改读公开 Releases 页面；两者都失败会说明限流并稍后再试。插件源是否可读、是否包含某个插件由该目录决定，缓存只用于临时容错。
- **账号快照不是云服务**：快照在本机，跨设备请用同步码，或自行把它放进同步盘。
- **恢复点不是系统快照**：DSH 的包管理器仍是安装主路径；只有它恢复失败才走校验文件兜底，其覆盖范围仅限该插件包及本次声明文件，不保证事务化回退其它插件或并发编辑。

报告安全问题请按 [SECURITY.md](https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/SECURITY.md) 私下提交，不要在公开 issue 中贴凭据、token 或私人机器信息。

---

## 参与贡献

欢迎报告问题、提出建议或提交代码。开始前请阅读 [CONTRIBUTING.md](https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/CONTRIBUTING.md)；其中包含本地验证、代码约定和发布流程。安全报告请不要开公开 issue，使用 [SECURITY.md](https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/SECURITY.md) 中的私下渠道。

各版本的变化、修复与升级说明统一记录在 [GitHub Releases](https://github.com/setoya/dsh-panel-updater/releases)。

## 许可证

[MIT + NO CLAUDE License (MITNC-1.0)](https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/LICENSE) © setoya
