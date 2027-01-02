# 贡献指南

[简体中文](./CONTRIBUTING.md) · [English](./CONTRIBUTING.en.md) · [项目主页](./README.md)

感谢你愿意改进 `dsh-panel-updater`。这是一个面向 DeepSeek Harness（DSH）的侧栏插件更新器：它会检查已安装插件、展示依赖与扩展健康状态，并在明确边界内执行更新、回滚、修复、卸载与同步。

## 开始之前

- 先搜索 [Issues](https://github.com/setoya/dsh-panel-updater/issues) 和已有 PR，避免重复。
- Bug 报告请附 **更新器版本、DSH 版本、操作系统、复现步骤、实际结果、预期结果**。日志请先去掉 cookie、token、同步码、账号快照、私有插件源地址和本机用户名。
- 一般使用问题、功能建议可以直接开 issue；涉及可利用漏洞的报告请按 [SECURITY.md](./SECURITY.md) 私下提交，不要先发公开 issue。
- 参与即表示你同意以 [MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE) 授权你的贡献，并遵守基本的尊重与善意沟通原则。

## 本地开发

要求 Node.js 20+；插件运行在 DSH 桌面端或 Web 端。宿主侧入口是 `lib/index.js`（组合根），业务在 `lib/*.js` 领域模块；浏览器侧源码在 `src/client/*.js`，根目录 `client.js` 是 `tools/build-client.mjs` 生成的单文件产物，不能直接手改。不要为了单个改动引入运行时依赖；项目目前零第三方依赖，模块与状态归属见 [结构地图](./docs/ARCHITECTURE.md)。

```powershell
git clone https://github.com/setoya/dsh-panel-updater.git
Set-Location dsh-panel-updater
node tools/build-client.mjs   # 修改 src/client 后生成 client.js
npm run check                 # 架构、导出、路由、导入图与生成物新鲜度
npm test                      # 后端、恢复点、安全、兼容、客户端与主题全套测试
npm pack --dry-run            # 检查发布文件
```

建议用**单独的测试 profile** 或备份后的环境验证，不要在唯一的生产 profile 上首次试验卸载、回滚或自更新。通过 `npm pack` 后把生成的包安装到测试环境；未发布的开发副本不要当作 registry 安装版来测试自动替换自身。

如果改动涉及界面，请附上真实渲染截图或只读夹具截图，并保证图中没有个人路径、令牌或其他隐私数据。贡献的截图若使用虚构插件和版本，必须在图或图注中明确说明是界面示意。

## 改动约定

- **入口与职责**：`lib/index.js` 只保留导出面；宿主 API、设置持久化、网络与更新/恢复事务按领域放在 `lib/*.js`（路由集中在 `routes.js`，并发/排队在 `activation.js`，恢复点在 `restore.js` 与独立的 `checkpoints.js`）。侧栏源码在 `src/client/*.js`，根 `client.js` 仅由构建脚本生成；包元数据以 `package.json` 为准。不要为了凑行数删除功能或绕过状态归属边界。
- **认证不可绕过**：新增或修改 HTTP 路由必须继续通过宿主的 `ctx.connection.admit` 会话校验，不能退化为“只检查 127.0.0.1”。没有 `connection` 服务时拒绝请求，不新增未认证通道。
- **安全边界不可放宽**：保持目录白名单、网络共享路径拒绝、同步码仅本机生成与导入、账号快照不上传、下载有界且校验来源。自更新只允许替换包管理器认定为 registry 的安装；不得覆盖本地目录、`link:` 或 Git 工作区，不得给自身写回滚历史、卸载自身或紧循环重试失败版本。
- **操作必须可恢复**：涉及卸载、回滚、覆盖或自更新的流程要保留二次确认、失败恢复、实际落盘版本核对与明确错误；不要用“请求返回成功”冒充“宿主已加载”。
- **界面一致**：主表只有「名称 / 扩展 / 版本 / 状态」四列，操作放在点击展开的详情里；窄面板用两行布局，不能隐藏版本或状态。颜色优先用宿主主题变量并保留明暗兜底，错误/警告/成功的语义色不要随主题漂移。
- **文案成对**：同一界面的中文与英文文案一起更新；中英文 README 与发布说明需要和实际行为一致。新增外部链接前先确认目标可访问。
- **隐私与体积**：不提交 `.tgz` 发布包、`node_modules`、日志、缓存、绝对路径、OTP、npm token 或 GitHub 凭据。测试数据用占位值或明确标注的虚构值。

## 提交与 PR

1. 一个 PR 聚焦一个问题，避免把无关格式化和小重构混进来。
2. 提交信息说明改了什么以及为什么，例如 `fix: keep failed self-update visible`。
3. PR 描述写清复现、实现思路、用户可见变化、失败路径与验证结果。界面变化请附修改前后截图。
4. 不要自行修改发布版本号、移动 release tag 或发布 npm/Release；版本、校验值、市场条目与发布说明由维护者在发布流程统一更新。
5. 维护者可能请求补充跨版本兼容、回滚/失败场景或文档；请尽量说明哪些只在只读夹具中验证、哪些在隔离 profile 中验证过，不要把夹具结果描述成真实安装成功。

## English

A compact English version is available in [CONTRIBUTING.en.md](./CONTRIBUTING.en.md). Report security vulnerabilities privately through [SECURITY.en.md](./SECURITY.en.md).
