<div align="center">
  <img src="./docs/assets/readme-banner.svg" width="920" alt="dsh-panel-updater — 该更新的更新，该保留的保留。">
  <h1>dsh-panel-updater</h1>
  <p><strong>DeepSeek Harness 的侧栏更新器：看清版本、依赖和扩展；每一次操作，都留下可验证的退路。</strong></p>
  <p>
    <a href="./README.md"><strong>简体中文</strong></a> · <a href="./README.en.md">English</a>
  </p>
  <p>
    <a href="https://www.npmjs.com/package/dsh-panel-updater"><img src="https://img.shields.io/npm/v/dsh-panel-updater?style=flat-square&logo=npm&color=2563eb" alt="npm 版本"></a>
    <a href="https://github.com/setoya/dsh-panel-updater/releases/latest"><img src="https://img.shields.io/github/v/release/setoya/dsh-panel-updater?style=flat-square&label=release&color=8b5cf6" alt="GitHub Release"></a>
    <a href="./LICENSE"><img src="https://img.shields.io/github/license/setoya/dsh-panel-updater?style=flat-square&color=22c55e" alt="MIT 许可证"></a>
    <a href="https://github.com/setoya/dsh-panel-updater"><img src="https://img.shields.io/github/stars/setoya/dsh-panel-updater?style=flat-square&logo=github&label=stars&color=7c3aed" alt="GitHub 星标"></a>
    <a href="https://dshopen.org/zh/plugins/dsh-panel-updater/"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fdshopen.polang.workers.dev%2Fbadge%2Fdsh-panel-updater.json&amp;style=flat-square" alt="开放插件市场"></a>
  </p>
</div>

装到十几个插件之后，麻烦的其实只有三件事：**谁该更新**、**为什么不工作了**、**换台电脑怎么搬过去**。更新器把这三件事收进一个面板，给每次改动留下可校验的本地恢复点，也会在 DSH 升级后帮你检查哪些扩展需要修复。

> This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.

---

## 1.2.0 主要变化

- **升级前先留一条真正可用的退路**：对普通 npm registry 安装、npm 别名安装和 GitHub Release 归档安装，更新或回滚前自动在本地保存恢复点。每份恢复点包含已安装插件的文件、逐文件 SHA-256 清单、版本与来源元数据，以及该次包操作涉及的 profile 声明文件；列表里直接显示可用恢复点数量，展开插件即可查看版本、文件数、大小、时间与状态
- **失败有第二道防线**：单次升级、自动更新、一键批量升级或回滚失败时，先尝试用该项刚保存的恢复点还原；批量任务会记录每一项的恢复结果，单个失败不阻止其余项目继续。恢复时重新计算文件哈希，不会把同名但已损坏或被动过的备份当作成功；能由 DSH 重装时走包管理器，重装失败时使用校验通过的本地文件兜底并核对磁盘版本，必要时明确提示需要刷新或重启。正在使用、已损坏或尚未准备好恢复的备份不会被悄悄删除
- **手动恢复也可以反向保底**：每个可用恢复点都能点「还原到此版本」；还原前会先给当前版本保存新的恢复点，所以“退一步”本身也能再退回。还原成功后保留当前版本可选的旧版回退列表，恢复点与普通回滚互不冲突；每个插件最多保留 8 个恢复点，超出上限的旧点会被清理
- **知道它备份了什么，也知道它没备份什么**：恢复点只在本机 profile 的 `dsh-updater-checkpoints` 目录里，不联网、不含会话、凭据、用户文档或任意插件运行数据。它是受校验的本地备份与恢复机制，**不是对整个 profile 或外部数据的事务快照**；如果只能用文件兜底恢复配置声明，可能回退同一时刻其它配置改动，界面和文档都会明确说明这条边界
- **不滥用到不该备份的地方**：本地目录、链接源码、Git 安装和普通 URL 安装不会被包装成“可恢复点”；npm 安装的更新器自更新仍只向前更新，由一次性重载交接与失败重试保护，不给自身写伪回滚点
- 完整保留 1.1.8 的 npm 自更新与失败重试、1.1.7 的任意旧版回滚与已加载版本页脚，以及更早的版本暂缓、状态筛选与四列可展开布局

### 1.2.0 界面预览

![恢复点面板：行内提示可回滚至 4.5.2 · 2 个恢复点，展开可还原、删除或再次还原](docs/previews/v1.2.0-restore-points.png)

*界面示意，使用只读夹具和虚构数据，不代表当前机器的安装状态。*

## 1.1.8 主要变化

- **npm 安装的更新器现在可以更新自己**：更新器本体不再永远停在旧版。它仍会核对 npm 上的 `dsh-panel-updater` 新版本；发现更新后可在详情里点 **「更新并重载」**，开启「发现新版本自动安装」时也会与普通插件一起自动升级自己，由 DSH 的安装事务替换版本并热重载面板，不需要手工重装，也不需要 `git pull`。顶部的 **「一键升级（N）」只批量处理其它插件**，不会把正在运行的面板夹在批处理里；更新器自身请用详情按钮或后台自动安装。更新器只替换 npm 安装的自身，**本地目录、链接和 Git 源码版仍只检查、不覆盖你的工作区**
- **升级结果跨重载交接**：旧面板可能在新模块接管的瞬间停止接收响应，因此更新器会把这次自更新的来源版本、目标版本与阶段写入本机 profile 的 `dsh-updater-self-update.json`。接管的新实例据此确认「已更新并载入新版本」，该成功提示只消费一次；即使已经有更新版本，也会先报告本次真实结果
- **自更新失败不会假装成「最新」**：安装或激活失败、版本文件已写入但宿主未能激活、更新在两阶段间被中断，面板都会保留原版本或明确标记异常，并在问题区显示原因与「重试更新」入口。后台不会对同一个失败版本立刻反复重装；下一次手动检查、下次计划任务或新版本发布后再正常重试，离线或 npm 撤包也不会把已记录的失败伪装成已是最新
- **自身操作有明确边界**：npm 安装的更新器只支持向新版本更新，可以暂缓或恢复某个新版本，但不支持历史回滚，不写自身更新历史，也始终禁止卸载自身、重挂载自身扩展或给自身装依赖；本地 / Git 源码安装仍显示「不覆盖源码」
- 完整保留 1.1.7 的任意旧版回滚、回滚后暂缓刚退版本、面板底部版本号，以及 1.1.6 的零计数筛选隐藏、单版本暂缓与四列可展开布局

### 1.1.8 界面预览

![npm 安装的更新器展开详情：1.1.7 → 1.1.8，可更新并重载或忽略此版本](docs/previews/v1.1.8-self-update-offer.png)

*界面示意，使用只读夹具和虚构数据。查看[忽略后恢复](./docs/previews/v1.1.8-self-update-ignored.png)、[更新失败保留旧版](./docs/previews/v1.1.8-self-update-failed.png)、[加载新版本](./docs/previews/v1.1.8-self-update-updated.png)，或进入[完整预览图库](./docs/PREVIEWS.md)。*

## 1.1.7 主要变化

- **回滚不再只限“上一次”**：普通 npm 安装和 npm 别名安装，展开任意插件点「回滚版本」，即可查看早于当前的**全部已发布版本**（含预发布），支持输入版本号筛选。选择目标后点「确认回滚到所选版本」才执行；不是 DSH 插件包的版本不能选。回滚由 DSH 校验并安装，失败会尝试恢复原版本，不把半成品留给你。GitHub Release 压缩包、本地目录、Git 安装不伪造版本历史，对应按钮明确显示「不可回滚」
- **回滚后不会马上又被自动升级**：不论当前版本是不是由本面板升级来的，回滚后都会暂缓刚退掉的版本，避免后台自动更新立即装回去；在详情点「恢复此版本」即可重新接收它的更新。曾经由本面板更新过的普通 npm / 别名安装，状态下方仍直接提示上一版本可回滚
- **面板底部区分“装了什么”和“正在运行什么”**：两者一致时显示当前已加载的 `dsh-panel-updater · v版本号`；如果磁盘上已换成新包、当前 DSH 进程仍保留旧模块，会明确显示「已安装 v新 · 运行中 v旧 · 重启 DSH 后加载」，不把页脚版本误报成新版本
- **状态标签只留下当前有用的分类**：数量为 0 的「可更新」「有问题」「未核对」「已忽略」不再占位置，只保留固定的「全部」与「已是最新」；对应状态出现后标签自动回来。若正在查看的零数量分类消失，会回到「全部」
- **暂缓单个版本**：待升级的插件可在详情里点「忽略此版本」，只跳过这一个版本，以后发布更新的版本仍会提示。顶部新增「已忽略」分类；被暂缓的版本不会被自动安装，想升级时点「恢复 <版本号>」（例如「恢复 2.0.0」）即可
- **更新记录可在详情里核对**：经由本面板更新的普通 registry 安装和 npm 别名安装，会说明上次从哪个版本更新到了当前版本；更新记录只保存在本机，作为审计事实和上一版本提示，不再限制你能选择的历史版本范围
- **可回滚的上一版本一眼可见**：由本面板更新且当前处于最新版时，状态下方直接提示「可回滚至旧版本」；想回退到其他历史版本或选择其他版本，点开该行使用「回滚版本」
- **表格更清爽，操作收进详情**：列表只显示「名称 / 扩展 / 版本 / 状态」四列，不再单设「操作」列，也不在每行重复放升级、修复或卸载按钮。点插件名称、行的任意处或箭头即可展开详情，升级、忽略此版本、回滚、修复步骤、依赖诊断以及仓库 / 源 / 本地入口都在这里完成；标题栏保留「一键升级（N）」
- **卸载统一走顶部的多选模式**：每行不再单独放「卸载」。点顶部的红色「卸载」按钮进入批量选择，逐项勾选后仍需二次确认才执行；更新器不会卸载自己
- **排版跟着面板宽度走**：宽面板下一行显示四个数据列，名称与来源、扩展健康、版本（含 `旧 → 新`）、状态各自对齐、列间留白均衡；桌面应用常见的窄侧栏（内容区约 720px 起）也保留四列，仅在真正很窄时自动折成上下两行的紧凑条目，避免挤压、重叠或把版本和状态藏起来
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

- **按来源分组**：云端安装 / 本地链接。更新器自己也会出现在列表里：从 npm 安装时仍是云端 npm 来源，可以在发现新版后手动或自动更新自己；本地链接、Git 源码仍归本地来源，单独标注「不覆盖源码」，不会被 npm 包替代
- **组内按"需要你处理"排序**：扩展加载失败 → 有可升级版本 → 缺依赖（必需或可选）→ npm 别名查不到版本（需手动升级）→ 其余安静的排后面
- 每行默认只读四个信息列：名称与来源标签（带展开箭头）、扩展健康、版本（可升级时显示 `旧 → 新`）、状态。宽面板下四列同行对齐、留白均衡；面板较窄时自动折成两行（名称与状态在上，扩展健康与版本在下），不挤压、不重叠
- 顶部状态标签可以直接点：固定的 **全部 / 已是最新**，以及当前数量大于 0 时出现的 **可更新 / 有问题 / 未核对 / 已忽略**；点哪个就只列哪一类，其他分组自动收起。数量降到 0 的辅助标签自动隐藏，不留下无意义的「0」
- **点插件行、名称或箭头**展开详情：简介、依赖完整性、DSH 要求、修复步骤与诊断，以及升级、忽略此版本、回滚、仓库 / 源 / 本地目录等操作都在这里。列表不单设「操作」或「详情」列，每行也不重复摆按钮，保持干净清爽。无论插件来自 npm、Git 还是本地目录，详情里的「本地」都会打开它实际的本机安装位置；本地 `.tgz` 则在资源管理器中定位到该文件

### 更新，但不要打扰你

- **打开面板不会触发一轮完整检查**——先读上一次的结果，秒开不卡；只有报告超过 5 分钟才会静默重查一次
- 开启「按间隔自动检查」后，后台按你设定的间隔静默进行；再开启「发现新版本自动安装」时，发现可升级版本会直接装。npm 安装的更新器本体也适用；本地 / Git 源码不在此列
- 想手动时：展开某个插件，在详情里点「升级到此版本」；或点标题栏的「一键升级（N）」批量处理。逐条执行并给出结果，升级成功的行会立刻显示新版本，不用等下一次检查
- **批量升级看得到进度，也能在下一项前停下**：任务运行时列表上方显示已完成数量、当前正在处理的插件和「停止后续」。已经开始的包操作（包括失败恢复）不会被强行中断；它完成或恢复后，剩余插件保持原版本，仍留在待升级列表。停止后可再次点「一键升级」只处理剩下的项目
- **这个版本先不升，以后的新版本照常提示**：展开待升级的插件，点「忽略此版本」即可暂缓这一个版本。它会以「已忽略」状态留在列表和「已忽略」分类里，不自动安装，也不影响同一插件的后续版本；点「恢复 <版本号>」立即解除暂缓。npm 安装的更新器自身也遵循同一规则
- **升级不满意可以回滚到任意更早的已发布版本**：普通 registry 安装或 npm 别名安装，展开详情点「回滚版本」，从早于当前版本的完整已发布版本列表中选一个（含预发布，可搜索版本号）。列表会标出不是 DSH 插件包的版本且不能选；确认按钮明确显示目标版本，执行前不会改动插件。回滚由 DSH 实际安装并校验；若安装失败会尝试恢复原版本并报告结果。成功后会把刚退掉的版本记入暂缓列表，避免自动更新立即装回来；以后想再升，点「恢复 <刚回滚的版本>」即可。由本面板成功更新过且当前仍处于最新版时，状态下方还会直接提示「可回滚至旧版本」
- **保存恢复点与还原**：展开普通 npm、npm 别名或 GitHub Release 归档插件，点「保存恢复点」可手动备份当前版本；之后更新与回滚也会自动创建。恢复点面板区分「可还原」与「上次已恢复」，并提供「还原到此版本」「再次还原」「删除」。还原前先保存当前版本、校验备份哈希，再经 DSH 重装并核对磁盘版本；兜底文件恢复可能要求重启。恢复点不保存在 npm 服务器或同步码里，也不会跨设备同步
- **更新完成后自动刷新页面**：面板等到升级落盘、批量任务结束且没有别的操作在跑，再用一次受保护的页面重载加载新前端；不会在升级请求还没返回时抢跑，也不会因为刷新而重复提交升级。安装或卸载改变了包列表时同样刷新一次；仅修复扩展不刷新
- **已经是最新时按钮是灰的**，不给你点没用的按钮
- **本地安装也能追踪**：`file:` / `link:` 安装的插件，只要它的 `package.json` 指向 GitHub 仓库且该仓库发布了 Release，更新器就会查询最新的 release tag 并下载发布的 `.tgz` 来升级
- **npm 别名也能自动升级**：`name: npm:@scope/real-package` 这种安装，查询和安装都按真实包名走，不再卡在「需手动升级」
- **更新器会检查并更新自己的新版**（npm 上的 `dsh-panel-updater`）：仅 npm 安装的自身可由 DSH 替换并热重载。展开自己的行，点「更新并重载」或失败后的「重试更新」；开启自动安装时会在后台完成同一升级事务。顶部批量「一键升级」不包含自身。「忽略此版本」仍可暂缓单个新版，状态会留在「已忽略」，点「恢复 <版本号>」后重新提示；自身只能向前，不提供回滚
- **自更新不拿你的源码冒险**：只有包管理器认定为 registry 安装的更新器才允许替换自身。开发时的本地目录、`link:` 或 Git 工作区即使版本号低于 npm，也只标为当前本地版本并提示「本地或自定义安装，不覆盖源码」；要升级开发副本仍应自己拉取源码
- **升级失败保持原版本**：更新器会先持久记录 `pending`，再交给 DSH 安装和热重载；成功后新实例报告「已更新并载入新版本」，失败或中断则在问题区解释原因并保留可用的当前进程。失败后的同一版本不自动循环重装，可点「重试更新」；当前 npm 元数据不可达时仍保留上次失败提示

### 依赖与扩展，真的会查，也能真的修

- 读每个包自己声明的 `peerDependencies`，并区分**必需**与**可选**：可选依赖缺失只提示「只影响对应附加功能」，不会误报成故障
- 扩展状态读 Loader 真实的 fiber 结果。失败的插件展开后直接给出可执行的修复步骤：只重新挂载那个没有加载成功的扩展（先停用、再启用并核对加载状态），不重装整个插件，也不清空它的数据；完成后展示处理结果
- 缺依赖时展开详情即可看到说明：**依赖和插件是什么关系、为什么缺、影响范围**，并给出可复制的命令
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
- 每页 **10 / 20 / 30 条**，超过一页时底部出现「上一页 / 第 i / n 页 / 下一页」；分页下方显示当前已加载的更新器版本
- 所有行共用同一套排版规则：宽面板下名称、扩展健康、版本、状态各自沿固定竖线对齐，留白均匀，不再为操作按钮预留一列；面板较窄时自动改为两行条目，长名称优先完整显示、真的放不下时以省略号收尾，版本与状态仍清楚可读

### 后台自检与同步：收进一个按钮

- 顶部的 **「同步与自检」** 一个按钮打开侧边浮层，里面同时保留后台自检开关、检查间隔、启动时检查、发现新版本自动安装，以及同步码 / 账号快照
- 每项改动即时保存，不需要再点保存按钮。宿主按新设置**立即重排定时器**：关闭间隔自检会取消下一次定时；重新开启会从现在起按新间隔排期；报告里带有下次计划时间供诊断
- 后台一轮检查无论成功、失败都在结束时重新排下一轮，不会因为一次异常就永久停止；旧定时器被清理，不会重复叠加
- 同步码的自动复制、掩码显示、导入预览、账号快照的保存与按需选择都保留；面板只换了更清楚的收纳方式

### 卸载

- **唯一入口在标题栏**：列表、详情都不单独放「卸载」按钮，避免与升级、修复混在一起。顶部与「一键升级」同高的红底白字「卸载」点一下进入多选模式，按钮显示「退出」，此时一键升级禁用，每行只保留勾选框和必要信息
- 多选模式的浮出操作条显示已选数量，支持全选 / 取消全选；红色 **「卸载所选 (N)」需要二次确认**：第一次点击进入待确认状态，再点一次才真正执行，约 5 秒不操作自动恢复，避免手滑
- 卸载是串行执行的（宿主对安装类操作加锁）。全部成功后清空选择并退出模式；因为包列表变了，面板会等落盘后自动刷新一次加载最新状态
- **更新器不会卸载自己**：批量模式里它那一行没有可用的勾选框，接口层也会直接拒绝——否则面板会当场消失且没有入口再装回来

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
| 状态标签 | 可点击的分类筛选与数量；右边的排序、每页条数、一键升级、红底白字的批量「卸载」入口 |
| 插件表 | 云端 / 本地两组，宽面板每行显示名称、扩展健康、版本、状态四列；点名称、箭头或整行展开简介、逐条操作、修复步骤与诊断，不设单独的「操作」列 |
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
| 发现新版本自动安装 | 关掉则只查询、不安装；开启时也自动更新 npm 安装的更新器自身（不覆盖本地 / Git 源码） | 开 |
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
- 恢复点写在本机 `<profile>/dsh-updater-checkpoints`，含已安装插件文件、文件 SHA-256 清单、来源元数据与 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`cordis.yml`、`cordis.patch.yml` 这些 profile 声明文件的快照；来源地址中的凭据会被移除。默认每个插件最多 8 份、单包上限 256 MiB、合计上限 512 MiB；不含会话、凭据、用户文档或插件数据，不上传
- 自更新交接写在本机 `<profile>/dsh-updater-self-update.json`，只含来源 / 目标版本、时间、阶段、宿主回报的激活状态和截断后的错误说明，不含下载地址、凭据、路径或源码；更新器自身不写回滚历史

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
- **市场徽章使用官方镜像**：README 的「开放插件市场」动态徽章指向 `dshopen.polang.workers.dev` 的官方徽章端点，不再使用此前返回限流错误的 `dshopen.org/badge` 地址。徽章只展示市场收录与点赞信息，不参与版本、健康状态或更新决策
- **官方自带的 bundle**（`@deepseek-ai/*` 等）不出现在列表里——它们随 DSH 安装发布，不归更新器管
- **普通库依赖**不能作为插件安装，只给可复制的命令
- **账号快照不是云同步**：DSH 不提供云端配置存储，快照只在本机；跨设备要么用同步码，要么把它放进同步盘
- **回滚有边界**：普通 npm registry 与 npm 别名安装可以从 npm 可见的、早于当前版本的历史发布中选一个回滚，不要求当前版本由本面板更新。非 DSH 插件包会标成不可选；兼容性由 DSH 校验，安装失败会尝试恢复原版本。GitHub Release 资产、本地目录和 Git 安装没有可用的 npm 版本历史，不提供自动回滚；安装 / 卸载本身也不是版本回滚。已经由本面板更新且安装来源类型发生变化时，不沿用旧更新记录
- **更新器自身只向前更新**：npm registry 安装的更新器可以手动或自动更新并热重载，但不能从面板回滚自身、卸载自身或重挂载自身扩展；失败后按问题区提示重试。本地、链接、Git 源码和 `.tgz` 安装不会被自动替换，也不伪造自更新历史
- **恢复点不是完整系统快照**：只有普通 npm、npm 别名与 Release 归档包提供恢复点，并受单包大小、文件数与保留数量上限约束。DSH 的包管理器操作仍是外部事务的主路径；只有它失败时才使用本地文件兜底，且恢复配置声明可能覆盖同一时刻的其它 profile 声明变更，不会还原其它插件的文件、会话、凭据或插件运行数据。需要重启的恢复结果会保留提示；`needs-recovery` 恢复点受保护，不会被自动轮换删除

---

## English

A sidebar updater for DeepSeek Harness. It reads every plugin in your profile, compares versions against npm and your configured plugin indexes, installs newer versions silently, and checks two things most tools ignore: **peer dependencies** (required vs optional) and **extension load state**. Version 1.1.7 opens version rollback to **any older published version**, not just the previous update or a version installed by this panel. For registry and npm-alias installs, expand a row and choose “Rollback versions” to browse every earlier published release (including prereleases), filter by version, select an installable target and confirm it explicitly. Non-bundle releases are marked unavailable; DSH validates and performs the install, restores the previous version on failure, and the version just backed away from is held so automatic updates do not immediately reinstall it. The footer now shows the actually loaded updater version. It keeps the 1.1.6 status filters (All and Up to date always shown; other filters only when their count is above zero), per-version holds, the rollback hint for a previous update made by the panel, and the four-column table: name/source, extension health, version and status only. There is no separate Actions column and no repeated row buttons; click a row, its name or the chevron to expand details with per-plugin actions, dependency diagnostics, repair steps and repository/source/local links. The layout adapts to the pane's own width: four balanced columns from 720px of content width, with tighter spacing below 880px, and neat two-line rows only below that. Uninstall lives in one place: the red header button enters multi-select mode and the chosen plugins still require a second confirmation; the updater never uninstalls itself. Version 1.1.2 rebuilt the panel around clickable status filters and colour-coded actions, folded background checks and sync into one sheet, added multi-address and seven verified community source presets, refreshes the page after changes, and keeps full sync codes off screen after automatically copying them to the clipboard. The list sorts by name or install time, pages 10/20/30 rows, and an unreachable plugin source offers a ready-made diagnosis prompt.

Version 1.2.0 adds **checksummed local restore points and recovery**. Before updating or rolling back an eligible registry, npm-alias, or GitHub Release archive install, the updater saves the installed package files, a per-file SHA-256 manifest, version/source metadata, and the profile declaration files involved in that package operation. Expand a plugin to save a manual restore point or view available and previously restored points, then restore, restore again, or delete one. Restoring first backs up the current version, verifies the chosen backup, asks DSH to reinstall it, and checks the version on disk. If an update or rollback fails, the saved point is used for recovery; if package-manager recovery fails, a verified local file fallback is attempted and a restart is reported when needed. Restore points stay local under `<profile>/dsh-updater-checkpoints`, retain at most eight per plugin, and enforce file-count, per-package, and total-size limits. They do not include sessions, credentials, user documents, plugin data, or other plugins. This is a verified backup, not a whole-profile transaction snapshot: file fallback can restore declarations written by the package operation and may overwrite concurrent edits to those declaration files. Local directories, links, Git/URL installs, and the self-updating updater do not receive restore points.

Version 1.1.8 lets the npm-installed updater update **itself** safely. Expand its row and choose **Update and reload** (or **Retry update** after a failure), or enable automatic installation to let the Host replace the package and hot-reload the new module. The header's **Update all (N)** button intentionally excludes the updater itself; an npm-installed updater stays in the cloud-source group with an npm badge. Source checkouts, links, and Git installs remain read-only and are never overwritten. A small local hand-off in `dsh-updater-self-update.json` lets the newly loaded instance report success once. Failed or interrupted activation stays visible with its reason, keeps the usable previous process and offers Retry update instead of claiming the updater is current; the same failed release is not retried in a tight automatic loop. Choose **Ignore this version** to hold one offered release of the updater; it moves to the Ignored filter and offers **Restore <version>**, while newer releases are still offered normally. The updater never rolls back, uninstalls, remounts, installs dependencies for, or records rollback history for itself.

Colours follow the theme rather than fighting it: surfaces, text, borders and the accent all come from the theme's own tokens, with a fallback for each, and the light/dark fallback is picked at runtime from the theme's body-text luminance. Status colours are deliberately **not** themeable — an error is red and a warning is orange in every theme.

Every route is admitted through the Host's browser session (`ctx.connection.admit`): an unauthenticated request gets `401`, a cross-site or rebinding Host gets `403`.

```powershell
dsh plugin add dsh-panel-updater
```

Requires DSH `>=0.2.2-rc.1 <0.4.0-0 || >=0.3.0-rc.1 <0.4.0-0`, desktop and web.

---

## 许可证

[MIT](./LICENSE)
