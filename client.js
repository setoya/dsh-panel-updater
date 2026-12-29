/**
 * Client half of the updater bundle.
 *
 * Registers two seats against the same id so the shipped shell wires them:
 *   - `sidebar.panellist` → the glyph in the left sidebar, with a red dot while
 *     the last report holds a problem and a yellow one for a mere notice;
 *   - `main`               → the panel that id selects.
 *
 * The panel is not read-only: every row can upgrade, repair its failed Loader
 * entries, install a peer bundle it declares and lacks, and open its own about
 * page, repository, and source. Background timing is owned by the user through
 * the settings card, which saves on change.
 *
 * Every Host field is normalized before it reaches a React child: `title` and
 * `description` may be localized objects, and one raw object would blank the
 * whole panel through the slot error boundary.
 */
window.__ModuleLoader__.load({
  id: 'dsh-panel-updater',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'dsh-updater';
    const STATUS_URL = 'api/dsh-updater/status';
    const CHECK_URL = 'api/dsh-updater/check';
    const RETRY_SOURCES_URL = 'api/dsh-updater/retry-sources';
    const SETTINGS_URL = 'api/dsh-updater/settings';
    const ACTION_URL = 'api/dsh-updater/action';
    const EXPORT_URL = 'api/dsh-updater/export';
    const IMPORT_URL = 'api/dsh-updater/import';
    const SOURCES_URL = 'api/dsh-updater/sources';
    const OPEN_URL = 'api/dsh-updater/open';
    const UPGRADE_ALL_URL = 'api/dsh-updater/upgrade-all';
    const UPGRADE_ALL_CANCEL_URL = 'api/dsh-updater/upgrade-all/cancel';
    const ACCOUNT_URL = 'api/dsh-updater/account';
    const ACCOUNT_SAVE_URL = 'api/dsh-updater/account/save';
    const ACCOUNT_PREVIEW_URL = 'api/dsh-updater/account/preview';
    const ACCOUNT_APPLY_URL = 'api/dsh-updater/account/apply';
    const ACK_URL = 'api/dsh-updater/ack';
    /** Rows per page offered in the plugin card head. */
    const PAGE_SIZES = [10, 20, 30];
    const DEFAULT_PAGE_SIZE = 20;
    /** With scheduled checks off, a report older than this is re-checked on open. */
    const STALE_REPORT_MINUTES = 5;
    /** Sort choices for the plugin list; `default` keeps the actionable rows first. */
    const SORT_MODES = ['default', 'name', 'install-new', 'install-old'];

    /** Comparator for one sort mode; missing install times sink to the bottom. */
    const compareRows = (mode) => (left, right) => {
      if (mode === 'name') return text(left.name).localeCompare(text(right.name));
      if (mode === 'install-new' || mode === 'install-old') {
        const a = Number(left.installedAt) || 0;
        const b = Number(right.installedAt) || 0;
        if (a !== b) return mode === 'install-new' ? b - a : a - b;
        return text(left.name).localeCompare(text(right.name));
      }
      const byRank = statusRank(left) - statusRank(right);
      if (byRank !== 0) return byRank;
      return text(left.name).localeCompare(text(right.name));
    };
    /** Bumped on every client change; the panel shows the package version instead. */

    /** Whether this page is running on a phone or tablet. */
    const DEVICE = (() => {
      try {
        const ua = navigator.userAgent || '';
        if (/Android|iPhone|iPad|iPod|Mobile|HarmonyOS|MiuiBrowser|MicroMessenger/i.test(ua)) {
          return 'mobile';
        }
        return navigator.maxTouchPoints > 1 && window.innerWidth < 900 ? 'mobile' : 'desktop';
      } catch {
        return 'desktop';
      }
    })();
    /** Idle read of the cached Host report; never starts a network check. */
    const POLL_MS = 30_000;
    /** Notes that mean "the source could not be asked", not "already newest". */
    const UNVERIFIED_NOTES = new Set(['not-updatable', 'not-found', 'no-compatible-version', 'github-rate-limited', 'api-unavailable']);
    const INTERVAL_CHOICES = [15, 30, 60, 120, 240, 480, 720];
    /** Group order in the plugin table. */
    const CATEGORY_ORDER = ['registry', 'local', 'git', 'self'];

    const COPY = {
      zh: {
        'panel.title': '更新器',
        'panel.subtitle': '检查每个插件的版本、依赖与扩展加载状态；发现问题可直接修复。',
        'panel.check': '立即检查',
        'panel.checking': '正在检查…',
        'panel.lastCheck': '上次检查',
        'panel.never': '尚未检查',
        'panel.justNow': '刚刚',
        'panel.minutesAgo': '{n} 分钟前',
        'panel.hoursAgo': '{n} 小时前',
        'panel.running': '正在检索插件与插件源…',
        'panel.errors': '检测到 {n} 个问题',
        'panel.warnings': '{n} 个提示',
        'panel.plugins': '插件',
        'panel.sources': '插件源',
        'panel.col.name': '名称',
        'panel.pickHint': '勾选后可批量卸载',
        'panel.uninstallSelected': '卸载选中 ({n})',
        'panel.uninstallSelectedHint': '逐个卸载已勾选的插件，更新器自身不受影响',
        'panel.uninstalling': '正在卸载…',
        'panel.selectAll': '全选',
        'panel.col.current': '当前',
        'panel.col.latest': '最新',
        'panel.col.status': '状态',
        'panel.col.actions': '操作',
        'panel.empty': '暂无检查结果',
        'panel.loadingList': '正在读取…',
        'panel.offline': '更新器宿主接口没有响应',
        'panel.offlineDetail': '原始错误：{reason}',
        'panel.retry': '重试',
        'panel.retrySource': '重试源',
        'panel.ignore': '忽略',
        'panel.ignoreAll': '全部忽略',
        'panel.tierLabel': '档位 {n}',
        'panel.tierHint.30': '最高优先',
        'panel.tierHint.20': '标准',
        'panel.tierHint.10': '低优先',
        'panel.tierTitle': '档位越大越优先；多个源提供同一插件时，高档位源优先',
        'panel.pageSize': '每页',
        'panel.pageSizeN': '{n} 条',
        'panel.pageSizeTitle': '每页显示多少条插件',
        'panel.prevPage': '上一页',
        'panel.nextPage': '下一页',
        'panel.pageOf': '第 {i} / {n} 页',
        'panel.sort': '排序',
        'panel.upgradeAll': '一键升级',
        'panel.sort.default': '默认（需要处理的优先）',
        'panel.sort.name': '名称',
        'panel.sort.install-new': '安装时间：新→旧',
        'panel.sort.install-old': '安装时间：旧→新',
        'panel.sourceAgent': '代处理',
        'panel.sourceAgentCopied': '已复制',
        'panel.sourceAgentHint': '复制一条给 DeepSeek 的指令，让它排查这个源为什么不可用。',
        'panel.ignoreHint': '不再显示这一条；可在下方恢复',
        'panel.ignoreAllHint': '不再显示当前全部问题；可在下方恢复',
        'panel.ignoredCount': '已忽略 {n} 条问题',
        'panel.restoreIgnored': '恢复显示',
        'panel.hostNeeds': '需要 DSH {range}（当前 {current}），升级暂不可用',
        'panel.hostBlocked': '当前宿主不满足要求，升级暂不可用',
        'panel.retrying': '重试中…',
        'panel.refreshHint': '已安装新版本，刷新页面后生效。',
        'panel.refresh': '立即刷新',
        'panel.counts':
          '已检查 {checked} · 已更新 {updated} · 最新 {current} · 未核对 {unknown} · 问题 {failed}',
        'panel.sourceReachable': '可用',
        'panel.sourceFailed': '不可用',
        'panel.sourceEntries': '{n} 个条目',
        'panel.sourceNoService': '市场服务未启用，无法检索插件源。',
        'panel.detail': '查看诊断（{n} 字）',
        'panel.detailTail': '宿主已截取这段诊断的末尾 {n} 字。',
        'panel.triggers.startup': '启动检查',
        'panel.triggers.interval': '后台自检',
        'panel.triggers.panel': '打开面板',
        'panel.category.registry': '云端安装',
        'panel.category.local': '本地链接',
        'panel.category.git': 'Git 副本',
        'panel.category.self': '本插件',
        'panel.categoryHint.registry': '来自 npm 源',
        'panel.categoryHint.local': '指向本机目录',
        'panel.categoryHint.git': '跟随仓库',
        'panel.categoryHint.self': '你自己装的这一个',
        'origin.npm': 'npm',
        'origin.registry': 'npm',
        'origin.local': '本地',
        'origin.git': 'git',
        'origin.self': '本地',
        'row.optionalMissing': '可选依赖未装：{list}（只影响对应的附加功能）',
        'row.depsHow': '缺依赖意味着插件要用的库不在运行环境里。点开看怎么补。',
        'row.depsWhy':
          '插件不自己打包这些库，而是要求运行环境提供（peerDependencies）。必需依赖缺失时，插件可能加载失败或功能报错；可选依赖缺失只影响用到它的那部分功能。',
        'row.depsCommand': '在终端里执行：',
        'row.depsCopy': '复制命令',
        'row.depsCopied': '已复制',
        'sync.title': '同步到其他设备',
        'sync.hint':
          '没有云端账号，配置通过一个 JSON 文件在设备间传递：在这里导出，到另一台设备上导入。手机端同样打开更新器面板即可导入。',
        'account.title': '账号同步',
        'account.signedIn': '已登录：{id}',
        'account.signedOut': '未登录',
        'account.unavailable': '账号服务未启用',
        'account.snapshot': '快照：{time} · {n} 个插件',
        'account.noSnapshot': '这个账号还没有保存过快照',
        'account.path': '存放位置：{path}',
        'account.syncedBy': '已检测到 {name}，多设备会自动共享这份快照。',
        'account.notSynced':
          '未检测到同步盘：这份快照只在本机。把上面的目录放进 OneDrive / 坚果云等同步盘，其他设备才会自动看到。',
        'account.noCloud': 'DSH 不提供云端配置存储——快照写在本机目录，不会上传到网络。',
        'account.save': '保存到账号',
        'account.saved': '已保存 {n} 个插件',
        'account.pull': '从账号同步',
        'account.device': '当前设备：{device}',
        'account.device.mobile': '手机 / 平板',
        'account.device.desktop': '桌面',
        'account.selectAll': '全选',
        'account.clearAll': '取消全选',
        'account.selected': '已选 {n} 项',
        'account.confirm': '确认安装 {n} 项',
        'account.cancel': '取消',
        'account.dismissed': '已取消导入。以下是这份快照里的插件，均标注为未安装。',
        'account.reopen': '重新导入',
        'account.item.installed': '已安装',
        'account.item.missing': '未安装',
        'account.item.incompatible': '当前设备不支持',
        'account.installing': '正在安装 {done}/{total}…',
        'account.result': '安装结果',
        'account.loadFailed': '读取账号信息失败：{reason}',
        'account.applyFailed': '导入失败：{reason}',
        'sync.section.code': '方式一 · 同步码（推荐）',
        'sync.section.account': '方式二 · 账号快照',
        'sync.tab.code': '同步码',
        'sync.tab.account': '账号快照',
        'code.title': '同步码 / 二维码',
        'code.hint':
          '生成一段码，复制到另一台设备粘贴即可，也可以直接扫码。不需要账号、网盘或文件。',
        'code.generate': '生成同步码',
        'code.copy': '复制',
        'code.copied': '已复制',
        'code.copiedHint': '已复制到剪贴板，去另一台设备粘贴即可。',
        'code.copyFailed': '浏览器未允许写入剪贴板，请点「复制」或手动选中下面的文本。',
        'code.placeholder': '在这一台设备粘贴同步码（DSHU1-…）',
        'code.import': '导入同步码',
        'code.importConfirm': '导入',
        'code.importClose': '取消导入',
        'code.busy': '处理中…',
        'code.empty': '先运行一次检查，生成时才知道要带走哪些插件。',
        'code.noCompression': '当前浏览器不支持压缩，码会比较长，但同样可用。',
        'code.result': '导入结果',
        'pick.localSource': '源：本机路径',
        'pick.gitSource': '源：仓库',
        'pick.noRemote': '无远程源 · 需手动拷贝',
        'pick.agent': '代安装',
        'pick.agentHint': '复制一条给 DeepSeek 的指令，让它在目标设备上安装这个非云端插件。',
        'error.unauthorized': '会话认证失败：请从 DSH 窗口重新打开面板并刷新页面。更新器只接受已登录的浏览器会话。',
        'error.sessionUnavailable': 'DSH 会话服务不可用，更新器已拒绝本次请求（HTTP 503）。',
        'sync.export': '导出配置',
        'sync.import': '导入配置',
        'sync.exported': '已导出到：{path}',
        'sync.exportedClipboard': '已生成配置内容，并复制到剪贴板（无法写文件）。',
        'sync.importing': '正在导入…',
        'sync.result': '导入结果',
        'sync.done': '导入完成：安装 {installed} 个 · 已存在 {present} 个 · 失败 {failed} 个',
        'sync.present': '已存在',
        'sync.installed': '已安装',
        'sync.manual': '本地路径，需手动放置',
        'sync.failed': '失败',
        'sync.error': '导入失败：{reason}',
        'sync.empty': '先运行一次检查，导出才知道要带走哪些插件。',
        'sync.limit': '限制：只带走插件清单与设置，不含插件的本地数据（会话、密钥、缓存）。',
        'sync.invalid': '这个文件不是更新器导出的配置。',
        'sync.settingsOnly': '该文件是设置文件，已应用其中的设置（不含插件清单）。',
        'sync.unreadable': '文件读取失败：{reason}',
        'settings.title': '后台自检',
        'settings.autoCheck': '按间隔自动检查',
        'settings.autoCheckHint': '开启时由定时器检查，打开面板只显示已有结果；关闭后打开面板会在报告超过 5 分钟时检查，随时可点「立即检查」。',
        'settings.interval': '检查间隔',
        'settings.startup': '启动时检查一次',
        'settings.autoUpdate': '发现新版本自动安装',
        'settings.saving': '保存中…',
        'settings.saved': '设置已保存',
        'settings.minutes': '{n} 分钟',
        'settings.hours': '{n} 小时',
        'action.upgrade': '升级',
        'action.upgradeBlocked': '升级不可用',
        'action.uninstall': '卸载',
        'action.uninstallArm': '确认卸载',
        'action.uninstallHint': '从这个 profile 卸载该插件',
        'action.uninstallArmHint': '再点一次确认卸载，5 秒后自动取消',
        'action.repair': '修复',
        'action.deps': '装依赖',
        'action.busy': '处理中…',
        'action.upToDate': '已是最新，无需升级',
        'action.agent': '让 DeepSeek 处理',
        'action.agentCopied': '已复制，去新对话粘贴',
        'action.agentHint': '指令已复制到剪贴板，按 Ctrl+N 新建对话后粘贴发送。',
        'sources.manage': '管理插件源',
        'sources.placeholder': 'https://example.com/index.json',
        'sources.add': '添加源',
        'sources.remove': '移除',
        'sources.stale': '沿用 {time} 的数据（本次连接失败）',
        'sources.fetchedAt': '更新于 {time}',
        'sources.error': '源操作失败：{reason}',
        'upgradeAll': '一键升级',
        'upgradeAllWithCount': '一键升级（{n}）',
        'upgradeAllRunning': '正在升级 {done}/{total}…',
        'upgradeAllDone': '一键升级完成：成功 {ok} 个 · 失败 {failed} 个',
        'upgradeAllNone': '没有可升级的插件',
        'footer': 'v{version}',
        'row.depsMissing': '缺依赖：{list}',
        'row.depsManual': '不在插件市场，需手动安装',
        'row.depsOk': '依赖完整',
        'row.fiberFailed': '{n} 个扩展未加载',
        'row.fiberOk': '{n} 个扩展正常',
        'row.dshNeeds': '要求 DSH {range}',
        'action.updated': '已把 {name} 更新到 {version}',
        'action.current': '{name} 已是最新（{version}）',
        'action.repaired': '已重新挂载 {name} 的 {n} 个扩展',
        'action.remounted': '已重新挂载 {name}',
        'action.installed': '已为 {name} 安装 {n} 个依赖',
        'action.nothing': '{name} 没有可安装的依赖',
        'action.notInstallable': '{name} 缺的依赖不在插件市场，需手动安装',
        'action.failed': '{name} 的操作失败',
        'status.current': '最新',
        'status.updated': '已更新',
        'status.available': '可更新',
        'status.skipped': '跳过',
        'status.unknown': '未核对',
        'status.failed': '失败',
        'status.ignored': '已忽略',
        'note.self': '不自动更新自身',
        'note.self-auto': '发现新版本时自动更新并重载',
        'note.self-local': '本地或自定义安装，不覆盖源码',
        'note.self-updated': '已更新并载入新版本',
        'note.self-update-failed': '更新未完成，当前仍运行原版本',
        'note.git': '随源仓库更新',
        'note.not-updatable': '当前安装来源无法自动检查更新',
        'note.not-found': '源中未找到该包',
        'note.no-compatible-version': '源中有新版本但不可用',
        'note.incompatible-host': '新版本要求更高版本的 DSH，已跳过',
        'note.restart-required': '重启后生效',
        'note.overridden': '被更高优先级配置覆盖',
        'note.auto-update-off': '已关闭自动安装',
        'note.deferred': '下次打开面板时安装',
        'note.registry-network': '源请求失败',
        'note.github-rate-limited': 'GitHub 查询被限流，稍后自动重试',
        'note.api-unavailable': '当前 DSH 未提供所需接口，已停用相关操作',
        'note.registry-error': '源查询异常',
        'note.update-threw': '更新异常',
        'note.alias-manual': 'npm 别名安装，需手动升级',
        'note.version-ignored': '已忽略此版本，不会自动安装',
        'note.unverified-ignored': '已忽略未核对提示，展开后可以恢复',
        'note.checkpoint-failed': '无法保存恢复点，已取消更新',
        'note.update-failed-restored': '更新失败，已自动恢复旧版本',
        'note.recovery-needed': '更新失败，自动恢复未完成；请用恢复点重试',
        'note.restored-point': '已用恢复点还原，当前运行正常',
        'stage.registry': '源查询',
        'stage.update': '更新',
        'stage.self-update': '自身更新',
        'stage.checkpoint': '保存恢复点',
        'stage.recovery': '自动恢复',
        'stage.list-bundles': '读取插件清单',
        'stage.source-list': '读取插件源列表',
        'stage.source-index': '插件源索引',
        'stage.source-search': '检索插件源',
        'stage.service': '宿主服务',
        'link.intro': '介绍',
        'link.repository': '仓库',
        'link.source': '源',
        'link.local': '本地',
      },
      en: {
        'panel.title': 'Updater',
        'panel.subtitle':
          'Checks every plugin’s version, dependencies, and loaded extensions; fix problems in place.',
        'panel.check': 'Check now',
        'panel.checking': 'Checking…',
        'panel.lastCheck': 'Last check',
        'panel.never': 'Never checked',
        'panel.justNow': 'just now',
        'panel.minutesAgo': '{n} min ago',
        'panel.hoursAgo': '{n} h ago',
        'panel.running': 'Checking plugins and plugin sources…',
        'panel.errors': '{n} problems detected',
        'panel.warnings': '{n} notices',
        'panel.plugins': 'Plugins',
        'panel.sources': 'Plugin sources',
        'panel.col.name': 'Name',
        'panel.pickHint': 'Tick to select for bulk uninstall',
        'panel.uninstallSelected': 'Uninstall selected ({n})',
        'panel.uninstallSelectedHint': 'Uninstall the ticked plugins one by one; the updater itself is skipped',
        'panel.uninstalling': 'Uninstalling…',
        'panel.selectAll': 'Select all',
        'panel.col.current': 'Current',
        'panel.col.latest': 'Latest',
        'panel.col.status': 'Status',
        'panel.col.actions': 'Actions',
        'panel.empty': 'No report yet',
        'panel.loadingList': 'Reading…',
        'panel.offline': 'The updater host route did not answer',
        'panel.offlineDetail': 'Raw error: {reason}',
        'panel.retry': 'Retry',
        'panel.retrySource': 'Retry source',
        'panel.ignore': 'Ignore',
        'panel.ignoreAll': 'Ignore all',
        'panel.tierLabel': 'Tier {n}',
        'panel.tierHint.30': 'Highest priority',
        'panel.tierHint.20': 'Standard',
        'panel.tierHint.10': 'Low priority',
        'panel.tierTitle': 'Higher tier wins; when several sources carry the same plugin, the higher tier wins',
        'panel.pageSize': 'Per page',
        'panel.pageSizeN': '{n} rows',
        'panel.pageSizeTitle': 'How many plugins to show per page',
        'panel.prevPage': 'Previous',
        'panel.nextPage': 'Next',
        'panel.pageOf': 'Page {i} of {n}',
        'panel.sort': 'Sort',
        'panel.upgradeAll': 'Upgrade all',
        'panel.sort.default': 'Default (actionable first)',
        'panel.sort.name': 'Name',
        'panel.sort.install-new': 'Installed: newest first',
        'panel.sort.install-old': 'Installed: oldest first',
        'panel.sourceAgent': 'Fix for me',
        'panel.sourceAgentCopied': 'Copied',
        'panel.sourceAgentHint': 'Copy an instruction that lets DeepSeek diagnose this source.',
        'panel.ignoreHint': 'Hide this problem; restore it below',
        'panel.ignoreAllHint': 'Hide every current problem; restore them below',
        'panel.ignoredCount': '{n} ignored problem(s)',
        'panel.restoreIgnored': 'Show again',
        'panel.hostNeeds': 'Needs DSH {range} (running {current}); upgrade unavailable',
        'panel.hostBlocked': 'This Host does not satisfy the requirements; upgrade unavailable',
        'panel.retrying': 'Retrying…',
        'panel.refreshHint': 'New versions were installed; reload the page to use them.',
        'panel.refresh': 'Reload now',
        'panel.counts':
          '{checked} checked · {updated} updated · {current} current · {unknown} unchecked · {failed} problems',
        'panel.sourceReachable': 'reachable',
        'panel.sourceFailed': 'unreachable',
        'panel.sourceEntries': '{n} entries',
        'panel.sourceNoService': 'The market service is off, so plugin sources were not read.',
        'panel.detail': 'Show diagnostic ({n} chars)',
        'panel.detailTail': 'The host kept the last {n} characters of this diagnostic.',
        'panel.triggers.startup': 'startup check',
        'panel.triggers.interval': 'background check',
        'panel.triggers.panel': 'panel open',
        'panel.category.registry': 'Installed from a registry',
        'panel.category.local': 'Local links',
        'panel.category.git': 'Git copies',
        'panel.category.self': 'This plugin',
        'panel.categoryHint.registry': 'from npm',
        'panel.categoryHint.local': 'points at this machine',
        'panel.categoryHint.git': 'follows a repository',
        'panel.categoryHint.self': 'the one you installed',
        'origin.npm': 'npm',
        'origin.registry': 'npm',
        'origin.local': 'local',
        'origin.git': 'git',
        'origin.self': 'local',
        'row.optionalMissing': 'Optional dependency absent: {list} (only its extra feature is affected)',
        'row.depsHow': 'A missing dependency is a library the plugin expects the runtime to provide.',
        'row.depsWhy':
          'Plugins do not bundle these libraries; they require the runtime to provide them (peerDependencies). A missing required peer can break loading or the feature that calls it; a missing optional peer only disables that extra.',
        'row.depsCommand': 'Run in a terminal:',
        'row.depsCopy': 'Copy command',
        'row.depsCopied': 'Copied',
        'sync.title': 'Sync to another device',
        'sync.hint':
          'There is no cloud account: the setup travels as one JSON file. Export here, then import it on the other device — the mobile Web UI has the same panel.',
        'account.title': 'Account sync',
        'account.signedIn': 'Signed in: {id}',
        'account.signedOut': 'Not signed in',
        'account.unavailable': 'The account service is not available',
        'account.snapshot': 'Snapshot: {time} · {n} plugins',
        'account.noSnapshot': 'No snapshot saved for this account yet',
        'account.path': 'Stored at: {path}',
        'account.syncedBy': '{name} detected — devices sharing it see this snapshot automatically.',
        'account.notSynced':
          'No synced folder detected: this snapshot stays on this machine. Put that folder inside OneDrive/Nutstore and other devices will see it.',
        'account.noCloud': 'DSH has no cloud config storage — the snapshot is written locally and never uploaded.',
        'account.save': 'Save to account',
        'account.saved': 'Saved {n} plugins',
        'account.pull': 'Sync from account',
        'account.device': 'This device: {device}',
        'account.device.mobile': 'phone / tablet',
        'account.device.desktop': 'desktop',
        'account.selectAll': 'Select all',
        'account.clearAll': 'Clear all',
        'account.selected': '{n} selected',
        'account.confirm': 'Install {n} selected',
        'account.cancel': 'Cancel',
        'account.dismissed': 'Import cancelled. Below is the snapshot’s plugin list, all marked as not installed.',
        'account.reopen': 'Import again',
        'account.item.installed': 'installed',
        'account.item.missing': 'not installed',
        'account.item.incompatible': 'unsupported on this device',
        'account.installing': 'Installing {done}/{total}…',
        'account.result': 'Install result',
        'account.loadFailed': 'Could not read the account: {reason}',
        'account.applyFailed': 'Import failed: {reason}',
        'sync.section.code': 'Option 1 · sync code (recommended)',
        'sync.section.account': 'Option 2 · account snapshot',
        'sync.tab.code': 'Sync code',
        'sync.tab.account': 'Account snapshot',
        'code.title': 'Sync code / QR',
        'code.hint':
          'Generate one code, paste it on the other device — or scan it. No account, drive, or file needed.',
        'code.generate': 'Generate code',
        'code.copy': 'Copy',
        'code.copied': 'Copied',
        'code.copiedHint': 'Copied to the clipboard — paste it on the other device.',
        'code.copyFailed': 'The browser refused the clipboard. Use Copy, or select the text below manually.',
        'code.placeholder': 'Paste a sync code here (DSHU1-…)',
        'code.import': 'Import code',
        'code.importConfirm': 'Import',
        'code.importClose': 'Cancel import',
        'code.busy': 'Working…',
        'code.empty': 'Run a check first, so the code knows which plugins to carry.',
        'code.noCompression': 'This browser has no compression support; the code is longer but still works.',
        'code.result': 'Import result',
        'pick.localSource': 'source: local path',
        'pick.gitSource': 'source: repository',
        'pick.noRemote': 'no remote source · copy manually',
        'pick.agent': 'Install for me',
        'pick.agentHint': 'Copy an instruction that lets DeepSeek install this non-registry plugin on the target device.',
        'error.unauthorized': 'Session authentication failed: reopen the panel from the DSH window and reload. The updater only accepts a signed-in browser session.',
        'error.sessionUnavailable': 'The DSH session service is unavailable, so the updater refused this request (HTTP 503).',
        'sync.export': 'Export setup',
        'sync.import': 'Import setup',
        'sync.exported': 'Exported to: {path}',
        'sync.exportedClipboard': 'Setup content generated and copied to the clipboard (file write failed).',
        'sync.importing': 'Importing…',
        'sync.result': 'Import result',
        'sync.done': 'Import finished: {installed} installed · {present} already present · {failed} failed',
        'sync.present': 'already present',
        'sync.installed': 'installed',
        'sync.manual': 'local path, place it manually',
        'sync.failed': 'failed',
        'sync.error': 'Import failed: {reason}',
        'sync.empty': 'Run a check first, so the export knows which plugins to carry.',
        'sync.limit': 'Limit: this carries the plugin list and settings, not plugin data (sessions, keys, caches).',
        'sync.invalid': 'This file is not an updater setup document.',
        'sync.settingsOnly': 'That file is a settings file; its settings were applied (no plugin list).',
        'sync.unreadable': 'Could not read the file: {reason}',
        'settings.title': 'Background checks',
        'settings.autoCheck': 'Check on a schedule',
        'settings.autoCheckHint': 'While on, the schedule owns checks and opening the panel only shows the saved result. When off, opening checks a report older than 5 minutes; Check now always works.',
        'settings.interval': 'Interval',
        'settings.startup': 'Check once at startup',
        'settings.autoUpdate': 'Install new versions automatically',
        'settings.saving': 'Saving…',
        'settings.saved': 'Settings saved',
        'settings.minutes': '{n} min',
        'settings.hours': '{n} h',
        'action.upgrade': 'Upgrade',
        'action.upgradeBlocked': 'Upgrade unavailable',
        'action.uninstall': 'Uninstall',
        'action.uninstallArm': 'Confirm',
        'action.uninstallHint': 'Remove this plugin from the profile',
        'action.uninstallArmHint': 'Click again to uninstall; cancels in 5s',
        'action.repair': 'Repair',
        'action.deps': 'Install deps',
        'action.busy': 'Working…',
        'action.upToDate': 'Already newest; nothing to upgrade',
        'action.agent': 'Let DeepSeek fix it',
        'action.agentCopied': 'Copied — paste in a new chat',
        'action.agentHint': 'The instruction is on your clipboard; press Ctrl+N, then paste and send.',
        'sources.manage': 'Manage plugin sources',
        'sources.placeholder': 'https://example.com/index.json',
        'sources.add': 'Add source',
        'sources.remove': 'Remove',
        'sources.stale': 'Using the {time} snapshot (this read failed)',
        'sources.fetchedAt': 'Updated {time}',
        'sources.error': 'Source change failed: {reason}',
        'upgradeAll': 'Upgrade all',
        'upgradeAllWithCount': 'Upgrade all ({n})',
        'upgradeAllRunning': 'Upgrading {done}/{total}…',
        'upgradeAllDone': 'Upgrade all finished: {ok} succeeded · {failed} failed',
        'upgradeAllNone': 'Nothing to upgrade',
        'footer': 'v{version}',
        'row.depsMissing': 'Missing: {list}',
        'row.depsManual': 'not in the market; install it manually',
        'row.depsOk': 'Dependencies satisfied',
        'row.fiberFailed': '{n} extensions failed',
        'row.fiberOk': '{n} extensions loaded',
        'row.dshNeeds': 'needs DSH {range}',
        'action.updated': 'Updated {name} to {version}',
        'action.current': '{name} is already newest ({version})',
        'action.repaired': 'Remounted {n} extensions of {name}',
        'action.remounted': 'Remounted {name}',
        'action.installed': 'Installed {n} dependencies for {name}',
        'action.nothing': '{name} has nothing to install',
        'action.notInstallable': 'A dependency {name} needs is not in the market; install it manually',
        'action.failed': 'The action on {name} failed',
        'status.current': 'Up to date',
        'status.updated': 'Updated',
        'status.available': 'Update available',
        'status.skipped': 'Skipped',
        'status.unknown': 'Not checked',
        'status.failed': 'Failed',
        'status.ignored': 'Ignored',
        'note.self': 'Never updates itself',
        'note.self-auto': 'Updates and reloads itself when a release is available',
        'note.self-local': 'Local or custom install; its source files are never replaced',
        'note.self-updated': 'Updated and running the new version',
        'note.self-update-failed': 'Update did not finish; the original version is still running',
        'note.git': 'Follows its repository',
        'note.not-updatable': 'This install source cannot be checked automatically',
        'note.not-found': 'Not published on the source',
        'note.no-compatible-version': 'A newer version exists but is unusable',
        'note.incompatible-host': 'The newer release needs a newer DSH; skipped',
        'note.restart-required': 'Applies after a restart',
        'note.overridden': 'Overridden by a higher-priority layer',
        'note.auto-update-off': 'Automatic install is off',
        'note.deferred': 'Installs the next time this panel opens',
        'note.registry-network': 'Source request failed',
        'note.github-rate-limited': 'GitHub API rate-limited; will retry later',
        'note.api-unavailable': 'The running DSH lacks a required API; that action is disabled',
        'note.registry-error': 'Source lookup failed',
        'note.update-threw': 'Update failed',
        'note.alias-manual': 'npm alias install; upgrade manually',
        'note.version-ignored': 'This version is ignored and will not be installed automatically',
        'note.unverified-ignored': 'Unverified notice ignored; restore it from the expanded details',
        'note.checkpoint-failed': 'Could not save a restore point; the update was cancelled',
        'note.update-failed-restored': 'Update failed; the previous version was restored automatically',
        'note.recovery-needed': 'Update failed and automatic recovery did not finish; retry from a restore point',
        'note.restored-point': 'Restored from a local restore point; the plugin is running',
        'stage.registry': 'Source lookup',
        'stage.update': 'Update',
        'stage.self-update': 'Self-update',
        'stage.checkpoint': 'Saving restore point',
        'stage.recovery': 'Automatic recovery',
        'stage.list-bundles': 'Reading the plugin list',
        'stage.source-list': 'Reading plugin sources',
        'stage.source-index': 'Plugin source index',
        'stage.source-search': 'Searching a plugin source',
        'stage.service': 'Host service',
        'link.intro': 'About',
        'link.repository': 'Repo',
        'link.source': 'Source',
        'link.local': 'Local',
      },
    };

    let activeLocale = 'zh';
    const builtinCopy = (key, vars) => {
      const dict = COPY[activeLocale] ?? COPY.zh;
      const template = dict[key] ?? COPY.zh[key] ?? key;
      if (!vars) return template;
      return template.replace(/\{(\w+)\}/g, (whole, name) =>
        vars[name] === undefined ? whole : String(vars[name]),
      );
    };
    let translate = builtinCopy;

    /** Coerce any Host value into renderable text; objects never reach React raw. */
    const text = (value) => {
      if (value === null || value === undefined) return '';
      if (typeof value === 'string') return value;
      if (typeof value === 'number' || typeof value === 'boolean') return String(value);
      try {
        return JSON.stringify(value);
      } catch {
        return '';
      }
    };

    /** Pick the active language out of a localized field, falling back to any value. */
    const localized = (value) => {
      if (typeof value === 'string') return value;
      if (value && typeof value === 'object') {
        const preferred = value[activeLocale];
        if (typeof preferred === 'string') return preferred;
        for (const candidate of [value.zh, value.en, ...Object.values(value)]) {
          if (typeof candidate === 'string') return candidate;
        }
      }
      return '';
    };

    /** Strip terminal styling and carriage returns from captured diagnostics. */
    const plainDiagnostic = (value) =>
      text(value)
        .replace(/\u001b\[[0-9;]*m/g, '')
        .replace(/\r/g, '');

    // ------------------------------------------------------------ sync codes --

    /** Bytes to a URL-safe base64 string. */
    const bytesToCode = (bytes) => {
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    };

    /** URL-safe base64 back to bytes. */
    const codeToBytes = (value) => {
      const padded = String(value).replace(/-/g, '+').replace(/_/g, '/');
      const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      return bytes;
    };

    /** Compress when the runtime can; the caller falls back to the raw form. */
    const deflateBytes = async (bytes) => {
      if (typeof CompressionStream !== 'function') return null;
      try {
        const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
      } catch {
        return null;
      }
    };

    const inflateBytes = async (bytes) => {
      if (typeof DecompressionStream !== 'function') return null;
      try {
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
      } catch {
        return null;
      }
    };

    /** Whether a plugin declared by a sync code may run on this device. */
    const supportsDevice = (platform, device) => {
      const profiles = platform && Array.isArray(platform.profiles) ? platform.profiles : null;
      const client = platform && typeof platform.client === 'string' ? platform.client : null;
      if (!profiles && !client) return { ok: true, reason: '未声明平台' };
      if (device === 'mobile') {
        if (profiles && profiles.length > 0 && !profiles.includes('web')) {
          return { ok: false, reason: `仅桌面版（${profiles.join('/')}）` };
        }
        if (client === 'desktop') return { ok: false, reason: '仅桌面客户端' };
      }
      return { ok: true, reason: profiles ? profiles.join('/') : client };
    };

    /** The portable document a sync code carries. */
    const buildSyncDocument = () => ({
      format: 'dsh-updater/sync',
      version: 2,
      exportedAt: Date.now(),
      settings: store.settings ?? (store.report && store.report.settings) ?? undefined,
      plugins: (store.report && store.report.plugins ? store.report.plugins : [])
        .filter((row) => text(row.name) !== 'dsh-panel-updater')
        .map((row) => ({
          name: text(row.name),
          version: text(row.from) || null,
          spec: text(row.spec) || text(row.name),
          /** What another device can install this from, resolved by the Host. */
          remote: row.remote ?? null,
          platform: row.platform ?? null,
        })),
    });

    /** Turn the current setup into one pasteable code. */
    const makeSyncCode = async () => {
      const document = buildSyncDocument();
      if ((document.plugins ?? []).length === 0) throw new Error('先运行一次检查，才知道要带走哪些插件');
      const raw = new TextEncoder().encode(JSON.stringify(document));
      const packed = await deflateBytes(raw);
      return packed
        ? `DSHU1-${bytesToCode(packed)}`
        : `DSHU0-${bytesToCode(raw)}`;
    };

    /** Read a pasteable code back into a document. */
    const parseSyncCode = async (value) => {
      const input = String(value ?? '').trim();
      const match = /^DSHU([01])-([A-Za-z0-9_-]+)$/.exec(input);
      if (!match) throw new Error('这不是更新器生成的同步码（应以 DSHU1- 开头）');
      const bytes = codeToBytes(match[2]);
      const raw = match[1] === '1' ? await inflateBytes(bytes) : bytes;
      if (!raw) throw new Error('这段同步码解不开，可能被截断或浏览器不支持解压');
      let document;
      try {
        document = JSON.parse(new TextDecoder().decode(raw));
      } catch {
        throw new Error('同步码内容已损坏');
      }
      if (!document || document.format !== 'dsh-updater/sync') {
        throw new Error('同步码里不是更新器配置');
      }
      return document;
    };

    // ---------------------------------------------------------------- store --
    const store = {
      report: null,
      settled: null,
      error: null,
      errorSource: null,
      loading: false,
      retryingSources: false,
      settings: null,
      settingsSaving: false,
      actionBusy: null,
      lastAction: null,
      syncBusy: false,
      syncError: null,
      sourceBusy: false,
      sourceError: null,
      openError: null,
      openErrorPath: null,
      upgradeBusy: false,
      upgradeCancelBusy: false,
      /** Last Host install sequence observed by this page. */
      installSeqSeen: null,
      /** A package was really installed; reload once no transaction is running. */
      refreshPending: false,
      account: null,
      accountError: null,
      accountBusy: false,
      preview: null,
      previewDismissed: false,
      savedInfo: null,
      syncTab: 'code',
      syncCode: null,
      codeCopied: false,
      showImport: false,
      /** Rows per page in the plugin list; the card head offers 10/20/30. */
      pageSize: DEFAULT_PAGE_SIZE,
      page: 1,
      sortMode: 'default',
      /** Plugin names ticked for the bulk action. */
      selected: [],
      /** Bulk selection mode: row checkboxes only render while this is on. */
      pickMode: false,
      codeInput: '',
      codeBusy: false,
      codeDoc: null,
      exported: null,
      ackBusy: null,
      localeRevision: 0,
      listeners: new Set(),
    };

    /** Monotonic local sequence for GET /status; stale replies must never win. */
    let latestStatusRead = 0;
    /** Latest GET /account; an older reply must not overwrite a newer snapshot. */
    let latestAccountRead = 0;
    /** Bumped whenever a report is committed; in-flight status GETs go stale. */
    let reportEpoch = 0;

    /** True while the Host is executing an import or an account sync. */
    const applyRunning = (report) =>
      Boolean(report && ((report.sync && report.sync.running) || (report.accountSync && report.accountSync.running)));

    const emit = () => {
      for (const listener of Array.from(store.listeners)) {
        try {
          listener();
        } catch {
          /* one consumer must not break the others */
        }
      }
    };

    const commit = (patch) => {
      if (Object.prototype.hasOwnProperty.call(patch, 'report')) reportEpoch += 1;
      Object.assign(store, patch);
      const report = store.report;
      if (report && typeof report.installSeq === 'number' && Number.isFinite(report.installSeq)) {
        const seq = report.installSeq;
        if (store.installSeqSeen === null) store.installSeqSeen = seq;
        else if (seq > store.installSeqSeen) {
          store.installSeqSeen = seq;
          store.refreshPending = true;
        }
      }
      if (report && !report.running && ((report.plugins ?? []).length || (report.errors ?? []).length)) {
        store.settled = report;
      }
      if (report && report.settings) store.settings = report.settings;
      emit();
    };

    /**
     * Turn one failure into something the panel can show. A rejected session is
     * the one error a user can act on, and the Host's own wording ("unauthenticated
     * session") is English and technical, so it is mapped here.
     */
    const describe = (error) => {
      const status = error && error.status;
      if (status === 401) return translate('error.unauthorized');
      if (status === 503) return translate('error.sessionUnavailable');
      return error instanceof Error ? error.message : text(error);
    };

    /** Read JSON without letting a proxy HTML page masquerade as an empty report. */
    const readJson = async (response) => {
      try {
        const raw = await response.text();
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    };

    /** POST one JSON document and return the parsed answer. */
    const postJson = async (url, payload) => {
      const init = payload === undefined
        ? { method: 'POST' }
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          };
      const response = await fetch(url, init);
      const body = await readJson(response);
      if (!response.ok || !body?.ok) {
        const failure = new Error(
          text(body?.error) || (body ? `HTTP ${response.status}` : `服务器返回了无法解析的响应（HTTP ${response.status}）`),
        );
        failure.status = response.status;
        throw failure;
      }
      // Callers use this to tell "accepted (202)" from "already running (200)".
      body.httpStatus = response.status;
      return body;
    };

    /**
     * Fetch with a small backoff. The Host blocks its event loop while a check
     * runs, which can close an idle keep-alive socket exactly when the panel
     * asks for the next report; the request then fails at the socket level even
     * though the route is healthy. Only reads are retried — a POST may already
     * have been applied.
     */
    const fetchRead = async (url, init, attempts = 3) => {
      let lastError;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
          return await fetch(url, init);
        } catch (error) {
          lastError = error;
          await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
        }
      }
      throw lastError;
    };

    /** One GET of the current report. */
    const readStatus = async () => {
      const request = ++latestStatusRead;
      const epoch = reportEpoch;
      try {
        const response = await fetchRead(STATUS_URL, { headers: { accept: 'application/json' } });
        const body = await readJson(response);
        if (!response.ok || !body?.ok) {
          const failure = new Error(
            text(body?.error) || (body ? `HTTP ${response.status}` : `服务器返回了无法解析的响应（HTTP ${response.status}）`),
          );
          failure.status = response.status;
          throw failure;
        }
        if (request !== latestStatusRead || epoch !== reportEpoch) return null;
        const clear = store.errorSource === 'status' ? { error: null, errorSource: null } : {};
        commit({
          report: body.report,
          retryingSources: Boolean(body.report && body.report.retryingSources),
          ...clear,
        });
        return body.report;
      } catch (error) {
        if (request !== latestStatusRead || epoch !== reportEpoch) return null;
        commit({ error: describe(error), errorSource: 'status' });
        return null;
      }
    };

    /** One POST that runs the Host cycle and answers with its report. */
    const runCheck = async () => {
      if (store.loading) return store.report;
      if (store.report && store.report.running) {
        await readStatus();
        return store.report;
      }
      commit({ loading: true });
      try {
        const body = await postJson(CHECK_URL);
        const clear = store.errorSource === 'action' ? { error: null, errorSource: null } : {};
        commit({ report: body.report, ...clear });
        return body.report;
      } catch (error) {
        commit({ error: describe(error), errorSource: 'action' });
        return null;
      } finally {
        commit({ loading: false });
      }
    };

    /** Dismiss or restore one reported problem; the Host persists the choice. */
    const runAck = async (action, key) => {
      if (store.ackBusy) return;
      commit({ ackBusy: key });
      try {
        const body = await postJson(ACK_URL, { action, key });
        commit({ report: body.report, error: null, errorSource: null });
      } catch (error) {
        commit({ error: describe(error), errorSource: 'ack' });
      } finally {
        commit({ ackBusy: null });
      }
    };

    /** Re-read the plugin sources only; the Host answers before it finishes. */
    const runSourceRetry = async () => {
      if (store.retryingSources) return;
      commit({ retryingSources: true });
      try {
        const body = await postJson(RETRY_SOURCES_URL);
        const clear = store.errorSource === 'action' ? { error: null, errorSource: null } : {};
        commit({
          report: body.report,
          retryingSources: Boolean(body.report && body.report.retryingSources),
          ...clear,
        });
      } catch (error) {
        commit({ error: describe(error), errorSource: 'action', retryingSources: false });
      }
    };

    /** Upgrade, repair, or install the dependencies of one plugin. */
    const runAction = async (name, action, extra = {}) => {
      const key = `${name}:${action}`;
      if (store.actionBusy) return null;
      commit({ actionBusy: key, lastAction: null });
      try {
        const body = await postJson(ACTION_URL, { name, action, ...extra });
        const clear = store.errorSource === 'action' ? { error: null, errorSource: null } : {};
        const outcome = body.action ?? { ok: true, name, action };
        const settings = body.report?.settings ? { settings: body.report.settings } : {};
        commit({ report: body.report, ...settings, lastAction: { ...outcome, name: outcome.name ?? name, action, at: Date.now() }, ...clear });
        return outcome;
      } catch (error) {
        commit({ error: describe(error), errorSource: 'action' });
        return null;
      } finally {
        commit({ actionBusy: null });
      }
    };

    /** Save one settings patch; the Host re-arms its timer from it. */
    let settingsQueue = Promise.resolve();
    let settingsPending = 0;
    const updateSettings = async (patch) => {
      const previous = store.settings;
      const draft = { ...(store.settings ?? {}), ...patch };
      settingsPending += 1;
      commit({ settings: draft, settingsSaving: true });
      // Serialize writes so two quick toggles cannot land out of order and an
      // older response cannot visually undo the newer optimistic value.
      const task = settingsQueue.then(async () => {
        try {
          const body = await postJson(SETTINGS_URL, patch);
          settingsPending -= 1;
          const latest = settingsPending === 0;
          commit({
            report: body.report,
            settings: latest ? body.settings ?? body.report?.settings ?? store.settings : store.settings,
            settingsSaving: !latest,
          });
        } catch (error) {
          settingsPending -= 1;
          const latest = settingsPending === 0;
          let restored = previous ?? null;
          if (latest) {
            try {
              const response = await fetchRead(STATUS_URL, { headers: { accept: 'application/json' } });
              const status = await readJson(response);
              if (response.ok && status?.ok && status.report?.settings) restored = status.report.settings;
            } catch {
              /* fall back to the last settings this page saw */
            }
          }
          commit({
            settings: latest ? restored ?? store.settings : store.settings,
            error: describe(error),
            errorSource: 'action',
            settingsSaving: !latest,
          });
        }
      });
      settingsQueue = task.catch(() => {});
      return task;
    };

    /**
     * Build the setup document on the Host, then hand it to the browser as a
     * download; when that is unavailable the text goes to the clipboard and the
     * written path stays visible so the file can be found anyway.
     */
    const runExport = async () => {
      try {
        const response = await fetch(EXPORT_URL, { headers: { accept: 'application/json' } });
        const body = await response.json();
        if (!response.ok || !body?.ok) throw new Error(text(body?.error) || `HTTP ${response.status}`);
        const json = JSON.stringify(body.document, null, 2);
        let downloaded = false;
        try {
          const blob = new Blob([json], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = `dsh-updater-${new Date().toISOString().slice(0, 10)}.json`;
          document.body.appendChild(link);
          link.click();
          link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 4_000);
          downloaded = true;
        } catch {
          downloaded = false;
        }
        let copied = false;
        if (!downloaded) {
          try {
            await navigator.clipboard.writeText(json);
            copied = true;
          } catch {
            copied = false;
          }
        }
        commit({
          exported: { path: body.path ?? null, downloaded, copied, at: Date.now() },
          syncError: null,
        });
      } catch (error) {
        commit({ error: describe(error), errorSource: 'action' });
      }
    };

    /** Hand one parsed document to the Host; it installs in the background. */
    const runImportDocument = async (document) => {
      if (store.syncBusy) return;
      commit({ syncBusy: true, syncError: null });
      try {
        const body = await postJson(IMPORT_URL, { document });
        commit({ report: body.report });
      } catch (error) {
        commit({ syncError: describe(error), errorSource: 'action' });
      } finally {
        commit({ syncBusy: false });
      }
    };

    /** Build the instruction a fresh DeepSeek chat needs to finish the job. */
    const buildAgentPrompt = (row, profileDir) => {
      const name = text(row.name);
      const missing = Array.isArray(row.deps?.missing) ? row.deps.missing : [];
      const optionalMissing = Array.isArray(row.deps?.optionalMissing) ? row.deps.optionalMissing : [];
      const installed = text(row.from);
      const target = text(row.to);
      const canUpgrade = Boolean(target) && target !== installed;
      const failed = row.runtime?.failed ?? 0;
      const cd = profileDir ? `cd "${profileDir}"` : 'cd <DSH profile 目录>';
      const lines = [`请在这台机器上处理 DSH 插件「${name}」的问题，并确认结果。`];
      lines.push(
        `- 这里写的版本是生成这段文字时的快照（当前 ${installed || '未知'}${canUpgrade ? `，可升级到 ${target}` : ''}），执行前请先核对插件当前的实际版本。`,
        '- 只处理这一个插件：不要运行更新器的「检查」（那会顺带升级其它插件），也不要改动其它插件的版本。',
      );
      if (canUpgrade) {
        lines.push(
          `- 请在 profile 目录执行：`,
          `  ${cd}`,
          `  pnpm add ${name}@${target}`,
          '- 如果这是 npm 别名安装，请按包的原始名称升级。',
        );
      }
      if (missing.length > 0) {
        lines.push(
          `- 缺少必需依赖：${missing.join(', ')}。`,
          `- 安装方法：`,
          `  ${cd}`,
          `  pnpm add ${missing.join(' ')}`,
        );
      }
      if (optionalMissing.length > 0) {
        lines.push(
          `- 可选依赖未安装：${optionalMissing.join(', ')}（只影响对应的附加功能）。`,
          '- 如果需要启用这些附加功能，请安装：',
          `  ${cd}`,
          `  pnpm add ${optionalMissing.join(' ')}`,
          '- 如果用户不需要该附加功能，可以不装，并说明影响。',
        );
      }
      if (failed > 0) {
        lines.push(
          `- 有 ${failed} 个扩展未加载，请在 DSH 的「插件」页面把该插件关闭再打开，或重启 DSH。`,
        );
      }
      if (!canUpgrade && missing.length === 0 && optionalMissing.length === 0 && failed === 0) {
        lines.push(
          `- 当前版本 ${installed}，面板没有发现新版本；请确认它工作正常，如需要可到源页面核对最新版本。`,
        );
      }
      lines.push(
        '完成后请告诉我：执行了什么命令、是否成功、插件当前的实际版本、以及它是否恢复正常。',
        '回报时请说明磁盘上的实际版本，不要用这段文字里的快照版本作为依据。',
      '处理完成后回到更新器面板（重新打开即可）：报告超过 5 分钟会自动重新检查，看到的将是处理后的状态。',
      );
      return lines.join('\n');
    };

    /**
     * The instruction a new chat needs to diagnose one unreachable source. It asks
     * for the checks that actually explain the failure, not just "make it work".
     */
    const buildSourcePrompt = (row) => {
      const url = text(row.url);
      const reason = text(row.error) || (row.stale ? 'read failed; last good data is stale' : 'unreachable');
      return [
        `请排查一台机器上 DSH 插件源为什么不可用，并给出结论。`,
        ``,
        `- 源地址：${url}`,
        `- 更新器记录的失败原因：${reason}`,
        ``,
        `请依次确认：`,
        `1. 网络是否可达：curl -sS -m 10 -I "${url}" | head -n 1`,
        `2. 返回的是不是 JSON 索引：curl -sS -m 10 "${url}" | head -c 300`,
        `3. 是否需要 Referer / User-Agent / 鉴权，或地址已改路径`,
        `4. 如果确认该源已废弃，建议我在更新器里移除它`,
        ``,
        `完成后告诉我：根因、可执行的修复办法、以及你实际执行的命令与输出。`,
      ].join('\n');
    };

    /** Upgrade every row that has a known newer version, one after another. */
    const runUpgradeAll = async () => {
      if (store.upgradeBusy) return;
      const first = store.report;
      const before = Number(first && first.counts && first.counts.updated) || 0;
      const beforeSeq = Number(first && first.installSeq) || 0;
      commit({ upgradeBusy: true });
      try {
        const body = await postJson(UPGRADE_ALL_URL);
        if (body.report) commit({ report: body.report });
        // The Host answers 202 as soon as the batch has started. Keep the action
        // busy until every package operation is over: the reload effect waits on
        // this flag, so it can never refresh the page in the middle of a batch.
        const deadline = Date.now() + 20 * 60 * 1000;
        let latest = store.report;
        while (latest && latest.upgradeAll && latest.upgradeAll.running && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 700));
          const read = await readStatus();
          latest = read || store.report;
        }
        latest = store.report || latest;
        if (latest && latest.upgradeAll && latest.upgradeAll.running) {
          throw new Error('批量升级仍在后台进行，完成后会自动刷新页面。');
        }
        const afterSeq = Number(latest && latest.installSeq) || 0;
        const after = Number(latest && latest.counts && latest.counts.updated) || 0;
        const count = afterSeq >= beforeSeq ? Math.max(0, afterSeq - beforeSeq) : Math.max(0, after - before);
        commit({
          lastAction: count > 0 ? { ok: true, action: 'upgrade-all', name: '', status: 'updated', count, at: Date.now() } : null,
        });
      } catch (error) {
        commit({ error: describe(error), errorSource: 'action' });
      } finally {
        commit({ upgradeBusy: false });
      }
    };

    /**
     * Ask the Host to stop before its next plugin. The package operation which
     * already started is never killed; it finishes (or recovers) first.
     */
    const cancelUpgradeAll = async () => {
      if (store.upgradeCancelBusy) return;
      commit({ upgradeCancelBusy: true });
      try {
        const body = await postJson(UPGRADE_ALL_CANCEL_URL);
        if (body.report) commit({ report: body.report });
      } catch (error) {
        commit({ error: describe(error), errorSource: 'action' });
      } finally {
        commit({ upgradeCancelBusy: false });
      }
    };

    /** Copy the generated code to the clipboard. */
    const copySyncCode = async () => {
      if (!store.syncCode) return false;
      try {
        await navigator.clipboard.writeText(store.syncCode);
        commit({ codeCopied: true, accountError: null });
        return true;
      } catch (error) {
        commit({ codeCopied: false, accountError: describe(error) });
        return false;
      }
    };

    /** Generate the pasteable code for this machine. */
    const generateSyncCode = async () => {
      commit({ codeBusy: true, accountError: null });
      try {
        const code = await makeSyncCode();
        // The code goes straight into the clipboard so the user can paste it on
        // the other device; the textarea only appears when the browser refuses.
        let copied = false;
        try {
          await navigator.clipboard.writeText(code);
          copied = true;
        } catch {
          copied = false;
        }
        commit({ syncCode: code, codeCopied: copied });
      } catch (error) {
        commit({ accountError: describe(error) });
      } finally {
        commit({ codeBusy: false });
      }
    };

    /** Parse a pasted code into the same picker the account snapshot uses. */
    const importSyncCode = async () => {
      commit({ codeBusy: true, accountError: null });
      try {
        const document = await parseSyncCode(store.codeInput);
        const installed = new Set((store.report && store.report.plugins ? store.report.plugins : []).map((row) => text(row.name)));
        const items = (Array.isArray(document.plugins) ? document.plugins : []).map((plugin) => {
          const name = text(plugin.name);
          const original = text(plugin.spec) || name;
          const remote = plugin.remote && text(plugin.remote.spec) ? plugin.remote : null;
          const displaySpec = remote ? text(remote.spec) : original;
          const kind = remote
            ? text(remote.kind) || specKind(displaySpec)
            : specKind(original);
          const installSpec = remote
            ? displaySpec
            : specKind(original) === 'local'
              ? null
              : original;
          const support = supportsDevice(plugin.platform, DEVICE);
          return {
            name,
            version: text(plugin.version) || null,
            spec: original,
            displaySpec,
            kind,
            portable: Boolean(installSpec),
            installSpec,
            installed: installed.has(name),
            compatible: support.ok,
            compatReason: support.reason,
            local: specKind(original) === 'local',
          };
        });
        const selected = items
          .filter((item) => item.compatible && !item.installed && item.portable)
          .map((item) => item.name);
        commit({
          pickMode: false,
          codeDoc: document,
          preview: { source: 'code', items },
          previewDismissed: false,
          selected,
        });
      } catch (error) {
        commit({ accountError: describe(error) });
      } finally {
        commit({ codeBusy: false });
      }
    };

    /** Read the signed-in account and what its snapshot currently holds. */
    const refreshAccount = async () => {
      const request = ++latestAccountRead;
      try {
        const response = await fetchRead(ACCOUNT_URL, { headers: { accept: 'application/json' } });
        const body = await readJson(response);
        if (!response.ok || !body?.ok) {
          throw new Error(text(body?.error) || (body ? `HTTP ${response.status}` : `服务器返回了无法解析的响应（HTTP ${response.status}）`));
        }
        if (request !== latestAccountRead) return;
        commit({ account: body, accountError: null });
      } catch (error) {
        if (request !== latestAccountRead) return;
        commit({ accountError: describe(error) });
      }
    };

    /** Write this machine's plugin list into the account snapshot. */
    const saveAccount = async () => {
      if (store.accountBusy || applyRunning(store.report)) return;
      commit({ accountBusy: true, accountError: null });
      try {
        const body = await postJson(ACCOUNT_SAVE_URL);
        commit({ savedInfo: { count: body.count, at: body.savedAt } });
        await refreshAccount();
      } catch (error) {
        commit({ accountError: describe(error) });
      } finally {
        commit({ accountBusy: false });
      }
    };

    /** Fetch the snapshot and open the picker for the current device. */
    const openAccountPreview = async () => {
      if (store.accountBusy || applyRunning(store.report)) return;
      commit({ accountBusy: true, accountError: null });
      try {
        const response = await fetchRead(`${ACCOUNT_PREVIEW_URL}?device=${DEVICE}`, {
          headers: { accept: 'application/json' },
        });
        const body = await readJson(response);
        if (!response.ok || !body?.ok) {
          throw new Error(text(body?.error) || (body ? `HTTP ${response.status}` : `服务器返回了无法解析的响应（HTTP ${response.status}）`));
        }
        const items = Array.isArray(body.items) ? body.items : [];
        // Preselect exactly what this device can install right now.
        const selected = items
          .filter((item) => item.compatible && !item.installed && !item.local && item.portable !== false)
          .map((item) => item.name);
        commit({ pickMode: false, preview: body, previewDismissed: false, selected });
      } catch (error) {
        commit({ accountError: describe(error) });
      } finally {
        commit({ accountBusy: false });
      }
    };

    /** Toggle one plugin in the picker. */
    const toggleSelected = (name) => {
      const current = new Set(store.selected);
      if (current.has(name)) current.delete(name);
      else current.add(name);
      commit({ selected: Array.from(current) });
    };

    /** Select every installable item, or none. */
    const selectAllPreview = (on) => {
      const items = (store.preview && store.preview.items) || [];
      commit({
        selected: on
          ? items.filter((item) => item.compatible && !item.installed && !item.local && item.portable !== false).map((item) => item.name)
          : [],
      });
    };

    const summarizeApply = (operation) => {
      const list = Array.isArray(operation?.items) ? operation.items : [];
      const counts = { installed: 0, present: 0, failed: 0, skipped: 0, manual: 0 };
      for (const item of list) {
        const key = text(item && item.status);
        if (Object.prototype.hasOwnProperty.call(counts, key)) counts[key] += 1;
        else if (key) counts.failed += 1;
      }
      if (operation?.error) return { ...counts, ok: false, text: `同步未完成：${text(operation.error)}` };
      const notes = [];
      if (counts.failed) notes.push(`${counts.failed} 个失败`);
      if (counts.skipped) notes.push(`${counts.skipped} 个不兼容已跳过`);
      if (counts.manual) notes.push(`${counts.manual} 个需手动处理`);
      const parts = [`实际安装 ${counts.installed} 个`];
      if (counts.present) parts.push(`${counts.present} 个已存在`);
      if (notes.length) parts.push(notes.join('、'));
      const badReasons = list
        .filter((item) => item && item.reason && ['failed', 'skipped', 'manual'].includes(text(item.status)))
        .slice(0, 2)
        .map((item) => `${text(item.name)}：${text(item.reason)}`);
      const summary = `${parts.join('，')}${badReasons.length ? `（${badReasons.join('；')}）` : ''}`;
      return { ...counts, ok: counts.failed === 0 && counts.skipped === 0 && counts.manual === 0, text: `同步完成：${summary}` };
    };

    const waitForApply = async (kind) => {
      const deadline = Date.now() + 10 * 60 * 1000;
      let current = store.report;
      while (Date.now() < deadline && current && current[kind] && current[kind].running) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        const next = await readStatus();
        const latest = next || store.report;
        if (latest) current = latest;
      }
      const operation = current && current[kind];
      if (!operation) return { ok: true, pending: true, text: '同步已提交，但还没有返回结果；完成后状态会自动刷新，请稍后回来查看。' };
      if (operation.running) return { ok: true, pending: true, text: '同步仍在后台运行；完成后状态会自动刷新，请稍后回来查看结果。' };
      return summarizeApply(operation);
    };

    /** Install the selected plugins, from the account snapshot or from a code. */
    const applySelected = async () => {
      if (store.selected.length === 0) return false;
      if (store.accountBusy) return null;
      if (applyRunning(store.report)) {
        return { ok: true, pending: true, text: '已有同步任务正在运行；完成后状态会自动刷新，请稍后回来查看结果。' };
      }
      const fromCode = Boolean(store.preview && store.preview.source === 'code');
      const kind = fromCode ? 'sync' : 'accountSync';
      commit({ accountBusy: true, accountError: null });
      try {
        let body;
        if (fromCode) {
          const chosen = new Set(store.selected);
          const source = store.codeDoc || {};
          const document = {
            format: 'dsh-updater/sync',
            version: 2,
            exportedAt: Date.now(),
            settings: source.settings,
            plugins: (Array.isArray(source.plugins) ? source.plugins : [])
              .filter((plugin) => chosen.has(text(plugin.name)))
              .map((plugin) => {
                // Send the resolved remote source, not this machine's local path.
                const remote = plugin.remote && text(plugin.remote.spec) ? text(plugin.remote.spec) : null;
                const spec = remote ?? text(plugin.spec);
                return { ...plugin, spec };
              }),
          };
          body = await postJson(IMPORT_URL, { document });
        } else {
          body = await postJson(ACCOUNT_APPLY_URL, { names: store.selected, device: DEVICE });
        }
        const report = body && body.report ? body.report : null;
        const operation = report && report[kind] ? report[kind] : null;
        if (Number(body && body.httpStatus) !== 202) {
          // HTTP 200: the Host did not queue this request (a transaction is
          // already running). Keep the picker and selection for a retry and
          // report it as a running task, not as a failure.
          const message = '已有同步任务正在运行，本次未提交；完成后会自动刷新，请稍后重试。';
          commit({ ...(report ? { report } : {}), accountError: null });
          return { ok: true, pending: true, started: false, text: message };
        }
        if (!report) {
          const message = '同步已提交，但服务器没有返回进度；完成后状态会自动刷新。';
          commit({
            preview: null,
            previewDismissed: false,
            selected: [],
            accountError: null,
            ...(fromCode ? { codeDoc: null, codeInput: '' } : {}),
          });
          return { ok: true, pending: true, started: false, text: message };
        }
        if (operation && !operation.running && operation.error) {
          const message = `同步未完成：${text(operation.error)}`;
          commit({ report, accountError: message });
          return { ok: false, started: false, text: message };
        }
        commit({
          report,
          preview: null,
          previewDismissed: false,
          selected: [],
          ...(fromCode ? { codeDoc: null, codeInput: '' } : {}),
        });
        return await waitForApply(kind);
      } catch (error) {
        const message = describe(error);
        commit({ accountError: message });
        return { ok: false, text: message };
      } finally {
        commit({ accountBusy: false });
      }
    };

    /** Ask the Host to reveal a local path in the system file manager. */
    const runOpenPath = async (path) => {
      try {
        await postJson(OPEN_URL, { path });
        commit({ openError: null, openErrorPath: null });
      } catch (error) {
        commit({ openError: describe(error), openErrorPath: path });
      }
    };

    /** Add or remove one plugin source; the Host re-reads the list. */
    const runSourceManage = async (action, payload = {}) => {
      commit({ sourceBusy: true, sourceError: null });
      try {
        const request = typeof payload === 'string' ? { action, url: payload } : { action, ...payload };
        const body = await postJson(SOURCES_URL, request);
        commit({ report: body.report });
        return body;
      } catch (error) {
        commit({ sourceError: describe(error) });
        return null;
      } finally {
        commit({ sourceBusy: false });
      }
    };

    /** Subscribe a component to the store. */
    function useStore() {      const [, setTick] = React.useState(0);
      React.useEffect(() => {
        const listener = () => setTick((value) => value + 1);
        store.listeners.add(listener);
        return () => {
          store.listeners.delete(listener);
        };
      }, []);
      return store;
    }

    /** Relative timestamp for the header, with the exact time in the tooltip. */
    const formatWhen = (value) => {
      if (!value) return translate('panel.never');
      const diff = Date.now() - value;
      if (diff < 60_000) return translate('panel.justNow');
      const minutes = Math.round(diff / 60_000);
      if (minutes < 60) return translate('panel.minutesAgo', { n: minutes });
      const hours = Math.round(minutes / 60);
      if (hours < 24) return translate('panel.hoursAgo', { n: hours });
      try {
        return new Date(value).toLocaleString(activeLocale === 'zh' ? 'zh-CN' : 'en-US');
      } catch {
        return String(value);
      }
    };

    /** Clock-only timestamp for source rows. */
    const formatClock = (value) => {
      if (!value) return '—';
      try {
        return new Date(value).toLocaleTimeString(activeLocale === 'zh' ? 'zh-CN' : 'en-US', {
          hour: '2-digit',
          minute: '2-digit',
        });
      } catch {
        return String(value);
      }
    };

    /** Where a plugin came from, used for ordering and labels in the picker. */
    const specKind = (spec) => {
      const value = text(spec);
      if (/^(file|link):/i.test(value)) return 'local';
      if (/^(git\+|git:|https?:\/\/[^\s]*\.git|git@)/i.test(value)) return 'git';
      return 'registry';
    };

    /**
     * Ranking inside the picker. A plugin with no remote source comes first
     * because it needs a human decision; then plugins whose current install came
     * from a local path but which do have a source, then git, then registry.
     */
    const sortPickerItems = (items) =>
      [...items].sort((left, right) => {
        const rank = (item) => {
          if (!item.portable) return 0;
          const kind = item.kind || specKind(item.spec);
          if (kind === 'local') return 1;
          if (kind === 'git') return 2;
          return 3;
        };
        const delta = rank(left) - rank(right);
        if (delta !== 0) return delta;
        if (Boolean(left.installed) !== Boolean(right.installed)) return left.installed ? -1 : 1;
        return text(left.name).localeCompare(text(right.name));
      });

    /** Shorten a long install spec for a single row while keeping it in the title. */
    const shorten = (value, limit = 34) => {
      const input = text(value);
      return input.length <= limit ? input : `${input.slice(0, limit - 1)}…`;
    };

    /** One line describing a picker row's state, including where it came from. */
    const pickerState = (item) => {
      const kind = item.kind || specKind(item.spec);
      const origin =
        kind === 'local'
          ? translate('pick.localSource')
          : kind === 'git'
            ? translate('pick.gitSource')
            : '';
      if (!item.compatible) {
        return { label: translate('account.item.incompatible'), tone: 'dshu-pick-bad' };
      }
      if (!item.installed && !item.portable) {
        return { label: translate('pick.noRemote'), tone: 'dshu-pick-bad' };
      }
      if (item.installed) {
        return {
          label: origin
            ? `${translate('account.item.installed')} · ${origin}`
            : translate('account.item.installed'),
          tone: origin ? 'dshu-pick-warn' : 'dshu-pick-good',
        };
      }
      return {
        label: origin
          ? `${translate('account.item.missing')} · ${origin}`
          : translate('account.item.missing'),
        tone: origin ? 'dshu-pick-warn' : '',
      };
    };

    /** The instruction a new chat needs to install one non-cloud plugin here. */
    const buildInstallPrompt = (item, profileDir) => {
      const name = text(item.name);
      const spec = text(item.displaySpec || item.installSpec || item.spec) || name;
      const kind = item.kind || specKind(spec);
      const cd = profileDir ? `cd "${profileDir}"` : 'cd <DSH profile 目录>';
      const lines = [`请在这台机器上安装 DSH 插件「${name}」，并确认它能正常加载。`];
      lines.push(`- 安装来源：${spec}`);
      if (item.portable) {
        lines.push('- 这个源是可远程获取的，直接安装即可。');
      } else if (kind === 'local') {
        lines.push(
          '- 这个插件在本机是本地路径安装，且没有找到可用的远程源。',
          '  请让用户把该目录或 tgz 复制到本机，或提供仓库地址后再安装。',
        );
      }
      lines.push('- 参考命令：', `  ${cd}`, `  pnpm add ${spec}`, '完成后运行一次更新器的检查并告诉我结果。');
      return lines.join('\n');
    };
    const shownStatus = (row) => {
      const status = text(row?.status) || 'current';
      if ((row?.runtime?.failed ?? 0) > 0) return 'failed';
      if (UNVERIFIED_NOTES.has(row?.note)) return 'unknown';
      // Background updates can be off temporarily (auto-update-off) or for
      // one cycle (deferred). A known newer version is still actionable by
      // hand, so it must not inherit the dim "skipped" state.
      const newer = text(row?.to) && text(row?.to) !== text(row?.from);
      // Releasing a held version restores its updater prompt. Be defensive
      // with reports produced by older Hosts that marked it "current".
      if (status === 'current' && newer) return 'available';
      if (status === 'skipped' && newer && ['auto-update-off', 'deferred'].includes(text(row?.note))) return 'available';
      return status;
    };

    /**
     * Ranking inside one category: whatever the user has to act on comes first,
     * in the same order the panel offers the fix — a failed extension, then an
     * available upgrade, then any dependency gap (required or optional), then the
     * alias that can only be upgraded by hand. Quiet rows sink to the bottom.
     */
    const statusRank = (row) => {
      if ((row?.runtime?.failed ?? 0) > 0) return 0;
      const upgrade = text(row?.to) && text(row?.to) !== text(row?.from);
      if (upgrade) return 1;
      const gaps =
        (Array.isArray(row?.deps?.missing) ? row.deps.missing.length : 0) +
        (Array.isArray(row?.deps?.optionalMissing) ? row.deps.optionalMissing.length : 0);
      if (gaps > 0) return 2;
      if (text(row?.note) === 'alias-manual') return 3;
      const status = shownStatus(row);
      if (status === 'failed') return 0;
      if (status === 'unknown') return 4;
      if (status === 'updated') return 5;
      if (status === 'skipped') return 6;
      return 7;
    };

    /** One human line describing a finished per-plugin action. */
    const describeAction = (action, name) => {
      if (!action) return '';
      if (!action.ok) return translate('action.failed', { name });
      if (action.status === 'updated') return translate('action.updated', { name, version: text(action.to) });
      if (action.status === 'current') return translate('action.current', { name, version: text(action.version) });
      if (action.status === 'repaired') return translate('action.repaired', { name, n: (action.rows ?? []).length });
      if (action.status === 'remounted') return translate('action.remounted', { name });
      if (action.status === 'installed') return translate('action.installed', { name, n: (action.rows ?? []).length });
      if (action.status === 'nothing-to-install') return translate('action.nothing', { name });
      if (action.status === 'not-installable') return translate('action.notInstallable', { name });
      return translate('action.failed', { name });
    };

    // --------------------------------------------------------------- visuals --
    const CSS = `
.dshu-page {
      --dshu-fg: var(--dsw-alias-label-primary, #f1f2f4);
      --dshu-fg-2: #c9ccd3;
      --dshu-dim: #8b919e;
      --dshu-faint: #666c79;
      --dshu-accent: #6574ff;
      --dshu-accent-hi: #8492ff;
      --dshu-accent-text: #b8c3ff;
      --dshu-good: #3ecf84;
      --dshu-good-text: #6ee7a0;
      --dshu-bad: #f87171;
      --dshu-warn: #f5a524;
      --dshu-warn-text: #fbbf5c;
      --dshu-card: #1b1d22;
      --dshu-card-2: #202329;
      --dshu-detail: #22252c;
      --dshu-sheet: #1c1f25;
      --dshu-line: rgba(255, 255, 255, 0.075);
      --dshu-line-2: rgba(255, 255, 255, 0.13);
      --dshu-hover: rgba(255, 255, 255, 0.026);
      --dshu-open: rgba(101, 116, 255, 0.07);
      --dshu-bg: radial-gradient(ellipse 70% 330px at 16% 0%, rgba(85, 100, 255, 0.11), transparent 72%), #151619;
      color: var(--dshu-fg);
      color-scheme: dark;
      box-sizing: border-box;
      width: 100%;
      max-width: 1120px;
      margin: 0 auto;
      padding: 30px 44px 34px;
      position: relative;
      font-family: inherit;
      font-size: 13px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    .dshu-page[data-scheme='light'] {
      --dshu-fg: #1b2029;
      --dshu-fg-2: #3d4654;
      --dshu-dim: #697386;
      --dshu-faint: #8b94a5;
      --dshu-accent: #5566f2;
      --dshu-accent-hi: #4354e6;
      --dshu-accent-text: #3447cc;
      --dshu-good: #17a35a;
      --dshu-good-text: #15803d;
      --dshu-bad: #dc2626;
      --dshu-warn: #d98513;
      --dshu-warn-text: #b45309;
      --dshu-card: #ffffff;
      --dshu-card-2: #f5f7fb;
      --dshu-detail: #f4f6fa;
      --dshu-sheet: #ffffff;
      --dshu-line: rgba(15, 23, 42, 0.085);
      --dshu-line-2: rgba(15, 23, 42, 0.15);
      --dshu-hover: rgba(15, 23, 42, 0.025);
      --dshu-open: rgba(85, 102, 242, 0.06);
      --dshu-bg: radial-gradient(ellipse 70% 330px at 16% 0%, rgba(85, 102, 242, 0.1), transparent 72%), #f2f4f8;
      color-scheme: light;
    }
    .dshu-page *, .dshu-page *::before, .dshu-page *::after { box-sizing: border-box; }
    .dshu-page button, .dshu-page select, .dshu-page textarea, .dshu-page input { font: inherit; }
    .dshu-page button { cursor: pointer; }
    .dshu-page button:disabled { cursor: default; opacity: 0.45; }
    .dshu-page button:focus-visible, .dshu-page select:focus-visible, .dshu-page textarea:focus-visible {
      outline: 2px solid var(--dshu-accent-hi);
      outline-offset: 2px;
    }
    .dshu-page[hidden], .dshu-page [hidden] { display: none !important; }
    .dsu-shell { background: var(--dshu-bg); border-radius: 18px; padding: 2px 0 4px; }

    /* ------------------------------------------------------------- header */
    .dsu-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; }
    .dsu-head-left { display: flex; align-items: flex-start; gap: 13px; min-width: 0; }
    .dsu-mark { flex: none; width: 34px; height: 34px; display: grid; place-items: center; color: var(--dshu-fg); margin-top: 1px; }
    .dsu-mark svg { width: 31px; height: 31px; display: block; }
    .dsu-h1 { margin: 0; font-size: 31px; line-height: 1.2; font-weight: 760; letter-spacing: 0.01em; color: var(--dshu-fg); }
    .dsu-sub { margin: 5px 0 0; font-size: 12.5px; color: var(--dshu-dim); line-height: 1.5; }
    .dsu-head-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; min-height: 34px; }
    .dsu-last { font-size: 11.5px; color: var(--dshu-dim); margin-right: 5px; white-space: nowrap; }
    .dsu-btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      height: 32px; padding: 0 12px; border-radius: 10px; white-space: nowrap;
      border: 1px solid var(--dshu-line-2); background: rgba(255, 255, 255, 0.045); color: var(--dshu-fg);
      font-size: 12.5px; font-weight: 560; line-height: 1; transition: background 0.14s, border-color 0.14s, color 0.14s, transform 0.14s;
    }
    .dshu-page[data-scheme='light'] .dsu-btn { background: #ffffff; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04); }
    .dsu-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.085); border-color: rgba(255, 255, 255, 0.2); }
    .dshu-page[data-scheme='light'] .dsu-btn:hover:not(:disabled) { background: #f6f8fc; border-color: rgba(15, 23, 42, 0.2); }
    .dsu-btn:active:not(:disabled) { transform: translateY(1px); }
    .dsu-btn svg { width: 14px; height: 14px; flex: none; }
    .dsu-btn-accent { background: var(--dshu-accent); border-color: transparent; color: #ffffff; font-weight: 640; box-shadow: 0 5px 16px rgba(74, 91, 240, 0.26); }
    .dsu-btn-accent:hover:not(:disabled) { background: var(--dshu-accent-hi); border-color: transparent; }
    .dshu-page[data-scheme='light'] .dsu-btn-accent { background: var(--dshu-accent); color: #ffffff; }
    .dshu-btn-soft { background: rgba(255, 255, 255, 0.05); }
    .dsu-btn-danger { color: #ffb1b1; border-color: rgba(248, 113, 113, 0.36); background: rgba(248, 113, 113, 0.08); }
    .dshu-page[data-scheme='light'] .dsu-btn-danger { color: #b91c1c; background: #fff5f5; box-shadow: none; }
    .dsu-btn-danger[aria-pressed='true'] { background: rgba(248, 113, 113, 0.2); color: #ffd0d0; }
    .dsu-btn-up { height: 28px; padding: 0 11px; color: var(--dshu-accent-text); border-color: rgba(101, 116, 255, 0.44); background: rgba(101, 116, 255, 0.15); border-radius: 8px; font-size: 12px; font-weight: 620; }
    .dsu-btn-up:hover:not(:disabled) { background: rgba(101, 116, 255, 0.26); border-color: rgba(132, 146, 255, 0.7); }
    .dshu-page[data-scheme='light'] .dsu-btn-up { background: #eef1ff; color: #3447cc; box-shadow: none; }
    .dsu-btn-repair { height: 28px; padding: 0 11px; color: var(--dshu-warn-text); border-color: rgba(245, 165, 36, 0.44); background: rgba(245, 165, 36, 0.12); border-radius: 8px; font-size: 12px; font-weight: 620; }
    .dsu-btn-repair:hover:not(:disabled) { background: rgba(245, 165, 36, 0.22); }
    .dshu-page[data-scheme='light'] .dsu-btn-repair { background: #fff8e8; box-shadow: none; }
    .dsu-ic { width: 14px; height: 14px; display: inline-block; vertical-align: middle; flex: none; }

    /* --------------------------------------------------------- filter bar */
    .dsu-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px 16px; flex-wrap: wrap; margin: 19px 0 12px; }
    .dsu-filters { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
    .dsu-chip {
      display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 12px; border-radius: 999px;
      border: 1px solid var(--dshu-line); background: rgba(255, 255, 255, 0.03); color: var(--dshu-fg-2);
      font-size: 12px; line-height: 1; white-space: nowrap; transition: all 0.14s;
    }
    .dshu-page[data-scheme='light'] .dsu-chip { background: #ffffff; }
    .dsu-chip b { font-weight: 650; font-variant-numeric: tabular-nums; color: var(--dshu-fg); margin-left: 1px; }
    .dsu-chip:hover { border-color: var(--dshu-line-2); background: rgba(255, 255, 255, 0.055); }
    .dsu-page[data-scheme='light'] .dsu-chip:hover { background: #f7f8fc; }
    .dsu-chip.on { background: rgba(101, 116, 255, 0.2); border-color: rgba(124, 138, 255, 0.62); color: #f0f2ff; box-shadow: inset 0 0 0 1px rgba(124, 138, 255, 0.08); }
    .dshu-page[data-scheme='light'] .dsu-chip.on { background: #e9edff; color: #2738b8; border-color: rgba(67, 84, 230, 0.45); }
    .dsu-chip.on b { color: inherit; }
    .dsu-dot { width: 6px; height: 6px; border-radius: 50%; display: inline-block; flex: none; background: var(--dshu-dim); }
    .dsu-dot.accent { background: var(--dshu-accent-hi); }
    .dsu-dot.bad { background: var(--dshu-bad); }
    .dsu-dot.good { background: var(--dshu-good); }
    .dsu-dot.warn { background: var(--dshu-warn); }
    .dsu-bar-right { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; margin-left: auto; }
    .dsu-pick { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; color: var(--dshu-dim); white-space: nowrap; }
    .dsu-select {
      height: 30px; padding: 0 26px 0 10px; border-radius: 8px; border: 1px solid var(--dshu-line-2);
      background-color: var(--dshu-card-2); color: var(--dshu-fg); font-size: 12px; max-width: 190px;
      background-image: linear-gradient(45deg, transparent 50%, var(--dshu-dim) 50%), linear-gradient(135deg, var(--dshu-dim) 50%, transparent 50%);
      background-position: calc(100% - 13px) 13px, calc(100% - 9px) 13px; background-size: 4px 4px, 4px 4px; background-repeat: no-repeat;
      appearance: none; -webkit-appearance: none;
    }
    .dsu-bar .dsu-btn { height: 30px; }

    /* ---------------------------------------------------------------- card */
    .dsu-card { background: var(--dshu-card); border: 1px solid var(--dshu-line); border-radius: 14px; overflow: hidden; box-shadow: 0 18px 42px rgba(0, 0, 0, 0.17); }
    .dshu-page[data-scheme='light'] .dsu-card { box-shadow: 0 14px 36px rgba(30, 41, 80, 0.07); }
    .dsu-list-head, .dsu-row {
      display: grid; grid-template-columns: 20px 74px 130px 150px 98px; column-gap: 14px; align-items: center;
    }
    .dsu-list-head { grid-template-columns: 20px minmax(0, 1fr) 86px 136px 154px 98px; padding: 11px 18px; border-bottom: 1px solid var(--dshu-line); background: rgba(255, 255, 255, 0.012); }
    .dsu-th { font-size: 12.5px; font-weight: 680; color: #e8eaf0; letter-spacing: 0.04em; white-space: nowrap; }
    .dshu-page[data-scheme='light'] .dsu-th { color: #283040; }
    .dsu-th.right { text-align: right; }
    .dsu-check { width: 14px; height: 14px; margin: 0; accent-color: var(--dshu-accent); cursor: pointer; border-radius: 4px; }
    .dsu-check:disabled { cursor: default; opacity: 0.35; }
    .dsu-group-head { display: flex; align-items: baseline; gap: 0; padding: 10px 18px 7px; font-size: 12.5px; font-weight: 670; color: #e9ebf1; border-top: 1px solid var(--dshu-line); }
    .dsu-group:first-of-type .dsu-group-head { border-top: none; }
    .dshu-page[data-scheme='light'] .dsu-group-head { color: #273040; }
    .dsu-group-count { margin-left: 5px; font-weight: 560; color: var(--dshu-dim); font-variant-numeric: tabular-nums; }
    .dsu-group-note { margin-left: 9px; font-size: 11.5px; font-weight: 450; color: var(--dshu-faint); }

    .dsu-row { position: relative; padding: 9px 18px; min-height: 45px; border-top: 1px solid transparent; cursor: pointer; transition: background 0.12s; }
    .dsu-row:hover { background: var(--dshu-hover); }
    .dsu-row.open { background: var(--dshu-open); }
    .dsu-row.busy { opacity: 0.72; }
    .dsu-row.quiet .dsu-name { font-weight: 480; color: var(--dshu-fg-2); }
    .dsu-cell-name { display: flex; align-items: center; gap: 7px; min-width: 0; }
    .dsu-chev { width: 20px; height: 22px; padding: 0; display: grid; place-items: center; border: none; background: transparent; color: var(--dshu-faint); flex: none; }
    .dsu-chev svg { width: 12px; height: 12px; transition: transform 0.15s; }
    .dsu-row.open .dsu-chev { color: var(--dshu-accent-text); }
    .dsu-row.open .dsu-chev svg { transform: rotate(90deg); }
    .dsu-origin { flex: none; font-size: 10px; line-height: 1.6; padding: 1px 6px; border-radius: 5px; background: rgba(255, 255, 255, 0.065); border: 1px solid rgba(255, 255, 255, 0.04); color: var(--dshu-dim); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; letter-spacing: 0.01em; }
    .dshu-page[data-scheme='light'] .dsu-origin { background: #eef1f6; border-color: rgba(15, 23, 42, 0.05); color: #5e697b; }
    .dsu-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 610; color: var(--dshu-fg); letter-spacing: 0.005em; }
    .dsu-health { font-size: 11.5px; color: var(--dshu-good-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
    .dsu-health.good { color: var(--dshu-good-text); opacity: 0.88; }
    .dsu-health.bad { color: var(--dshu-bad); font-weight: 580; }
    .dsu-vers { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; color: var(--dshu-fg-2); }
    .dsu-vers .cur { color: var(--dshu-fg-2); }
    .dsu-vers .arr { color: var(--dshu-faint); font-size: 11px; }
    .dsu-vers .to { color: var(--dshu-accent-text); font-weight: 650; }
    .dsu-status { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; min-width: 0; }
    .dsu-sline { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; line-height: 1.5; white-space: nowrap; max-width: 100%; color: var(--dshu-fg-2); }
    .dsu-sline .txt { overflow: hidden; text-overflow: ellipsis; }
    .dsu-status.tone-good .dsu-sline { color: #c8cede; }
    .dshu-page[data-scheme='light'] .dsu-status.tone-good .dsu-sline { color: #3d4758; }
    .dsu-status.tone-accent .dsu-sline { color: var(--dshu-accent-text); font-weight: 560; }
    .dsu-status.tone-bad .dsu-sline { color: #ff9c9c; }
    .dshu-page[data-scheme='light'] .dsu-status.tone-bad .dsu-sline { color: #c02626; }
    .dsu-status.tone-warn .dsu-sline { color: var(--dshu-warn-text); }
    .dsu-status.tone-dim .dsu-sline { color: var(--dshu-dim); }
    .dsu-snote { padding-left: 13px; font-size: 11px; line-height: 1.42; color: var(--dshu-dim); overflow-wrap: anywhere; }
    .dsu-ops { display: flex; align-items: center; justify-content: flex-end; gap: 4px; min-width: 0; }
    .dsu-more { width: 26px; height: 26px; display: grid; place-items: center; border: none; background: transparent; color: var(--dshu-dim); border-radius: 7px; padding: 0; }
    .dsu-more:hover { background: rgba(255, 255, 255, 0.075); color: var(--dshu-fg); }
    .dsu-more svg { width: 15px; height: 15px; }
    .dsu-none { color: var(--dshu-faint); font-size: 13px; letter-spacing: 0.08em; padding-right: 3px; user-select: none; }

    /* ------------------------------------------------------------ expanded */
    .dsu-detail { margin: -1px 18px 11px 56px; padding: 12px 15px 13px; border-radius: 11px; border: 1px solid var(--dshu-line); background: var(--dshu-detail); cursor: default; }
    .dsu-desc { margin: 0 0 9px; font-size: 12.5px; line-height: 1.6; color: var(--dshu-fg-2); }
    .dsu-facts { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .dsu-fact { display: inline-flex; align-items: center; gap: 5px; min-height: 22px; padding: 2px 8px; border-radius: 6px; background: rgba(255, 255, 255, 0.045); border: 1px solid rgba(255, 255, 255, 0.035); font-size: 10.8px; color: var(--dshu-dim); line-height: 1.4; }
    .dshu-page[data-scheme='light'] .dsu-fact { background: #edf0f5; border-color: rgba(15, 23, 42, 0.04); color: #5f6b7d; }
    .dsu-fact b { font-weight: 580; color: var(--dshu-fg-2); }
    .dsu-fact.ok { color: var(--dshu-good-text); background: rgba(62, 207, 132, 0.085); border-color: rgba(62, 207, 132, 0.1); }
    .dsu-fact.bad { color: #ff9c9c; background: rgba(248, 113, 113, 0.085); border-color: rgba(248, 113, 113, 0.14); }
    .dshu-page[data-scheme='light'] .dsu-fact.ok { background: #eaf8ef; color: #15803d; }
    .dshu-page[data-scheme='light'] .dsu-fact.bad { background: #fff0f0; color: #b91c1c; }
    .dsu-fact svg { width: 11px; height: 11px; }
    .dsu-actrow { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
    .dsu-act { height: 26px; padding: 0 10px; display: inline-flex; align-items: center; gap: 4px; border-radius: 7px; border: 1px solid var(--dshu-line-2); background: rgba(255, 255, 255, 0.04); color: var(--dshu-fg-2); font-size: 11.5px; line-height: 1; }
    .dshu-page[data-scheme='light'] .dsu-act { background: #ffffff; border-color: rgba(15, 23, 42, 0.14); }
    .dsu-act:hover:not(:disabled) { color: var(--dshu-fg); border-color: var(--dshu-accent); }
    .dsu-act svg { width: 11px; height: 11px; opacity: 0.8; }
    .dsu-act.agent { color: var(--dshu-fg); font-weight: 560; }
    .dsu-act.warn { color: var(--dshu-warn-text); border-color: rgba(245, 165, 36, 0.35); }
    .dsu-diag { margin-top: 9px; padding: 8px 10px; border-radius: 8px; background: rgba(248, 113, 113, 0.07); border: 1px solid rgba(248, 113, 113, 0.15); color: #ffb0b0; font-size: 11.2px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 140px; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .dsu-repair { margin-top: 10px; border-radius: 11px; border: 1px solid rgba(245, 165, 36, 0.3); background: rgba(245, 165, 36, 0.055); padding: 11px 13px 12px; }
    .dsu-repair.done { border-color: rgba(62, 207, 132, 0.3); background: rgba(62, 207, 132, 0.06); }
    .dsu-repair-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .dsu-repair-title { display: flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 650; color: var(--dshu-warn-text); }
    .dsu-repair.done .dsu-repair-title { color: var(--dshu-good-text); }
    .dsu-repair-title svg { width: 13px; height: 13px; }
    .dsu-repair-tag { font-size: 10.5px; padding: 2px 8px; border-radius: 999px; border: 1px solid rgba(245, 165, 36, 0.33); color: var(--dshu-warn-text); background: rgba(245, 165, 36, 0.08); white-space: nowrap; }
    .dsu-repair.done .dsu-repair-tag { border-color: rgba(62, 207, 132, 0.35); color: var(--dshu-good-text); background: rgba(62, 207, 132, 0.08); }
    .dsu-repair-diag { margin-top: 6px; font-size: 11.8px; color: var(--dshu-fg-2); line-height: 1.6; }
    .dsu-repair-diag .rdot { display: inline-block; width: 5px; height: 5px; border-radius: 50%; background: var(--dshu-bad); margin-right: 6px; vertical-align: 2px; }
    .dsu-repair.done .dsu-repair-diag .rdot { background: var(--dshu-good); width: 6px; height: 6px; }
    .dsu-step { display: flex; align-items: flex-start; gap: 9px; margin-top: 9px; padding: 9px 11px; border-radius: 9px; background: rgba(0, 0, 0, 0.16); border: 1px solid var(--dshu-line); }
    .dshu-page[data-scheme='light'] .dsu-step { background: #ffffff; }
    .dsu-step-num { flex: none; width: 17px; height: 17px; border-radius: 50%; display: grid; place-items: center; background: rgba(245, 165, 36, 0.16); color: var(--dshu-warn-text); font-size: 10px; font-weight: 700; margin-top: 1px; }
    .dsu-step-text { min-width: 0; flex: 1; }
    .dsu-step-text b { display: block; font-size: 12px; font-weight: 620; color: var(--dshu-fg); line-height: 1.5; }
    .dsu-step-text small { display: block; font-size: 11px; color: var(--dshu-dim); font-weight: 400; line-height: 1.55; margin-top: 1px; }
    .dsu-repair-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; margin-top: 9px; }
    .dsu-repair-actions .dsu-btn { height: 29px; font-size: 12px; }
    .dsu-repair-actions .alt { font-size: 11px; color: var(--dshu-dim); margin-left: 2px; }
    .dsu-spin { width: 12px; height: 12px; border: 2px solid rgba(255, 255, 255, 0.2); border-top-color: var(--dshu-accent-hi); border-radius: 50%; display: inline-block; animation: dshu-spin 0.8s linear infinite; flex: none; }
    @keyframes dshu-spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .dsu-spin, .dshu-page .dsu-chev svg, .dsu-btn { animation: none !important; transition: none !important; } }

    /* ---------------------------------------------------------- pick + foot */
    .dsu-pickbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; padding: 10px 18px; border-bottom: 1px solid var(--dshu-line); background: rgba(248, 113, 113, 0.055); font-size: 12px; color: var(--dshu-fg-2); }
    .dsu-pickbar b { color: var(--dshu-fg); font-weight: 650; }
    .dsu-pickbar-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .dsu-pickbar .dsu-btn { height: 28px; font-size: 11.5px; padding: 0 10px; }
    .dsu-foot { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 14px; padding: 11px 18px; border-top: 1px solid var(--dshu-line); font-size: 11.5px; color: var(--dshu-dim); background: rgba(255, 255, 255, 0.012); }
    .dsu-foot-info { font-variant-numeric: tabular-nums; }
    .dsu-pager { display: flex; align-items: center; flex-wrap: wrap; gap: 9px; }
    .dsu-pager .dsu-select { height: 27px; font-size: 11.5px; padding-left: 9px; }
    .dsu-pager .sep { width: 1px; height: 16px; background: var(--dshu-line-2); }
    .dsu-pager .num { color: var(--dshu-fg-2); font-variant-numeric: tabular-nums; }
    .dsu-pgbtn { width: 24px; height: 24px; padding: 0; border-radius: 6px; border: 1px solid var(--dshu-line); background: transparent; color: var(--dshu-dim); display: grid; place-items: center; }
    .dsu-pgbtn:hover:not(:disabled) { color: var(--dshu-fg); border-color: var(--dshu-line-2); }
    .dsu-pgbtn svg { width: 11px; height: 11px; }
    .dsu-empty { padding: 38px 20px; text-align: center; color: var(--dshu-dim); font-size: 12.5px; }
    .dsu-empty svg { width: 26px; height: 26px; display: block; margin: 0 auto 8px; opacity: 0.5; }

    /* ----------------------------------------------------- errors / flash */
    .dsu-errors { margin-bottom: 12px; border: 1px solid rgba(248, 113, 113, 0.26); background: rgba(248, 113, 113, 0.045); border-radius: 12px; padding: 11px 14px; }
    .dsu-errors.warn { border-color: rgba(245, 165, 36, 0.26); background: rgba(245, 165, 36, 0.045); }
    .dsu-err-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12.5px; font-weight: 650; color: #ff9c9c; }
    .dsu-errors.warn .dsu-err-head { color: var(--dshu-warn-text); }
    .dsu-err { display: flex; align-items: flex-start; gap: 8px; padding: 8px 0 0; margin-top: 8px; border-top: 1px solid var(--dshu-line); font-size: 11.5px; }
    .dsu-err-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dshu-bad); margin-top: 6px; flex: none; }
    .dsu-errors.warn .dsu-err-dot { background: var(--dshu-warn); }
    .dsu-err-body { flex: 1; min-width: 0; }
    .dsu-err-line { color: var(--dshu-fg-2); font-weight: 560; }
    .dsu-err-msg { color: var(--dshu-fg-2); font-weight: 400; overflow-wrap: anywhere; line-height: 1.55; }
    .dsu-err-detail { margin-top: 4px; white-space: pre-wrap; overflow-wrap: anywhere; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 10.5px; color: var(--dshu-dim); max-height: 110px; overflow: auto; }
    .dsu-err-actions { display: flex; gap: 5px; flex: none; }
    .dsu-err-actions .dsu-btn { height: 25px; font-size: 11px; padding: 0 9px; }
    .dsu-toast { position: fixed; z-index: 1200; left: 50%; bottom: 26px; transform: translateX(-50%); max-width: min(760px, calc(100vw - 28px)); display: flex; align-items: center; gap: 9px; padding: 10px 15px; border-radius: 11px; background: #23332c; color: #d9ffe9; border: 1px solid rgba(110, 231, 160, 0.34); box-shadow: 0 12px 34px rgba(0, 0, 0, 0.34); font-size: 12.5px; line-height: 1.5; }
    .dshu-page[data-scheme='light'] .dsu-toast { background: #effdf4; color: #14532d; }
    .dsu-toast svg { width: 15px; height: 15px; flex: none; color: var(--dshu-good); }
    .dsu-toast.bad { background: #3a2224; color: #ffdada; border-color: rgba(248, 113, 113, 0.35); }
    .dsu-toast.info { background: #1e2a3a; color: #dbeafe; border-color: rgba(96, 165, 250, 0.35); }
    .dshu-page[data-scheme='light'] .dsu-toast.info { background: #eff6ff; color: #1e3a8a; }
    .dsu-toast.info svg { color: #60a5fa; }
    .dsu-toast button { border: none; background: transparent; color: inherit; opacity: 0.65; padding: 2px 4px; margin-left: 4px; }
    .dsu-banner { display: flex; align-items: center; gap: 8px; margin-bottom: 11px; padding: 9px 12px; border-radius: 10px; border: 1px solid var(--dshu-line); background: var(--dshu-card-2); color: var(--dshu-fg-2); font-size: 12px; }
    .dsu-banner .dsu-spin { border-color: rgba(132, 146, 255, 0.25); border-top-color: var(--dshu-accent-hi); }
    .dsu-taskbar { align-items: flex-start; gap: 10px; padding: 10px 12px; }
    .dsu-taskbar .dsu-task-copy { display: grid; gap: 2px; min-width: 0; flex: 1 1 240px; }
    .dsu-taskbar .dsu-task-title { color: var(--dshu-fg); font-weight: 650; }
    .dsu-taskbar .dsu-task-detail { color: var(--dshu-fg-2); overflow-wrap: anywhere; }
    .dsu-taskbar .dsu-task-note { color: var(--dshu-muted); font-size: 11px; line-height: 1.5; }
    .dsu-taskbar .dsu-btn { flex: 0 0 auto; }

    /* -------------------------------------------------------------- sheets */
    /* Leave the Electron title bar (and its window buttons) clear. */
    .dsu-overlay { position: fixed; inset: 0; z-index: 1100; display: flex; justify-content: flex-end; align-items: flex-start; padding: 64px 34px 24px; }
    .dsu-scrim { position: absolute; inset: 0; background: rgba(4, 6, 12, 0.64); backdrop-filter: blur(2.5px); -webkit-backdrop-filter: blur(2.5px); }
    .dsu-sheet { position: relative; width: min(456px, calc(100vw - 24px)); max-height: calc(100vh - 88px); overflow-y: auto; overscroll-behavior: contain; background: var(--dshu-sheet); color: var(--dshu-fg); border: 1px solid var(--dshu-line-2); border-radius: 16px; padding: 20px 18px 18px; box-shadow: 0 26px 70px rgba(0, 0, 0, 0.48); scrollbar-width: thin; }
    .dshu-page[data-scheme='light'] .dsu-sheet { box-shadow: 0 24px 64px rgba(15, 23, 42, 0.22); }
    .dsu-sheet-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
    .dsu-sheet-title { margin: 0; font-size: 17px; font-weight: 710; letter-spacing: 0.01em; color: var(--dshu-fg); line-height: 1.35; }
    .dsu-sheet-sub { margin: 4px 0 0; font-size: 12px; color: var(--dshu-dim); line-height: 1.6; }
    .dsu-x { flex: none; width: 28px; height: 28px; padding: 0; display: grid; place-items: center; border: none; border-radius: 8px; background: transparent; color: var(--dshu-dim); margin: -2px -4px 0 0; }
    .dsu-x:hover { background: rgba(255, 255, 255, 0.075); color: var(--dshu-fg); }
    .dsu-x svg { width: 15px; height: 15px; }
    .dsu-sec { margin-top: 17px; padding-top: 16px; border-top: 1px solid var(--dshu-line); }
    .dsu-sec.first { margin-top: 14px; padding-top: 0; border-top: none; }
    .dsu-sec-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 9px; }
    .dsu-sec-title { font-size: 13px; font-weight: 680; color: var(--dshu-fg); letter-spacing: 0.01em; }
    .dsu-saved { font-size: 11px; color: var(--dshu-good-text); display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
    .dsu-saved.saving { color: var(--dshu-dim); }
    .dsu-saved svg { width: 11px; height: 11px; }
    .dsu-panel { border: 1px solid var(--dshu-line); border-radius: 11px; background: rgba(255, 255, 255, 0.018); overflow: hidden; }
    .dshu-page[data-scheme='light'] .dsu-panel { background: #f8f9fc; }
    .dsu-set { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px; }
    .dsu-set + .dsu-set { border-top: 1px solid var(--dshu-line); }
    .dsu-set-main { min-width: 0; flex: 1; }
    .dsu-set-label { font-size: 12.5px; font-weight: 620; color: var(--dshu-fg); line-height: 1.5; }
    .dsu-set-desc { margin-top: 1px; font-size: 11.2px; color: var(--dshu-dim); line-height: 1.55; }
    .dsu-switch { flex: none; width: 34px; height: 20px; padding: 2px; border: none; border-radius: 999px; background: rgba(255, 255, 255, 0.13); position: relative; transition: background 0.16s; display: inline-flex; align-items: center; }
    .dsu-switch.on { background: var(--dshu-accent); }
    .dsu-switch .knob { width: 16px; height: 16px; border-radius: 50%; background: #f5f6fa; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3); transition: transform 0.16s; display: block; }
    .dsu-switch.on .knob { transform: translateX(14px); }
    .dsu-switch:disabled { opacity: 0.4; }
    .dsu-interval { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 12px; border-top: 1px solid var(--dshu-line); font-size: 11.8px; color: var(--dshu-dim); }
    .dsu-interval.off { opacity: 0.48; }
    .dsu-interval .dsu-select { height: 28px; font-size: 11.5px; padding-left: 9px; }
    .dsu-set-note { font-size: 11.2px; color: var(--dshu-dim); line-height: 1.65; margin: 9px 1px 0; }
    .dsu-set-note b { color: var(--dshu-fg-2); font-weight: 560; }
    .dsu-tabs { display: inline-flex; padding: 2px; border-radius: 8px; background: rgba(255, 255, 255, 0.055); gap: 2px; flex: none; }
    .dshu-page[data-scheme='light'] .dsu-tabs { background: #eceff5; }
    .dsu-tab { height: 25px; padding: 0 11px; border: none; border-radius: 6px; background: transparent; color: var(--dshu-dim); font-size: 11.5px; font-weight: 550; white-space: nowrap; }
    .dsu-tab.on { background: var(--dshu-accent); color: #ffffff; box-shadow: 0 2px 8px rgba(74, 91, 240, 0.28); }
    .dsu-codehint { margin: 0 0 9px; font-size: 11.5px; color: var(--dshu-dim); line-height: 1.65; }
    .dsu-syncbtns { display: flex; flex-wrap: wrap; gap: 7px; }
    .dsu-syncbtns .dsu-btn { height: 31px; font-size: 12px; }
    .dsu-codebox { margin-top: 12px; padding: 12px 12px 11px; border-radius: 11px; border: 1px solid rgba(62, 207, 132, 0.28); background: rgba(27, 45, 36, 0.72); }
    .dshu-page[data-scheme='light'] .dsu-codebox { background: #f0faf3; }
    .dsu-codehead { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 8px; }
    .dsu-codeok { display: inline-flex; align-items: center; gap: 6px; color: var(--dshu-good-text); font-size: 12.5px; font-weight: 650; }
    .dsu-codeok svg { width: 12px; height: 12px; }
    .dsu-codemet { font-size: 10.8px; color: var(--dshu-dim); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .dsu-codestr { margin: 0; padding: 0; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; line-height: 1.85; color: #f2f4f8; overflow: hidden; overflow-wrap: anywhere; white-space: pre-wrap; word-break: break-all; user-select: text; }
    .dshu-page[data-scheme='light'] .dsu-codestr { color: #1f2937; }
    .dsu-import { margin-top: 11px; padding: 12px; border-radius: 11px; border: 1px solid rgba(101, 116, 255, 0.34); background: rgba(101, 116, 255, 0.045); }
    .dsu-import textarea, .dsu-srcinput { display: block; width: 100%; resize: vertical; border-radius: 8px; border: 1px solid var(--dshu-line-2); background: rgba(0, 0, 0, 0.18); color: var(--dshu-fg); padding: 9px 10px; font-size: 12px; line-height: 1.6; min-height: 76px; font-family: inherit; }
    .dshu-page[data-scheme='light'] .dsu-import textarea, .dshu-page[data-scheme='light'] .dsu-srcinput { background: #ffffff; }
    .dsu-import textarea::placeholder, .dsu-srcinput::placeholder { color: var(--dshu-faint); }
    .dsu-import-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 8px; }
    .dsu-import-foot .dsu-btn { height: 28px; font-size: 11.5px; }
    .dsu-msg { font-size: 11.5px; line-height: 1.55; overflow-wrap: anywhere; }
    .dsu-msg.ok { color: var(--dshu-good-text); }
    .dsu-msg.bad { color: #ff9c9c; }
    .dshu-page[data-scheme='light'] .dsu-msg.bad { color: #b91c1c; }
    .dsu-msg.dim { color: var(--dshu-dim); }

    .dsu-account { display: grid; gap: 5px; margin: 10px 0 0; padding: 11px 12px; border: 1px solid var(--dshu-line); border-radius: 11px; background: rgba(255, 255, 255, 0.018); }
    .dsu-acc-row { display: grid; grid-template-columns: 62px minmax(0, 1fr); gap: 8px; font-size: 11.5px; line-height: 1.65; }
    .dsu-acc-row dt { color: var(--dshu-dim); margin: 0; }
    .dsu-acc-row dd { margin: 0; color: var(--dshu-fg-2); overflow-wrap: anywhere; }
    .dsu-acc-row dd.ok { color: var(--dshu-good-text); }
    .dsu-acc-row dd.warn { color: var(--dshu-warn-text); }
    .dsu-acc-actions { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 11px; }
    .dsu-acc-actions .dsu-btn { height: 29px; font-size: 11.5px; }

    /* plugin sources */
    .dsu-src-list { display: grid; gap: 7px; }
    .dsu-src { padding: 9px 11px; border: 1px solid var(--dshu-line); border-radius: 10px; background: rgba(255, 255, 255, 0.018); }
    .dsu-src-top { display: flex; align-items: center; gap: 7px; min-width: 0; }
    .dsu-src-name { font-size: 12.5px; font-weight: 620; color: var(--dshu-fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .dsu-src-meta { margin-top: 3px; font-size: 11px; color: var(--dshu-dim); display: flex; flex-wrap: wrap; gap: 3px 10px; }
    .dsu-src-url { margin-top: 3px; font-size: 10.5px; color: var(--dshu-faint); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; line-height: 1.5; }
    .dsu-src-tools { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; align-items: center; }
    .dsu-src-tools .dsu-btn, .dsu-src-tools .dsu-act { height: 24px; font-size: 11px; padding: 0 8px; border-radius: 6px; }
    .dsu-src-msg { font-size: 10.8px; color: var(--dshu-dim); }
    .dsu-src-msg.ok { color: var(--dshu-good-text); }
    .dsu-addlabel { display: block; margin: 13px 0 6px; font-size: 11.5px; color: var(--dshu-fg-2); font-weight: 560; }
    .dsu-addlabel small { font-weight: 400; color: var(--dshu-dim); margin-left: 4px; }
    .dsu-srcinput { min-height: 78px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; }
    .dsu-addrow { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; margin-top: 8px; }
    .dsu-addrow .dsu-btn { height: 29px; font-size: 11.5px; }
    .dsu-preset-title { margin: 15px 0 7px; font-size: 11.5px; font-weight: 580; color: var(--dshu-fg-2); }
    .dsu-preset-title small { font-weight: 400; color: var(--dshu-dim); margin-left: 4px; }
    .dsu-presets { display: grid; gap: 6px; }
    .dsu-preset { display: flex; align-items: center; gap: 9px; padding: 8px 10px; border-radius: 9px; border: 1px solid var(--dshu-line); background: rgba(255, 255, 255, 0.018); text-align: left; color: var(--dshu-fg); }
    .dsu-preset:hover:not(:disabled) { border-color: rgba(101, 116, 255, 0.45); background: rgba(101, 116, 255, 0.07); }
    .dsu-preset.added { opacity: 0.58; }
    .dsu-preset-mark { flex: none; width: 24px; height: 24px; border-radius: 7px; display: grid; place-items: center; background: rgba(101, 116, 255, 0.14); color: var(--dshu-accent-text); font-size: 11px; font-weight: 700; }
    .dsu-preset-main { flex: 1; min-width: 0; }
    .dsu-preset-name { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; font-size: 12px; font-weight: 600; line-height: 1.5; }
    .dsu-preset-name small { font-weight: 400; font-size: 10.5px; color: var(--dshu-dim); }
    .dsu-preset-desc { font-size: 10.8px; color: var(--dshu-dim); line-height: 1.5; margin-top: 1px; }
    .dsu-preset-state { flex: none; font-size: 10.8px; color: var(--dshu-dim); white-space: nowrap; }
    .dsu-preset-state.add { color: var(--dshu-accent-text); }
    .dsu-src-error { margin-top: 8px; }
    .dsu-src-retry { margin-top: 10px; }

    /* ---------------------------------------------------------- responsive */
    @media (max-width: 900px) {
      .dshu-page { padding: 24px 22px 28px; }
      .dsu-head { flex-wrap: wrap; gap: 12px; }
      .dsu-head-actions { margin-left: 47px; justify-content: flex-start; }
      .dsu-last { margin-right: auto; }
      .dsu-list-head { grid-template-columns: 20px minmax(0, 1fr) 78px 118px 136px 86px; column-gap: 10px; }
      .dsu-row { grid-template-columns: 20px 66px 118px 136px 86px; column-gap: 10px; }
    }
    @media (max-width: 760px) {
      .dshu-page { padding: 20px 14px 26px; }
      .dsu-card { border-radius: 12px; }
      .dsu-list-head { display: none; }
      .dsu-row { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: 'name ops' 'health health' 'vers status'; row-gap: 5px; column-gap: 8px; padding: 12px 14px; }
      .dsu-cell-name { grid-area: name; }
      .dsu-health { grid-area: health; padding-left: 27px; }
      .dsu-vers { grid-area: vers; padding-left: 27px; flex-wrap: wrap; white-space: normal; }
      .dsu-status { grid-area: status; align-items: flex-end; text-align: right; }
      .dsu-ops { grid-area: ops; align-self: start; }
      .dsu-check.cell { position: absolute; left: 14px; top: 16px; z-index: 2; }
      .dsu-row.picking .dsu-cell-name { padding-left: 21px; }
      .dsu-row.picking .dsu-health, .dsu-row.picking .dsu-vers { padding-left: 48px; }
      .dsu-detail { margin: -1px 12px 11px; }
      .dsu-group-head { padding-left: 14px; padding-right: 14px; }
      .dsu-pickbar, .dsu-foot { padding-left: 14px; padding-right: 14px; }
      .dsu-head-actions { margin-left: 0; width: 100%; }
      .dsu-last { flex: 1 0 100%; margin: 0 0 2px; }
      .dsu-bar { align-items: flex-start; }
      .dsu-bar-right { margin-left: 0; justify-content: flex-start; }
      .dsu-overlay { justify-content: center; padding: 64px 10px 16px; align-items: flex-start; }
      .dsu-sheet { width: min(456px, calc(100vw - 20px)); max-height: calc(100dvh - 80px); padding: 17px 14px 15px; }
      .dshu-page .dsu-h1 { font-size: 27px; }
    }

    /* ---- v1.1.2: real component bindings (the draft above was a standalone mockup) ---- */
    /* The Host gives the panel one fixed-height slot but no scroll container.
       Keep the page itself scrollable so wheel/touch and the scrollbar work. */
    .dshu-page.dsu-shell { height: 100%; max-height: 100%; min-height: 0; padding: 26px 24px 32px; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: rgba(139, 145, 158, 0.45) transparent; }
    .dsu-shell button, .dsu-shell select, .dsu-shell textarea, .dsu-shell input { font-family: inherit; }
    .dsu-shell button { cursor: pointer; }
    .dsu-shell button:disabled { cursor: default; }
    .dsu-mark { width: 36px; height: 36px; border-radius: 0; display: inline-grid; place-items: center; flex: none; color: var(--dshu-accent-text); background: transparent; border: none; }
    .dsu-mark svg { display: block; width: 36px; height: 36px; }
    .dsu-btn.accent, .dsu-btn.dsu-btn-accent { background: var(--dshu-accent); border-color: transparent; color: #ffffff; font-weight: 620; }
    .dsu-btn.accent:hover:not(:disabled), .dsu-btn.dsu-btn-accent:hover:not(:disabled) { background: var(--dshu-accent-hi); border-color: transparent; }
    .dsu-btn.soft, .dsu-btn.dsu-btn-soft { background: rgba(255, 255, 255, 0.05); }
    .dshu-page[data-scheme='light'] .dsu-btn.accent { color: #ffffff; }
    .dshu-page[data-scheme='light'] .dsu-btn.accent:disabled { opacity: 1; color: #7d88ad; background: #e7eaf6; border-color: transparent; box-shadow: none; }
    .dsu-btn.warn { color: #2a1a03; background: var(--dshu-warn); border-color: transparent; font-weight: 650; }
    .dsu-btn.dsu-danger { color: #ffffff; background: #dc2626; border-color: transparent; font-weight: 650; box-shadow: 0 3px 10px rgba(220, 38, 38, 0.22); }
    .dsu-btn.dsu-danger:hover:not(:disabled) { color: #ffffff; background: #b91c1c; border-color: transparent; }
    .dshu-page[data-scheme='light'] .dsu-btn.dsu-danger { color: #ffffff; background: #dc2626; box-shadow: none; }
    .dshu-page[data-scheme='light'] .dsu-btn.dsu-danger:hover:not(:disabled) { color: #ffffff; background: #b91c1c; }
    .dsu-btn.danger { color: #ffb1b1; border-color: rgba(248, 113, 113, 0.36); background: rgba(248, 113, 113, 0.08); }
    .dsu-btn.dsu-sm { height: 28px; padding: 0 11px; font-size: 12px; border-radius: 8px; }
    .dsu-btn.dsu-up { color: var(--dshu-accent-text); border-color: rgba(101, 116, 255, 0.44); background: rgba(101, 116, 255, 0.15); font-weight: 620; }
    .dsu-btn.dsu-repair { height: 28px; padding: 0 11px; color: var(--dshu-warn-text); border-color: rgba(245, 165, 36, 0.44); background: rgba(245, 165, 36, 0.12); font-size: 12px; font-weight: 620; border-radius: 8px; }
    .dsu-btn.dsu-repair:hover:not(:disabled) { background: rgba(245, 165, 36, 0.22); }

    /* six real columns: checkbox | origin + name | health | versions | status | actions */
    .dsu-list-head, .dsu-row { display: grid; grid-template-columns: 20px minmax(112px, 1fr) 124px 138px 148px 148px; column-gap: 10px; align-items: center; }
    .dsu-list-head { padding: 11px 18px 10px; background: rgba(255, 255, 255, 0.012); border-bottom: 1px solid var(--dshu-line); }
    .dsu-list-head .dsu-check { justify-self: start; }
    .dsu-th.name { padding-left: 0; }
    .dsu-th.ext, .dsu-th.ver, .dsu-th.st { justify-self: start; }
    .dsu-th.op { justify-self: end; }
    .dsu-row { padding: 9px 18px; min-height: 46px; border-top: 1px solid transparent; position: relative; }
    .dsu-row.quiet .dsu-name-text { font-weight: 520; color: var(--dshu-fg-2); }
    .dsu-pkcell { display: inline-flex; align-items: center; justify-content: flex-start; width: 20px; min-height: 20px; }
    .dsu-pkcell input { width: 14px; height: 14px; margin: 0; accent-color: var(--dshu-accent); cursor: pointer; }
    .dsu-origin-host { display: flex; align-items: center; gap: 7px; min-width: 0; }
    .dsu-origin.npm { color: var(--dshu-dim); }
    .dsu-origin.local { color: var(--dshu-dim); }
    .dsu-namebtn { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 100%; padding: 0; border: none; background: transparent; color: inherit; text-align: left; line-height: 1.5; }
    .dsu-namebtn:hover .dsu-name-text { color: var(--dshu-fg); }
    .dsu-name-text { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 610; color: var(--dshu-fg); letter-spacing: 0.005em; }
    .dsu-namebtn .dsu-chev { flex: none; width: 12px; height: 12px; color: var(--dshu-faint); transition: transform 0.15s, color 0.15s; }
    .dsu-row.open .dsu-namebtn .dsu-chev { color: var(--dshu-accent-text); transform: rotate(180deg); }
    .dsu-health { justify-self: start; width: 100%; font-size: 11.5px; color: var(--dshu-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
    .dsu-health.good { color: var(--dshu-dim); opacity: 1; }
    .dsu-health.bad { color: var(--dshu-bad); font-weight: 600; }
    .dsu-vers { justify-self: start; display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; white-space: nowrap; font-size: 12px; line-height: 1.5; font-variant-numeric: tabular-nums; }
    .dsu-vcur { color: var(--dshu-fg-2); }
    .dsu-vto { color: var(--dshu-accent-text); font-weight: 660; }
    .dsu-arrow { color: var(--dshu-faint); font-size: 11px; }
    .dsu-status { justify-self: start; min-width: 0; max-width: 100%; display: flex; flex-direction: column; align-items: flex-start; gap: 1px; }
    .dsu-sline { display: inline-flex; align-items: center; gap: 7px; max-width: 100%; font-size: 12px; line-height: 1.5; color: var(--dshu-fg-2); white-space: nowrap; }
    .dsu-sline .dsu-txt { overflow: hidden; text-overflow: ellipsis; }
    .dsu-status.tone-good .dsu-sline { color: #c8cede; }
    .dsu-status.tone-accent .dsu-sline { color: var(--dshu-accent-text); font-weight: 560; }
    .dsu-status.tone-bad .dsu-sline { color: #ff9c9c; }
    .dsu-status.tone-warn .dsu-sline { color: var(--dshu-warn-text); }
    .dsu-status.tone-dim .dsu-sline { color: var(--dshu-dim); }
    .dshu-page[data-scheme='light'] .dsu-status.tone-good .dsu-sline { color: #3d4758; }
    .dsu-dot.dim { background: #737b89; }
    .dsu-snote { padding-left: 13px; font-size: 11px; line-height: 1.42; color: var(--dshu-dim); overflow-wrap: anywhere; }
    .dsu-ops { justify-self: end; width: 100%; display: flex; align-items: center; justify-content: flex-end; gap: 3px; }
    .dsu-ops .dsu-btn.dsu-up, .dsu-ops .dsu-btn.dsu-repair { padding-left: 9px; padding-right: 9px; }
    .dsu-ops .dsu-btn.dsu-up:disabled, .dsu-ops .dsu-btn.dsu-repair:disabled { padding-left: 6px; padding-right: 6px; }
    /* Uninstall is a row-level action of its own: always visible, never hidden in details. */
    .dsu-kill { flex: none; display: inline-flex; align-items: center; gap: 3px; height: 28px; padding: 0 8px; border-radius: 8px; border: 1px solid rgba(248, 113, 113, 0.30); background: rgba(248, 113, 113, 0.09); color: #ff9c9c; font-size: 12px; font-weight: 600; line-height: 1; white-space: nowrap; transition: color 0.12s, background 0.12s, border-color 0.12s; }
    .dsu-kill svg { width: 12px; height: 12px; flex: none; }
    .dsu-kill.armed svg { display: none; }
    .dsu-kill:hover:not(:disabled) { color: #ffd0d0; background: rgba(248, 113, 113, 0.16); border-color: rgba(248, 113, 113, 0.52); }
    .dsu-kill.armed { color: #ffffff; background: #c81e1e; border-color: #dc2626; font-weight: 650; box-shadow: 0 2px 8px rgba(220, 38, 38, 0.24); }
    .dsu-kill.armed:hover:not(:disabled) { color: #ffffff; background: #b91c1c; border-color: #b91c1c; }
    .dsu-kill:disabled { opacity: 0.42; }
    .dshu-page[data-scheme='light'] .dsu-kill { color: #b91c1c; background: #fff5f5; border-color: #fecaca; }
    .dshu-page[data-scheme='light'] .dsu-kill:hover:not(:disabled) { color: #991b1b; background: #fee2e2; border-color: #fca5a5; }
    .dshu-page[data-scheme='light'] .dsu-kill.armed { color: #ffffff; background: #dc2626; border-color: #dc2626; }
    .dsu-btn.dsu-bulk { gap: 5px; padding: 0 11px; color: #ffffff; border-color: #dc2626; background: #dc2626; font-weight: 650; box-shadow: 0 3px 10px rgba(220, 38, 38, 0.22); }
    .dsu-btn.dsu-bulk:hover:not(:disabled) { color: #ffffff; border-color: #b91c1c; background: #b91c1c; }
    .dsu-btn.dsu-bulk.on { color: #ffffff; border-color: #f87171; background: #b42318; box-shadow: 0 0 0 2px rgba(248, 113, 113, 0.24); }
    .dsu-btn.dsu-bulk.on:hover:not(:disabled) { color: #ffffff; border-color: #fca5a5; background: #991b1b; }
    .dshu-page[data-scheme='light'] .dsu-btn.dsu-bulk { color: #ffffff; border-color: #dc2626; background: #dc2626; box-shadow: none; }
    .dshu-page[data-scheme='light'] .dsu-btn.dsu-bulk:hover:not(:disabled) { color: #ffffff; border-color: #b91c1c; background: #b91c1c; }
    .dshu-page[data-scheme='light'] .dsu-btn.dsu-bulk.on { color: #ffffff; border-color: #b91c1c; background: #b91c1c; box-shadow: 0 0 0 2px rgba(220, 38, 38, 0.16); }
    .dsu-more svg { transition: transform 0.15s; }
    .dsu-more.on svg { transform: rotate(180deg); color: var(--dshu-accent-text); }
    .dsu-item.open > .dsu-row { background: var(--dshu-open); box-shadow: inset 2px 0 0 var(--dshu-accent); }
    .dsu-detail { margin: -1px 18px 11px 56px; }
    .dsu-desc { white-space: pre-wrap; overflow-wrap: anywhere; }
    .dsu-act { cursor: pointer; text-decoration: none; font-family: inherit; }
    .dsu-act:disabled { opacity: 0.45; }
    .dsu-act.accent { color: var(--dshu-accent-text); border-color: rgba(101, 116, 255, 0.42); background: rgba(101, 116, 255, 0.15); }
    .dsu-act.danger { color: #ffb1b1; border-color: rgba(248, 113, 113, 0.34); background: rgba(248, 113, 113, 0.07); }
    .dsu-act.danger:hover:not(:disabled) { color: #ffd6d6; border-color: #ff8a8a; }
    .dsu-act.warn { color: var(--dshu-warn-text); border-color: rgba(245, 165, 36, 0.35); }
    .dsu-act.warn:hover:not(:disabled) { color: var(--dshu-warn-text); border-color: var(--dshu-warn); }
    .dsu-step-text span { display: block; font-size: 11px; color: var(--dshu-dim); line-height: 1.55; margin-top: 1px; }
    .dsu-repair-alt { font-size: 11px; color: var(--dshu-dim); margin-left: 2px; line-height: 1.55; }
    .dsu-repair-actions .dsu-btn.warn { color: #2a1a03; }
    .dsu-footinfo { font-variant-numeric: tabular-nums; }
    .dsu-pgbtn { width: auto; height: 26px; min-width: 24px; padding: 0 9px; display: inline-flex; align-items: center; justify-content: center; gap: 3px; font-size: 11.5px; border-radius: 7px; border: 1px solid var(--dshu-line); background: transparent; color: var(--dshu-fg-2); }
    .dsu-pgbtn:hover:not(:disabled) { color: var(--dshu-fg); border-color: var(--dshu-line-2); }
    .dsu-pgbtn:disabled { opacity: 0.35; }
    .dsu-pickbar .dsu-btn.warn { color: #2a1a03; }
    .dsu-empty { grid-column: 1 / -1; }
    .dsu-toast span { min-width: 0; overflow-wrap: anywhere; }
    .dsu-toast button { cursor: pointer; font-size: 16px; line-height: 1; }
    .dsu-overlay .dsu-sheet { scrollbar-color: rgba(139, 145, 158, 0.45) transparent; }

    /* masked sync code + picker */
    .dsu-codemask { margin: 0 0 8px; padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(62, 207, 132, 0.16); background: rgba(0, 0, 0, 0.2); color: #b9d8c8; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; letter-spacing: 0.12em; line-height: 1.6; white-space: nowrap; overflow: hidden; user-select: none; }
    .dshu-page[data-scheme='light'] .dsu-codemask { background: #e8f5ed; color: #256046; border-color: #c4e8d4; }
    .dsu-codestr { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
    .dsu-codestr .dsu-act { height: 25px; padding: 0 9px; font-size: 11px; }
    .dsu-picker { margin-top: 11px; padding: 11px; border-radius: 11px; border: 1px solid var(--dshu-line); background: rgba(255, 255, 255, 0.018); }
    .dsu-pk-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; font-size: 12px; color: var(--dshu-dim); }
    .dsu-pk-head b { color: var(--dshu-fg); font-weight: 650; }
    .dsu-pk-list { display: grid; gap: 4px; max-height: 230px; overflow: auto; padding-right: 2px; scrollbar-width: thin; }
    .dsu-pk { display: flex; align-items: center; gap: 8px; padding: 6px 7px; border-radius: 8px; cursor: pointer; border: 1px solid transparent; }
    .dsu-pk:hover { background: rgba(255, 255, 255, 0.035); }
    .dsu-pk.on { background: rgba(101, 116, 255, 0.09); border-color: rgba(101, 116, 255, 0.17); }
    .dsu-pk.off { opacity: 0.5; cursor: default; }
    .dsu-pk input { accent-color: var(--dshu-accent); flex: none; margin: 0; }
    .dsu-pk-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    .dsu-pk-name { font-size: 12px; font-weight: 580; color: var(--dshu-fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .dsu-pk-name small { color: var(--dshu-dim); font-weight: 400; font-size: 10.5px; }
    .dsu-pk-spec { font-size: 10.5px; color: var(--dshu-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .dsu-pk-state { flex: none; font-size: 10.5px; color: var(--dshu-dim); white-space: nowrap; }
    .dsu-pk-state.ok { color: var(--dshu-good-text); }
    .dsu-pk-state.warn { color: var(--dshu-warn-text); }
    .dsu-pk-state.bad { color: #ff9c9c; }
    .dsu-pk-state.accent { color: var(--dshu-accent-text); }
    .dsu-pk-foot { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; margin-top: 9px; padding-top: 9px; border-top: 1px solid var(--dshu-line); }
    .dsu-pk-foot .dsu-act { height: 26px; padding: 0 9px; font-size: 11px; }
    .dsu-pk-foot .dsu-btn { height: 27px; padding: 0 10px; font-size: 11.5px; }
    .dsu-pk-grow { flex: 1; }

    /* source presets are real buttons */
    .dsu-preset { width: 100%; font: inherit; color: var(--dshu-fg); cursor: pointer; }
    .dsu-preset:disabled { cursor: default; }
    .dsu-preset.added .dsu-preset-mark { opacity: 0.7; }
    .dsu-src-name { flex: 1; }

    @media (max-width: 900px) {
      .dsu-list-head, .dsu-row { grid-template-columns: 20px minmax(104px, 1fr) 112px 124px 118px 140px; column-gap: 8px; }
      .dsu-list-head { padding-left: 14px; padding-right: 14px; }
      .dsu-row { padding-left: 14px; padding-right: 14px; }
      .dsu-detail { margin-left: 12px; margin-right: 12px; }
      .dsu-status { max-width: 132px; }
      .dsu-th { font-size: 11.5px; }
    }
    @media (max-width: 760px) {
      .dsu-list-head { display: none; }
      .dsu-row { grid-template-columns: 20px minmax(0, 1fr) auto; grid-template-areas: 'pick name ops' 'pick health health' 'pick vers status'; row-gap: 5px; column-gap: 8px; padding: 12px 14px; align-items: center; }
      .dsu-pkcell { grid-area: pick; align-self: start; margin-top: 2px; min-height: 0; }
      .dsu-origin-host { grid-area: name; }
      .dsu-health { grid-area: health; padding-left: 27px; }
      .dsu-vers { grid-area: vers; padding-left: 27px; flex-wrap: wrap; white-space: normal; }
      .dsu-status { grid-area: status; align-items: flex-end; text-align: right; justify-self: end; }
      .dsu-ops { grid-area: ops; align-self: start; width: auto; }
      .dsu-detail { margin: -1px 12px 11px; }
      .dsu-overlay { justify-content: center; padding: 64px 10px 16px; }
      .dsu-sheet { width: min(456px, calc(100vw - 20px)); max-height: calc(100dvh - 80px); padding: 17px 14px 15px; }
      .dsu-import-foot { align-items: flex-start; flex-direction: column; }
    }

    /* ---- readability pass: larger type, clearer hierarchy, tighter data columns ---- */
    .dsu-h1 { font-size: 36px; line-height: 1.12; font-weight: 780; letter-spacing: 0.01em; }
    .dsu-sub { margin-top: 6px; font-size: 14px; line-height: 1.5; color: var(--dshu-fg-2); opacity: 0.8; }
    .dsu-head-actions { padding-top: 3px; }
    .dsu-last { font-size: 12px; margin-right: 4px; }
    .dsu-btn { height: 34px; padding: 0 14px; border-radius: 10px; font-size: 13.5px; font-weight: 590; gap: 6px; }
    .dsu-btn svg { width: 15px; height: 15px; }
    .dsu-btn.dsu-sm { height: 30px; padding: 0 12px; border-radius: 8px; font-size: 12.5px; }
    .dsu-btn.dsu-repair { padding: 0 12px; font-size: 12.5px; }
    .dsu-bar { margin: 20px 0 13px; }
    .dsu-chips, .dsu-filters { gap: 7px; }
    .dsu-chip { height: 32px; padding: 0 14px; gap: 7px; font-size: 13.5px; font-weight: 560; }
    .dsu-chip b { font-weight: 690; }
    .dsu-bar-right { gap: 8px; }
    .dsu-pick { gap: 7px; font-size: 13px; }
    .dsu-bar .dsu-select, .dsu-pick .dsu-select { height: 32px; padding: 0 28px 0 11px; border-radius: 9px; font-size: 13px; max-width: 208px; }
    .dsu-bar .dsu-btn { height: 32px; padding: 0 15px; font-size: 13px; }
    .dsu-list-head { padding: 13px 18px 12px; }
    .dsu-th { font-size: 14px; font-weight: 720; letter-spacing: 0.035em; color: #f0f2f6; }
    .dshu-page[data-scheme='light'] .dsu-th { color: #232b3a; }
    .dsu-group-head { padding: 11px 18px 8px; font-size: 14px; font-weight: 700; color: #eef0f5; }
    .dshu-page[data-scheme='light'] .dsu-group-head { color: #1f2937; }
    .dsu-group-count { margin-left: 6px; font-size: 13px; font-weight: 560; color: var(--dshu-dim); }
    .dsu-group-note { margin-left: 9px; font-size: 12.5px; font-weight: 450; color: var(--dshu-dim); }
    .dsu-row { padding: 10px 18px; min-height: 48px; }
    .dsu-origin { font-size: 11px; padding: 2px 7px; line-height: 1.55; border-radius: 6px; }
    .dsu-origin-host { gap: 8px; }
    .dsu-namebtn { gap: 6px; }
    .dsu-name-text { font-size: 14.5px; font-weight: 625; letter-spacing: 0.002em; }
    .dsu-row.quiet .dsu-name-text { font-weight: 540; }
    .dsu-namebtn .dsu-chev { width: 14px; height: 14px; }
    .dsu-health { font-size: 13px; }
    .dsu-health.bad { font-weight: 620; }
    .dsu-vers { gap: 7px; font-size: 13.5px; }
    .dsu-arrow { font-size: 13px; }
    .dsu-vto { font-weight: 680; }
    .dsu-sline { gap: 7px; font-size: 13.5px; font-weight: 540; }
    .dsu-status.tone-good .dsu-sline { color: #d4d9e5; }
    .dsu-status.tone-accent .dsu-sline { font-weight: 610; }
    .dsu-snote { padding-left: 0; font-size: 12px; line-height: 1.5; color: var(--dshu-dim); }
    .dsu-more { width: 28px; height: 28px; border-radius: 8px; }
    .dsu-more svg { width: 16px; height: 16px; }
    .dsu-detail { margin: -1px 18px 12px 58px; padding: 15px 17px 16px; border-radius: 12px; }
    .dsu-desc { margin-bottom: 11px; font-size: 14px; line-height: 1.7; color: var(--dshu-fg-2); }
    .dsu-facts { gap: 7px; }
    .dsu-fact { min-height: 26px; padding: 3px 9px; gap: 6px; border-radius: 7px; font-size: 12px; }
    .dsu-fact svg { width: 12px; height: 12px; }
    .dsu-actrow { gap: 7px; margin-top: 12px; }
    .dsu-act { height: 30px; padding: 0 13px; gap: 6px; border-radius: 8px; font-size: 13px; font-weight: 530; }
    .dsu-act svg { width: 12px; height: 12px; }

    /* Below the wide table breakpoint there is not enough room for a name,
       six columns, and the independent uninstall action on one line. Stack
       each row with fixed tracks so columns never jump between rows. Status
       keeps its first line together; health and versions share line two. */
    @media (min-width: 761px) and (max-width: 1311px) {
      .dsu-list-head { display: none; }
      .dsu-row { grid-template-columns: 20px minmax(0, 1fr) auto auto; grid-template-areas: 'pick name status ops' 'pick health vers vers'; row-gap: 6px; column-gap: 8px; padding: 11px 16px; align-items: center; }
      .dsu-pkcell { grid-area: pick; align-self: start; margin-top: 2px; min-height: 0; }
      .dsu-origin-host { grid-area: name; }
      .dsu-health { grid-area: health; justify-self: start; text-align: left; }
      .dsu-vers { grid-area: vers; justify-self: end; }
      .dsu-status { grid-area: status; align-items: flex-end; justify-self: end; max-width: 210px; }
      .dsu-ops { grid-area: ops; align-self: start; justify-self: end; width: auto; }
      .dsu-detail { margin: -1px 12px 11px; }
    }

    @media (min-width: 1312px) {
      /* Give the single-line table the full pane width: two long scoped names
         and a prerelease target all have to fit together with Uninstall. */
      .dshu-page.dsu-shell { padding-left: 20px; padding-right: 20px; }
      .dsu-list-head, .dsu-row { grid-template-columns: 18px minmax(0, 1fr) 90px 138px 160px 158px; column-gap: 7px; }
      .dsu-list-head { padding-left: 16px; padding-right: 16px; }
      .dsu-row { padding-left: 16px; padding-right: 16px; }
      .dsu-detail { margin-left: 56px; margin-right: 16px; }
      .dsu-th.ext, .dsu-th.ver { justify-self: end; }
      .dsu-th.st { justify-self: center; }
      .dsu-th.op { justify-self: start; }
      .dsu-health { justify-self: end; text-align: right; }
      /* Keep the version inside its track. Normal versions stay right-aligned;
         an unusually long prerelease target yields an ellipsis instead of
         spilling left over the health column. */
      .dsu-vers { justify-self: end; max-width: 100%; }
      .dsu-vcur, .dsu-arrow { flex: none; }
      .dsu-vto { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
      .dsu-status { justify-self: center; align-items: center; }
      .dsu-ops { justify-self: start; justify-content: flex-start; }
    }
    @media (max-width: 760px) {
      .dshu-page.dsu-shell { padding: 18px 14px 24px; }
    }

    /* One calm table at normal widths, based on the 1.1.2 column layout.
       There is no action column: the row itself (and the name button) opens
       the detail panel. Four data columns get the space that used to be
       reserved for per-row buttons, so names, versions and notes breathe. */
    .dshu-page.dsu-shell { container-type: inline-size; container-name: dsu-page; }
    @container dsu-page (min-width: 720px) {
      .dshu-page .dsu-list-head {
        display: grid; grid-template-columns: 20px minmax(0, 1.57fr) minmax(0, 0.56fr) minmax(0, 0.77fr) minmax(0, 1fr);
        column-gap: 14px; align-items: center; padding: 12px 18px 11px;
      }
      .dshu-page .dsu-row {
        display: grid; grid-template-columns: 20px minmax(0, 1.57fr) minmax(0, 0.56fr) minmax(0, 0.77fr) minmax(0, 1fr);
        grid-template-areas: none; column-gap: 14px; row-gap: 0; align-items: center; padding: 10px 18px; min-height: 48px;
      }
      .dshu-page .dsu-row > .dsu-pkcell,
      .dshu-page .dsu-row > .dsu-origin-host,
      .dshu-page .dsu-row > .dsu-health,
      .dshu-page .dsu-row > .dsu-vers,
      .dshu-page .dsu-row > .dsu-status { grid-area: auto; align-self: center; }
      .dshu-page .dsu-row > .dsu-pkcell { justify-self: start; width: 20px; min-height: 0; }
      .dshu-page .dsu-row > .dsu-origin-host { justify-self: stretch; min-width: 0; }
      .dshu-page .dsu-row > .dsu-health { justify-self: start; width: auto; max-width: 100%; text-align: left; }
      .dshu-page .dsu-row > .dsu-vers { justify-self: start; max-width: 100%; }
      .dshu-page .dsu-row > .dsu-status { justify-self: start; align-items: flex-start; width: 100%; max-width: 100%; }
      .dshu-page .dsu-list-head .dsu-th.name,
      .dshu-page .dsu-list-head .dsu-th.ext,
      .dshu-page .dsu-list-head .dsu-th.ver,
      .dshu-page .dsu-list-head .dsu-th.st { justify-self: start; }
      .dshu-page .dsu-detail { margin: -1px 18px 12px 52px; }
    }
    /* The desktop app is commonly ~850 CSS px wide (the sidebar collapses to
       icons at 1.5x DPI). Keep the same four-column table there instead of
       switching to the narrow stacked cards only on the desktop surface. */
    @container dsu-page (min-width: 720px) and (max-width: 880px) {
      .dshu-page .dsu-list-head { column-gap: 10px; padding: 12px 14px 11px; }
      .dshu-page .dsu-row { column-gap: 10px; padding: 10px 14px; }
      .dshu-page .dsu-row > .dsu-health, .dshu-page .dsu-row > .dsu-vers, .dshu-page .dsu-row > .dsu-status { font-size: 12.5px; }
      .dshu-page .dsu-row > .dsu-health { letter-spacing: -0.01em; }
      .dshu-page .dsu-name-text { font-size: 13.5px; }
      .dshu-page .dsu-detail { margin: -1px 14px 12px 44px; }
    }
    @container dsu-page (max-width: 719.98px) {
      .dshu-page .dsu-list-head { display: none; }
      .dshu-page .dsu-row {
        display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; grid-template-areas: 'pick name status' 'pick health vers';
        row-gap: 6px; column-gap: 10px; align-items: center; padding: 12px 16px; min-height: 0;
      }
      .dshu-page .dsu-row > .dsu-pkcell { grid-area: pick; align-self: start; margin-top: 2px; min-height: 0; }
      .dshu-page .dsu-row > .dsu-origin-host { grid-area: name; justify-self: stretch; }
      .dshu-page .dsu-row > .dsu-health { grid-area: health; justify-self: start; width: auto; padding-left: 27px; text-align: left; }
      .dshu-page .dsu-row > .dsu-vers { grid-area: vers; justify-self: end; }
      .dshu-page .dsu-row > .dsu-status { grid-area: status; justify-self: end; align-items: flex-end; max-width: 220px; text-align: right; }
      .dshu-page .dsu-row > .dsu-status .dsu-sline { justify-content: flex-end; }
      .dshu-page .dsu-row > .dsu-status .dsu-snote { text-align: right; }
      .dshu-page .dsu-detail { margin: -1px 12px 11px; }
    }

    /* Rollback version picker: every expanded plugin exposes the entry; only
       npm registry and alias installs can return a published version list. */
    .dsu-rbpanel { margin-top: 12px; padding: 13px 13px 12px; border-radius: 12px; border: 1px solid rgba(124, 138, 255, 0.25); background: rgba(101, 116, 255, 0.065); }
    .dshu-page[data-scheme='light'] .dsu-rbpanel { background: #f5f7ff; border-color: rgba(67, 84, 230, 0.22); }
    .dsu-rbhead { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 4px 12px; margin-bottom: 8px; }
    .dsu-rbhead b { min-width: 0; font-size: 13px; font-weight: 660; color: var(--dshu-fg); overflow-wrap: anywhere; }
    .dsu-rbmeta { font-size: 11.5px; color: var(--dshu-dim); white-space: nowrap; font-variant-numeric: tabular-nums; }
    .dsu-rbnote { display: flex; align-items: center; gap: 8px; padding: 14px 4px; font-size: 12.5px; color: var(--dshu-fg-2); }
    .dsu-rberr { padding: 9px 11px; border-radius: 8px; border: 1px solid rgba(248, 113, 113, 0.23); background: rgba(248, 113, 113, 0.075); color: #ffabab; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
    .dshu-page[data-scheme='light'] .dsu-rberr { color: #a51d1d; background: #fff1f1; border-color: #f5bcbc; }
    .dsu-rbtools { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }
    .dsu-rbsearch { flex: 1; min-width: 150px; height: 32px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--dshu-line-2); background: var(--dshu-card-2); color: var(--dshu-fg); font: inherit; font-size: 12.5px; outline: none; }
    .dsu-rbsearch::placeholder { color: var(--dshu-dim); opacity: 0.9; }
    .dsu-rbsearch:focus { border-color: var(--dshu-accent); box-shadow: 0 0 0 2px rgba(101, 116, 255, 0.14); }
    .dsu-rbcount { flex: none; margin-left: auto; font-size: 11.5px; color: var(--dshu-dim); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .dsu-rbnotes { margin: 8px 0; font-size: 11.5px; line-height: 1.55; color: var(--dshu-dim); }
    .dsu-rblist { display: grid; grid-template-columns: repeat(auto-fill, minmax(215px, 1fr)); gap: 5px; max-height: 226px; overflow-x: hidden; overflow-y: auto; padding: 2px 3px 2px 0; scrollbar-width: thin; scrollbar-color: var(--dshu-line-2) transparent; }
    .dsu-rbopt { display: flex; align-items: center; gap: 7px; min-width: 0; min-height: 32px; padding: 4px 8px; border-radius: 8px; border: 1px solid transparent; cursor: pointer; font-size: 12px; }
    .dsu-rbopt:hover { background: rgba(255, 255, 255, 0.04); }
    .dshu-page[data-scheme='light'] .dsu-rbopt:hover { background: rgba(15, 23, 42, 0.045); }
    .dsu-rbopt.on { background: rgba(101, 116, 255, 0.13); border-color: rgba(124, 138, 255, 0.38); }
    .dshu-page[data-scheme='light'] .dsu-rbopt.on { background: #e8edff; border-color: rgba(67, 84, 230, 0.34); }
    .dsu-rbopt.off { opacity: 0.58; cursor: not-allowed; }
    .dsu-rbopt input { flex: none; width: 13px; height: 13px; margin: 0; accent-color: var(--dshu-accent); }
    .dsu-rbver { flex: none; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; font-weight: 600; color: var(--dshu-fg); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .dsu-rbtag { flex: none; padding: 1px 5px; border-radius: 5px; border: 1px solid rgba(245, 165, 36, 0.28); background: rgba(245, 165, 36, 0.075); color: var(--dshu-warn-text); font-size: 10px; line-height: 1.55; white-space: nowrap; }
    .dsu-rbstate { min-width: 0; margin-left: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10.5px; color: var(--dshu-dim); }
    .dsu-rbopt.on .dsu-rbstate { color: var(--dshu-accent-text); font-weight: 600; }
    .dsu-rbstate.off { color: var(--dshu-warn-text); }
    .dsu-rbempty { grid-column: 1 / -1; padding: 17px 8px; text-align: center; color: var(--dshu-dim); font-size: 12px; line-height: 1.6; }
    .dsu-rbfoot { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--dshu-line); }
    .dsu-rbchosen { font-size: 11.5px; color: var(--dshu-fg-2); font-variant-numeric: tabular-nums; }
    .dsu-rbgrow { flex: 1; }
    .dsu-rbfoot .dsu-btn { height: 29px; padding: 0 12px; font-size: 12px; }
    .dsu-rbfoot .dsu-act { cursor: pointer; }

    /* Restore points are explicit snapshots: copying a package is not the same
       promise as a host transaction. Keep the scope and recovery state visible. */
    .dsu-restores { margin-top: 12px; padding: 13px; border-radius: 12px; border: 1px solid var(--dshu-line); background: var(--dshu-card-2); }
    .dsu-rhead { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 4px 12px; }
    .dsu-rhead b { font-size: 13px; color: var(--dshu-fg); }
    .dsu-rnote { margin: 6px 0 9px; color: var(--dshu-dim); font-size: 11.5px; line-height: 1.55; }
    .dsu-rlist { display: flex; flex-direction: column; gap: 6px; }
    .dsu-ritem { display: flex; align-items: center; flex-wrap: wrap; gap: 7px 10px; padding: 8px 9px; border-radius: 9px; border: 1px solid var(--dshu-line); background: var(--dshu-detail); }
    .dsu-rmain { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; min-width: 190px; flex: 1; }
    .dsu-rmain b { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; color: var(--dshu-fg); }
    .dsu-rarrow { color: var(--dshu-dim); font-size: 11px; }
    .dsu-rtag { padding: 1px 6px; border-radius: 6px; font-size: 10.5px; border: 1px solid var(--dshu-line-2); color: var(--dshu-fg-2); }
    .dsu-rtag.ready { color: var(--dshu-accent-text); border-color: rgba(124, 138, 255, 0.32); background: rgba(101, 116, 255, 0.09); }
    .dsu-rtag.restored { color: var(--dshu-good-text); border-color: rgba(62, 207, 132, 0.28); background: rgba(62, 207, 132, 0.075); }
    .dsu-rtag.needs-recovery { color: var(--dshu-warn-text); border-color: rgba(245, 165, 36, 0.3); background: rgba(245, 165, 36, 0.08); }
    .dsu-rmeta { display: flex; flex-wrap: wrap; gap: 2px 8px; width: 100%; color: var(--dshu-dim); font-size: 11px; line-height: 1.5; }
    .dsu-rdesc { margin: 8px 0 0; color: var(--dshu-dim); font-size: 11.5px; line-height: 1.55; }
    .dsu-ractions { display: flex; gap: 6px; flex-wrap: wrap; margin-left: auto; }
    .dsu-ractions .dsu-act { cursor: pointer; }
    .dsu-ractions .dsu-act.danger { color: var(--dshu-bad); }
    .dsu-ractions .dsu-act:disabled { cursor: not-allowed; opacity: 0.55; }

    /* The loaded updater package version stays visible below the pager. */
    .dsu-versionbar { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 7px; padding: 8px 18px 9px; border-top: 1px solid var(--dshu-line); color: var(--dshu-dim); background: rgba(255, 255, 255, 0.008); font-size: 11.5px; line-height: 1.5; }
    .dsu-versionname { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; letter-spacing: 0.01em; opacity: 0.82; }
    .dsu-versionnum { color: var(--dshu-fg-2); font-weight: 620; font-variant-numeric: tabular-nums; }
    .dsu-versiondot { width: 3px; height: 3px; border-radius: 50%; background: var(--dshu-dim); opacity: 0.65; }
    @container dsu-page (max-width: 560px) {
      .dsu-rblist { grid-template-columns: minmax(0, 1fr); max-height: 210px; }
      .dsu-rbmeta { white-space: normal; }
    }
    `;

    /**
     * The updater's one visual identity, shared by the sidebar glyph, the page
     * heading and icon.svg: a periwinkle circular arrow with a corner arrow,
     * sitting on the same rounded indigo tile (#242849 / #b8c3ff).
     */
    function UpdaterMark(props) {
      const size = props?.size && props.size > 0 ? props.size : 36;
      return h('svg', {
        viewBox: '0 0 36 36', width: size, height: size, 'aria-hidden': true, focusable: 'false', style: { display: 'block' },
      },
        h('path', {
          d: 'M18 9.5A11 11 0 1 0 29 20.5',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 3.2,
          strokeLinecap: 'round',
        }),
        h('path', { d: 'M18.6 5.4L25.4 9.5L18.6 13.6Z', fill: 'currentColor' }));
    }

    /**
     * Glyph shown in the left sidebar. The status dot is a fixed-size HTML span,
     * because a dot drawn in the 36-unit viewBox would be sub-pixel at 18 px.
     */
    function UpdaterGlyph(props) {
      const state = useStore();
      const size = props?.size && props.size > 0 ? props.size : 18;
      const report = state.report;
      // Ignored rows are still in the report so they can be restored, but they must
      // not colour the sidebar dot — dismissing a problem has to silence it.
      const rows = ((report && report.errors) || []).filter((row) => !row.ignored);
      const hasError =
        rows.some((row) => text(row.severity) !== 'warning') ||
        (Boolean(state.error) && state.errorSource === 'action');
      const hasWarning = !hasError && rows.some((row) => text(row.severity) === 'warning');
      const busy = Boolean(state.loading);
      return h(
        'span',
        { style: { position: 'relative', display: 'inline-flex', overflow: 'visible' } },
        h(UpdaterMark, { size }),
        hasError
          ? h('span', {
              'aria-hidden': true,
              style: {
                position: 'absolute',
                top: -1,
                right: -1,
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: '#dc2626',
                boxShadow: '0 0 0 1.5px var(--dsw-specific-sidebar-fill, transparent)',
              },
            })
          : null,
        !hasError && busy
          ? h('span', {
              'aria-hidden': true,
              style: {
                position: 'absolute',
                top: -1,
                right: -1,
                width: 5,
                height: 5,
                borderRadius: '50%',
                background: '#4a63c8',
                opacity: 0.9,
              },
            })
          : null,
        hasWarning
          ? h('span', {
              'aria-hidden': true,
              style: {
                position: 'absolute',
                top: -1,
                right: -1,
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: '#c2760c',
                boxShadow: '0 0 0 1.5px var(--dsw-specific-sidebar-fill, transparent)',
              },
            })
          : null,
      );
    }

    /** One status chip for a plugin row. */
    function StatusChip({ status, note }) {
      const noteKey = `note.${note}`;
      const noteText = note ? translate(noteKey) : '';
      const known = noteText && noteText !== noteKey ? noteText : '';
      return h(
        'span',
        { className: 'dshu-chip' },
        h('span', { className: `dshu-dot dshu-dot-${status}` }),
        h('span', null, translate(`status.${status}`) || text(status)),
        known ? h('span', { className: 'dshu-note' }, known) : null,
      );
    }

    /** Background timing, owned by the user; every change saves immediately. */
    function SettingsCard({ settings, saving }) {
      const value = settings ?? {};
      const minutes = Number(value.intervalMinutes) || 120;
      const choices = INTERVAL_CHOICES.includes(minutes)
        ? INTERVAL_CHOICES
        : [...INTERVAL_CHOICES, minutes].sort((a, b) => a - b);
      const label = (n) =>
        n >= 60 && n % 60 === 0
          ? translate('settings.hours', { n: n / 60 })
          : translate('settings.minutes', { n });
      /** One sliding switch; the hidden checkbox keeps keyboard and a11y intact. */
      const toggle = (id, textKey, checked, onToggle) =>
        h(
          'label',
          { className: 'dshu-switch', htmlFor: id },
          h('input', {
            id,
            type: 'checkbox',
            checked,
            onChange: (event) => onToggle(event.target.checked),
          }),
          h('span', { className: 'dshu-switch-track', 'aria-hidden': 'true' }),
          h('span', { className: 'dshu-switch-text' }, translate(textKey)),
        );
      return h(
        'div',
        { className: 'dshu-card' },
        h(
          'div',
          { className: 'dshu-card-head' },
          h('span', null, translate('settings.title')),
          h(
            'div',
            { className: 'dshu-head-right' },
            saving ? h('span', { className: 'dshu-saved' }, translate('settings.saving')) : null,
            h(
              'label',
              { className: 'dshu-headselect' },
              h('span', null, translate('settings.interval')),
              h(
                'select',
                {
                  value: String(minutes),
                  disabled: value.autoCheck === false,
                  onChange: (event) => {
                    void updateSettings({ intervalMinutes: Number(event.target.value) });
                  },
                },
                choices.map((choice) =>
                  h('option', { value: String(choice), key: choice }, label(choice)),
                ),
              ),
            ),
          ),
        ),
        h(
          'div',
          { className: 'dshu-settings dshu-settings-row' },
          toggle('dshu-auto-check', 'settings.autoCheck', value.autoCheck !== false, (checked) => {
            void updateSettings({ autoCheck: checked });
          }),
          toggle('dshu-startup', 'settings.startup', value.checkOnStartup !== false, (checked) => {
            void updateSettings({ checkOnStartup: checked });
          }),
          toggle('dshu-auto-update', 'settings.autoUpdate', value.autoUpdate !== false, (checked) => {
            void updateSettings({ autoUpdate: checked });
          }),
          h('p', { className: 'dshu-field-hint' }, translate('settings.autoCheckHint')),
        ),
      );
    }

    /** One plugin row: identity, versions, health, and its own actions. */
    function PluginRow({ row, busyKey, running, profileDir, selected, onSelect, pickMode }) {
      const name = text(row.name);
      const links = row.links ?? {};
      const intro = text(links.intro);
      const repo = text(links.repository);
      const source = text(links.source);
      const status = shownStatus(row);
      const failed = row.runtime?.failed ?? 0;
      const total = row.runtime?.total ?? 0;
      const missing = Array.isArray(row.deps?.missing) ? row.deps.missing : [];
      const optionalMissing = Array.isArray(row.deps?.optionalMissing) ? row.deps.optionalMissing : [];
      const installable = Array.isArray(row.deps?.installable) ? row.deps.installable : [];
      const dshRange = text(row.deps?.dsh);
      const hasNewer = Boolean(text(row.to)) && text(row.to) !== text(row.from);
      /**
       * A release the Host already refused (it needs a newer DSH) must not look
       * installable: the button stays disabled until the Host satisfies the range,
       * which is exactly what the warning row explains.
       */
      const blockedByHost = text(row.note) === 'incompatible-host';
      const requiresHost = text(row.requiresHost);
      const hostVersion = text(row.hostVersion);
      const hostNote = blockedByHost
        ? requiresHost
          ? translate('panel.hostNeeds', { range: requiresHost, current: hostVersion || '—' })
          : translate('panel.hostBlocked')
        : null;
      /** Only a real newer version can be installed; everything else is a dead button. */
      const canUpgrade = hasNewer && !blockedByHost;
      const isSelf = text(row.category) === 'self';
      const originKey = text(row.category) || 'registry';
      const busy = (key) => busyKey === `${name}:${key}`;
      const anyBusy = Boolean(busyKey) || running;
      /**
       * "Let DeepSeek fix it" appears when something is actionable: a newer
       * version, a missing peer (required *or* optional — installing an optional
       * one turns on the feature that needs it), a failed extension, or an npm
       * alias that cannot upgrade itself. A fully healthy row gets no button.
       */
      const needsAgent =
        canUpgrade ||
        missing.length > 0 ||
        optionalMissing.length > 0 ||
        failed > 0 ||
        text(row.note) === 'alias-manual';
      const [copied, setCopied] = React.useState(false);
      const [agentCopied, setAgentCopied] = React.useState(false);
      /** Armed uninstall: first click arms, second click removes. */
      const [confirmKill, setConfirmKill] = React.useState(false);
      const command = [
        profileDir ? `cd "${profileDir}"` : 'cd <profile 目录>',
        ...(missing.length > 0 ? [`pnpm add ${missing.join(' ')}`] : []),
      ].join('\n');

      return h(
        'div',
        { className: 'dshu-row' },
        h(
          'span',
          { className: 'dshu-pick' },
          // The per-row box only exists while bulk selection is on: the header box
          // turns the mode on (and selects everything), and turning it off hides
          // every row box again.
          pickMode && !isSelf
            ? h('input', {
                type: 'checkbox',
                checked: Boolean(selected),
                disabled: anyBusy,
                title: translate('panel.pickHint'),
                onChange: (event) => {
                  onSelect(name, event.target.checked);
                },
              })
            : null,
        ),
        h(
          'div',
          { className: 'dshu-nameblock' },
          h(
            'div',
            { className: 'dshu-name-row' },
            h(
              'span',
              { className: 'dshu-origin', title: text(row.spec) || name },
              translate(`origin.${originKey}`),
            ),
            intro
              ? h(
                  'a',
                  {
                    className: 'dshu-name dshu-link',
                    href: intro,
                    target: '_blank',
                    rel: 'noreferrer noopener',
                    title: `${name} — ${translate('link.intro')}`,
                  },
                  name,
                )
              : h('span', { className: 'dshu-name', title: name }, name),
          ),
          h(
            'div',
            { className: 'dshu-meta' },
            total > 0
              ? h(
                  'span',
                  { className: failed > 0 ? 'dshu-flag-bad' : undefined },
                  failed > 0
                    ? translate('row.fiberFailed', { n: failed })
                    : translate('row.fiberOk', { n: total }),
                )
              : null,
            missing.length > 0
              ? h(
                  'span',
                  { className: 'dshu-flag-warn' },
                  translate('row.depsMissing', { list: missing.join(', ') }),
                )
              : null,
            optionalMissing.length > 0
              ? h(
                  'span',
                  null,
                  translate('row.optionalMissing', { list: optionalMissing.join(', ') }),
                )
              : null,
            dshRange ? h('span', null, translate('row.dshNeeds', { range: dshRange })) : null,
          ),
          missing.length > 0
            ? h(
                'details',
                { className: 'dshu-guide' },
                h('summary', { style: { cursor: 'pointer' } }, translate('row.depsHow')),
                h('p', { style: { margin: '7px 0 0' } }, translate('row.depsWhy')),
                h(
                  'p',
                  { style: { margin: '7px 0 0' } },
                  installable.length > 0
                    ? `${translate('row.depsManual')} · ${installable.join(', ')}`
                    : translate('row.depsManual'),
                ),
                h('code', null, command),
                h(
                  'div',
                  { className: 'dshu-guide-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dshu-btn dshu-btn-sm',
                      onClick: () => {
                        const copy = navigator.clipboard && navigator.clipboard.writeText
                          ? navigator.clipboard.writeText(command)
                          : Promise.reject(new Error('no clipboard'));
                        Promise.resolve(copy)
                          .then(() => setCopied(true))
                          .catch(() => setCopied(false));
                      },
                    },
                    copied ? translate('row.depsCopied') : translate('row.depsCopy'),
                  ),
                ),
              )
            : null,
        ),
        h('span', { className: 'dshu-version' }, text(row.from) || '—'),
        h('span', { className: 'dshu-version' }, hasNewer ? text(row.to) : '—'),
        h(StatusChip, { status, note: row.note }),
        h(
          'div',
          { className: 'dshu-rowactions' },
          isSelf
            ? null
            : canUpgrade
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'dshu-btn dshu-btn-upgrade dshu-btn-sm',
                    disabled: anyBusy,
                    title: `${name} → ${text(row.to)}`,
                    onClick: () => {
                      void runAction(name, 'upgrade');
                    },
                  },
                  busy('upgrade') ? translate('action.busy') : translate('action.upgrade'),
                )
              : h(
                  'button',
                  {
                    type: 'button',
                    className: 'dshu-btn dshu-btn-upgrade dshu-btn-sm',
                    disabled: true,
                    title: blockedByHost
                      ? hostNote
                      : translate('action.upToDate'),
                  },
                  blockedByHost ? translate('action.upgradeBlocked') : translate('action.upgrade'),
                ),
          needsAgent
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dshu-btn dshu-btn-agent dshu-btn-sm',
                  title: translate('action.agentHint'),
                  onClick: () => {
                    const prompt = buildAgentPrompt(row, profileDir);
                    const copy = navigator.clipboard && navigator.clipboard.writeText
                      ? navigator.clipboard.writeText(prompt)
                      : Promise.reject(new Error('no clipboard'));
                    Promise.resolve(copy)
                      .then(() => {
                        setAgentCopied(true);
                        setTimeout(() => setAgentCopied(false), 4_000);
                      })
                      .catch(() => setAgentCopied(false));
                  },
                },
                agentCopied ? translate('action.agentCopied') : translate('action.agent'),
              )
            : null,
          failed > 0
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dshu-btn dshu-btn-warn dshu-btn-sm',
                  disabled: anyBusy,
                  onClick: () => {
                    void runAction(name, 'repair');
                  },
                },
                busy('repair') ? translate('action.busy') : translate('action.repair'),
              )
            : null,
          installable.length > 0
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dshu-btn dshu-btn-warn dshu-btn-sm',
                  disabled: anyBusy,
                  onClick: () => {
                    void runAction(name, 'install-deps');
                  },
                },
                busy('install-deps') ? translate('action.busy') : translate('action.deps'),
              )
            : null,
          repo
            ? h(
                'a',
                {
                  className: 'dshu-btn dshu-btn-repo dshu-btn-sm',
                  href: repo,
                  target: '_blank',
                  rel: 'noreferrer noopener',
                  title: repo,
                },
                translate('link.repository'),
              )
            : null,
          source
            ? h(
                'a',
                {
                  className: 'dshu-btn dshu-btn-source dshu-btn-sm',
                  href: source,
                  target: '_blank',
                  rel: 'noreferrer noopener',
                  title: source,
                },
                translate('link.source'),
              )
            : h(
                'button',
                {
                  type: 'button',
                  className: 'dshu-btn dshu-btn-source dshu-btn-sm',
                  title: text(links.sourceText) || name,
                  disabled: !links.local || !text(links.sourceText),
                  onClick: () => {
                    void runOpenPath(text(links.sourceText));
                  },
                },
                translate('link.local'),
              ),
          // Two-step destructive action: the first click arms it, the second one
          // removes the bundle. Arming expires so a stray click cannot linger.
          isSelf
            ? null
            : h(
                'button',
                {
                  type: 'button',
                  className: `dshu-btn dshu-btn-sm ${confirmKill ? 'dshu-btn-danger' : 'dshu-btn-danger-line'}`,
                  disabled: anyBusy,
                  title: confirmKill
                    ? translate('action.uninstallArmHint')
                    : translate('action.uninstallHint'),
                  onClick: () => {
                    if (!confirmKill) {
                      setConfirmKill(true);
                      setTimeout(() => setConfirmKill(false), 5000);
                      return;
                    }
                    setConfirmKill(false);
                    void runAction(name, 'uninstall');
                  },
                },
                confirmKill
                  ? translate('action.uninstallArm')
                  : translate('action.uninstall'),
              ),
        ),
      );
    }

    /** Carry this machine's setup to another device as one JSON file. */
    function SyncCard({ report, busy, exported, syncError }) {
      const fileRef = React.useRef(null);
      const sync = report && report.sync ? report.sync : null;
      const items = (sync && sync.items) || [];
      const counts = { installed: 0, present: 0, failed: 0 };
      for (const item of items) {
        if (item.status === 'installed') counts.installed += 1;
        else if (item.status === 'present') counts.present += 1;
        else if (item.status === 'failed') counts.failed += 1;
      }
      const hasPlugins = Boolean(report && (report.plugins ?? []).length);
      return h(
        'div',
        { className: 'dshu-card' },
        h('div', { className: 'dshu-card-head' }, translate('sync.title')),
        h(
          'div',
          { className: 'dshu-sync' },
          h('div', { className: 'dshu-sync-note' }, translate('sync.hint')),
          h(
            'div',
            { className: 'dshu-sync-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'dshu-btn dshu-btn-success',
                disabled: !hasPlugins || busy,
                title: hasPlugins ? undefined : translate('sync.empty'),
                onClick: () => {
                  void runExport();
                },
              },
              translate('sync.export'),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dshu-btn dshu-btn-upgrade',
                disabled: busy,
                onClick: () => {
                  if (fileRef.current) fileRef.current.click();
                },
              },
              busy ? translate('sync.importing') : translate('sync.import'),
            ),
            h('input', {
              ref: fileRef,
              type: 'file',
              accept: '.json,application/json',
              className: 'dshu-file',
              onChange: async (event) => {
                const file = event.target.files && event.target.files[0];
                event.target.value = '';
                if (!file) return;
                try {
                  const raw = await file.text();
                  const document = JSON.parse(raw);
                  if (!document || document.format !== 'dsh-updater/sync') {
                    commit({ syncError: translate('sync.invalid') });
                    return;
                  }
                  await runImportDocument(document);
                } catch (error) {
                  commit({ syncError: translate('sync.unreadable', { reason: describe(error) }) });
                }
              },
            }),
            exported && (exported.path || exported.copied)
              ? h(
                  'span',
                  { className: 'dshu-sync-note' },
                  exported.path
                    ? translate('sync.exported', { path: exported.path })
                    : translate('sync.exportedClipboard'),
                )
              : null,
          ),
          syncError
            ? h('div', { className: 'dshu-sync-note dshu-sync-bad' }, translate('sync.error', { reason: syncError }))
            : null,
          sync && sync.running ? h('div', { className: 'dshu-sync-note' }, translate('sync.importing')) : null,
          sync && sync.settingsOnly
            ? h('div', { className: 'dshu-sync-note dshu-sync-ok' }, translate('sync.settingsOnly'))
            : null,
          sync && sync.error
            ? h('div', { className: 'dshu-sync-note dshu-sync-bad' }, translate('sync.error', { reason: sync.error }))
            : null,
          items.length > 0
            ? h(
                'div',
                null,
                h('div', { className: 'dshu-sync-note' }, translate('sync.done', counts)),
                h(
                  'ul',
                  { className: 'dshu-sync-list' },
                  items.map((item, index) =>
                    h(
                      'li',
                      { key: `${text(item.name)}-${index}` },
                      h(
                        'span',
                        {
                          className:
                            item.status === 'failed'
                              ? 'dshu-sync-bad'
                              : item.status === 'installed'
                                ? 'dshu-sync-ok'
                                : 'dshu-sync-dim',
                        },
                        translate(`sync.${text(item.status)}`) || text(item.status),
                      ),
                      h('span', null, text(item.name)),
                      item.reason
                        ? h('span', { className: 'dshu-sync-dim' }, text(item.reason).slice(0, 140))
                        : null,
                    ),
                  ),
                ),
              )
            : null,
          h('div', { className: 'dshu-sync-note' }, translate('sync.limit')),
        ),
      );
    }

    /** The panel that id `updater` selects in the main column. */
    const DSU_ICONS = {
      refresh: ['M20 12a8 8 0 1 1-2.34-5.66', 'M20 4v5h-5'],
      sliders: ['M4 7h8', 'M16 7h4', 'M4 17h3', 'M11 17h9', 'M15 4v6', 'M8 14v6'],
      layers: ['M12 3 3 8l9 5 9-5-9-5Z', 'M3 12.5l9 5 9-5', 'M3 16.5l9 5 9-5'],
      check: ['M5 12.5l4.5 4.5L19 7.5'],
      close: ['M6 6l12 12', 'M18 6L6 18'],
      down: ['M6 9l6 6 6-6'],
      up: ['M6 15l6-6 6 6'],
      external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v5H5V7h5'],
      copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
      arrow: ['M5 12h14', 'M13 6l6 6-6 6'],
      plug: ['M9 3v5', 'M15 3v5', 'M6 8h12v3a6 6 0 0 1-12 0V8Z', 'M12 17v4'],
      wrench: ['M14.7 6.3a4 4 0 0 0-5.2 5.2L4 17l3 3 5.5-5.5a4 4 0 0 0 5.2-5.2l-2.6 2.6-2.6-2.6 2.2-3Z'],
      copycheck: ['M5 12.5l4 4L19 6'],
      retire: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13'],
      power: ['M12 3v8', 'M6.3 6.8a8 8 0 1 0 11.4 0'],
    };

    function DsuIcon(props) {
      const name = props && props.name;
      const size = (props && props.size) || 16;
      return h(
        'svg',
        {
          className: `dsu-ic${props && props.className ? ` ${props.className}` : ''}`,
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        (DSU_ICONS[name] || []).map((d) => h('path', { key: d, d })),
      );
    }

    /** Verified format=1 indexes. Only add a preset here after a real fetch. */
    const DSU_PRESETS = [
      { id: 'dshopen', mark: '开', name: 'dshopen 开放市场', note: '社区开放目录', desc: '开放收录的 DSH 插件市场索引。', url: 'https://dshopen.org/index.json' },
      { id: 'dshso', mark: '验', name: 'DSH.SO 认证市场', note: '全量', desc: '安装验证与安全审计目录 · 约 1.8 万个条目。', url: 'https://cdn.dsh.so/market/index.json' },
      { id: 'dshso-top', mark: '榜', name: 'DSH.SO 精选榜', note: '精选', desc: '排行榜精选索引，体积小、读取快 · 约 1200 个条目。', url: 'https://cdn.dsh.so/market/top-rank.json' },
      { id: 'dshmarket', mark: '市', name: 'dsh.market', note: '社区', desc: '社区插件索引 · 约 8900 个条目。', url: 'https://dshmarket.com/index.json' },
      { id: 'awesome', mark: 'A', name: 'Awesome DSH Plugin', note: '精选', desc: 'awesome-dsh-plugin.com 官方索引 · 约 9000 个条目。', url: 'https://awesome-dsh-plugin.com/index.json' },
      { id: 'awesome-cdn', mark: '镜', name: 'Awesome DSH Plugin', note: 'jsDelivr 镜像', desc: '同一个目录的 CDN 镜像，主站慢时可切换。', url: 'https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json' },
      { id: 'dshfind', mark: 'F', name: 'DSH Find', note: '搜索', desc: 'dshfind 的社区搜索索引 · 约 1.25 万条。', url: 'https://api.dshfind.com/market/dsh-index.json' },
    ];

    /**
     * Decide whether opening the panel should start a full Host check.
     * With scheduled checks enabled the Host timer already owns freshness, so
     * opening or reopening the panel must stay read-only. With scheduling off,
     * the panel remains the documented checked-on-open path after 5 minutes.
     */
    function shouldCheckOnOpen(report, now = Date.now()) {
      if (!report) return true;
      if (report.running) return false;
      const settings = report.settings || {};
      const schedule = report.runtime && report.runtime.schedule;
      if (settings.autoCheck !== false && schedule && schedule.autoCheck) return false;
      const finished = Number(report.finishedAt) || 0;
      if (!finished) return true;
      return (now - finished) / 60000 > STALE_REPORT_MINUTES;
    }

    function UpdaterPage() {
      const state = useStore();
      const started = React.useRef(false);
      const toastTimer = React.useRef(null);
      const [openRows, setOpenRows] = React.useState(() => new Set());
      const [confirmKill, setConfirmKill] = React.useState(null);
      const [confirmDiscard, setConfirmDiscard] = React.useState(null);
      const discardTimer = React.useRef(null);
      const [rollbackPanel, setRollbackPanel] = React.useState(null);
      const [copiedTag, setCopiedTag] = React.useState('');
      const [notice, setNotice] = React.useState(null);
      const [sheet, setSheet] = React.useState(null);
      const [syncTab, setSyncTab] = React.useState('code');
      const [sourceDraft, setSourceDraft] = React.useState('');
      const [sourceCopied, setSourceCopied] = React.useState('');
      const [confirmSource, setConfirmSource] = React.useState('');
      const [autoReloading, setAutoReloading] = React.useState(false);

      const flash = (message, tone = 'ok') => {
        if (toastTimer.current) clearTimeout(toastTimer.current);
        setNotice({ text: message, tone });
        toastTimer.current = setTimeout(() => setNotice(null), 4200);
      };
      const copyText = async (value, tag, success) => {
        try {
          if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('剪贴板不可用');
          await navigator.clipboard.writeText(value);
          setCopiedTag(tag);
          setTimeout(() => setCopiedTag((current) => (current === tag ? '' : current)), 2600);
          if (success) flash(success);
          return true;
        } catch (error) {
          flash(`复制失败：${describe(error)}`, 'bad');
          return false;
        }
      };

      const probeScheme = () => {
        const page = document.querySelector('.dshu-page');
        if (!page) return;
        const probe = document.createElement('span');
        probe.style.cssText = 'position:absolute;left:-9999px;top:0;color:var(--dshu-fg)';
        page.appendChild(probe);
        const resolved = getComputedStyle(probe).color;
        probe.remove();
        const parts = resolved.match(/[\d.]+/g);
        if (!parts) return;
        const [r, g, b] = parts.slice(0, 3).map(Number);
        const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        // The probe reads the label (foreground) color: light text belongs to
        // a dark surface, dark text to a light surface.
        const scheme = luminance > 0.5 ? 'dark' : 'light';
        if (page.dataset.scheme !== scheme) page.dataset.scheme = scheme;
      };

      React.useEffect(() => {
        if (started.current) return;
        started.current = true;
        commit({ syncCode: null, codeCopied: false, showImport: false, codeInput: '', page: 1 });
        requestAnimationFrame(probeScheme);
        void readStatus().then((report) => {
          if (shouldCheckOnOpen(report)) void runCheck();
        });
        void refreshAccount();
        return () => {
          if (toastTimer.current) clearTimeout(toastTimer.current);
        };
      }, []);

      React.useEffect(() => {
        requestAnimationFrame(probeScheme);
      });

      /**
       * Reload after any real install, whether it came from a row button, the
       * upgrade-all batch, or a silent background check. The Host's monotonic
       * install sequence is observed in `commit`, so no transient toast or
       * per-click action has to be tracked here. A package transaction must be
       * completely over before the page is refreshed.
       */
      const refreshPending = Boolean(state.refreshPending);
      const liveForRefresh = state.report;
      const refreshBusy = Boolean(state.actionBusy) || Boolean(state.loading) || Boolean(state.upgradeBusy)
        || Boolean(liveForRefresh && (liveForRefresh.running
          || (liveForRefresh.upgradeAll && liveForRefresh.upgradeAll.running)
          || (liveForRefresh.sync && liveForRefresh.sync.running)
          || (liveForRefresh.accountSync && liveForRefresh.accountSync.running)))
        || Boolean(state.accountBusy) || Boolean(state.syncBusy);
      React.useEffect(() => {
        if (!refreshPending || refreshBusy) {
          if (autoReloading) setAutoReloading(false);
          return undefined;
        }
        setAutoReloading(true);
        const timer = setTimeout(() => {
          try {
            window.location.reload();
          } catch (error) {
            setAutoReloading(false);
            commit({ refreshPending: false });
            flash('页面自动刷新失败，请手动刷新（Ctrl+R / ⌘R）。', 'bad');
          }
        }, 1200);
        return () => clearTimeout(timer);
      }, [refreshPending, refreshBusy]);

      const live = state.report;
      const liveRows = live ? (live.plugins || []).length || (live.errors || []).length : 0;
      const display = liveRows ? live : state.settled || live;
      const running = Boolean(state.loading) || Boolean(live && live.running);
      const retryingSources = Boolean(state.retryingSources) || Boolean(live && live.retryingSources);
      const settings = state.settings || {};
      const rows = ((display && display.plugins) || []).filter((row) => row && row.name);
      const profileDir = text(display && display.runtime && display.runtime.profileDir);
      const selfVersion = rows.find((row) => text(row.name) === 'dsh-panel-updater');
      const updaterVersion = text(display && display.runtime && display.runtime.version)
        || text(selfVersion && selfVersion.from);
      const installedUpdaterVersion = text(selfVersion && selfVersion.from);
      const updaterVersionMismatch = Boolean(
        updaterVersion && installedUpdaterVersion
        && updaterVersion.replace(/^v/i, '') !== installedUpdaterVersion.replace(/^v/i, ''),
      );
      const upgradeAll = (live && live.upgradeAll) || null;
      const upgradeRunning = Boolean(state.upgradeBusy) || Boolean(upgradeAll && upgradeAll.running);
      const upgradeItems = Array.isArray(upgradeAll && upgradeAll.items) ? upgradeAll.items : [];
      const upgradeDone = Number(upgradeAll && upgradeAll.processed !== undefined ? upgradeAll.processed : upgradeItems.length) || 0;
      const upgradeTotal = Number(upgradeAll && upgradeAll.total) || 0;
      const upgradeCurrent = text(upgradeAll && upgradeAll.current);
      const upgradeCancelRequested = Boolean(upgradeAll && upgradeAll.cancelRequested);
      // Reports from older updater builds have no capability table. Only an
      // explicit `false` from a newer Host hides an action; missing stays optimistic.
      const managerApi = display && display.runtime && display.runtime.capabilities
        && display.runtime.capabilities.pluginManager
        ? display.runtime.capabilities.pluginManager.methods || {}
        : null;
      const supportsApi = (method) => !managerApi || managerApi[method] !== false;
      const accountBusy = Boolean(state.accountBusy) || applyRunning(live);
      const syncBusy = Boolean(state.syncBusy) || Boolean(live && live.sync && live.sync.running)
        || Boolean(live && live.accountSync && live.accountSync.running);
      const anyBusy = Boolean(state.actionBusy) || running || retryingSources
        || upgradeRunning || accountBusy || syncBusy;
      const statusText = (status) => {
        const value = translate(`status.${status}`);
        return value && value !== `status.${status}` ? value : ({ repaired: '已修复', updated: '已更新', available: '可更新', skipped: '跳过', unknown: '未核对', failed: '失败', current: '最新' }[status] || status);
      };
      const noteText = (note) => {
        if (!note) return '';
        const value = translate(`note.${note}`);
        return value && value !== `note.${note}` ? value : note;
      };
      const repairSuccess = (name) => {
        const action = state.lastAction;
        if (!action || action.action !== 'repair' || action.name !== name || action.ok === false) return false;
        if (action.status === 'remounted') return true;
        if (action.status !== 'repaired') return false;
        return !(Array.isArray(action.rows) && action.rows.some((item) => item && item.error));
      };
      const viewAll = rows.map((row, index) => {
        const name = text(row.name);
        const category = text(row.category) || 'registry';
        // A registry-installed updater describes its real origin just like any
        // other npm package. A linked/dev or Git checkout stays in the local
        // group; its API category is still "self" for the safety guards below.
        const merged = category === 'self'
          ? (row.selfUpdateable === true ? 'registry' : 'local')
          : category === 'git' ? 'local' : category;
        const rawStatus = shownStatus(row);
        const repaired = repairSuccess(name);
        const blocked = text(row.note) === 'incompatible-host';
        const failed = Number(row.runtime && row.runtime.failed) || 0;
        const total = Number(row.runtime && row.runtime.total) || 0;
        const from = text(row.from);
        const to = text(row.to);
        const hasNewer = Boolean(to) && to !== from && to !== '—';
        const rawNote = text(row.note);
        const note = repaired ? '扩展已重新挂载' : rawNote;
        const versionIgnored = rawNote === 'version-ignored';
        const failedRow = rawStatus === 'failed' || failed > 0;
        const unverified = !repaired && !blocked && !failedRow
          && (['skipped', 'unknown'].includes(rawStatus) || UNVERIFIED_NOTES.has(rawNote));
        const checkKey = `${name}@${from || 'unknown'}`;
        const ignoredChecks = Array.isArray(settings.ignoredChecks) ? settings.ignoredChecks : [];
        const checkIgnored = unverified && ignoredChecks.includes(checkKey);
        const status = repaired ? 'repaired' : blocked ? 'blocked' : checkIgnored ? 'ignored' : rawStatus;
        const canUpgrade =
          hasNewer &&
          supportsApi('updateBundle') &&
          !['failed', 'skipped', 'updated', 'repaired'].includes(rawStatus) &&
          !repaired;
        const isSelf = name === 'dsh-panel-updater' || category === 'self';
        const selfUpdateable = isSelf && row.selfUpdateable === true;
        const links = row.links || {};
        const deps = row.deps || {};
        const missing = Array.isArray(deps.missing) ? deps.missing : [];
        const optionalMissing = Array.isArray(deps.optionalMissing) ? deps.optionalMissing : [];
        const installable = Array.isArray(deps.installable) ? deps.installable : [];
        const origin = merged === 'local' ? '本地' : merged === 'git' ? 'git' : 'npm';
        const blockedDetail = blocked
          ? `需要 DSH ${text(row.requiresHost) || '更高版本'}，当前 ${text(row.hostVersion) || '版本较旧'}`
          : '';
        const displayNote = blockedDetail || (checkIgnored ? noteText('unverified-ignored') : noteText(note));
        const needsAgent = canUpgrade || missing.length > 0 || failed > 0 || rawStatus === 'failed' || blocked || text(row.note) === 'alias-manual';
        const filter = (rawStatus === 'failed' || failed > 0) && !repaired
          ? 'problem'
          : blocked
            ? 'blocked'
            : versionIgnored
            ? 'ignored'
            : checkIgnored
            ? 'ignored'
            : unverified
            ? 'unknown'
            : canUpgrade
              ? 'upgrade'
              : 'current';
        return { row, index, name, category: merged, rawStatus, status, repaired, failed, total, from, to, hasNewer, note, displayNote, canUpgrade, isSelf, selfUpdateable, links, deps, missing, optionalMissing, installable, origin, blocked, needsAgent, filter, unverified, checkIgnored, checkKey };
      });
      const counts = { all: viewAll.length, upgrade: 0, problem: 0, blocked: 0, unknown: 0, ignored: 0, current: 0 };
      for (const item of viewAll) counts[item.filter] += 1;
      const CHIPS = [
        ['all', '全部', ''],
        ...(counts.upgrade > 0 ? [['upgrade', '可更新', 'accent']] : []),
        ...(counts.problem > 0 ? [['problem', '有问题', 'bad']] : []),
        ...(counts.blocked > 0 ? [['blocked', '需升级 DSH', 'dim']] : []),
        ...(counts.unknown > 0 ? [['unknown', '未核对', 'dim']] : []),
        ...(counts.ignored > 0 ? [['ignored', '已忽略', 'dim']] : []),
        ['current', '已是最新', 'good'],
      ];
      const requestedFilter = CHIPS.some(([key]) => key === state.filter) ? state.filter : 'all';
      const filter = requestedFilter === 'all' ? 'all' : requestedFilter;
      React.useEffect(() => {
        if (state.filter && state.filter !== filter) commit({ filter, page: 1 });
      }, [state.filter, filter]);
      const filtered = viewAll.filter((item) => filter === 'all' || item.filter === filter);
      // The default view is not report order: failed, upgradable and
      // unverified rows come first so the list opens on what needs attention.
      const sorted = [...filtered].sort(compareRows(state.sortMode || 'default'));
      const pageSize = Number(state.pageSize) || 20;
      const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
      const page = Math.min(Math.max(1, Number(state.page) || 1), totalPages);
      const pageRows = sorted.slice((page - 1) * pageSize, page * pageSize);
      const GROUPS = [
        { key: 'registry', title: '云端安装', note: '来自 npm 源' },
        { key: 'local', title: '本地链接', note: '指向本机目录、项目与 Git 来源' },
      ];
      const grouped = GROUPS.map((group) => ({ ...group, items: pageRows.filter((item) => item.category === group.key) })).filter((group) => group.items.length > 0);
      const selectedNames = Array.isArray(state.selected) ? state.selected : [];
      const pickMode = Boolean(state.pickMode);
      const selectableRows = pageRows.filter((item) => !item.isSelf);
      const allVisibleSelected = selectableRows.length > 0 && selectableRows.every((item) => selectedNames.includes(item.name));
      const toggleOpen = (name) => {
        setRollbackPanel((current) => (current && current.name === name ? null : current));
        setOpenRows((previous) => {
          const next = new Set(previous);
          if (next.has(name)) next.delete(name);
          else next.add(name);
          return next;
        });
      };
      const closeRollback = (name) => setRollbackPanel((current) => (current && current.name === name ? null : current));
      const loadRollbackOptions = async (name) => {
        if (store.actionBusy || store.upgradeBusy) return;
        setRollbackPanel({
          name,
          loading: true,
          error: '',
          versions: [],
          total: 0,
          installedVersion: '',
          kind: '',
          query: '',
          selected: '',
        });
        const outcome = await runAction(name, 'rollback-options');
        setRollbackPanel((current) => {
          if (!current || current.name !== name) return current;
          if (!outcome) return { ...current, loading: false, error: '读取旧版本失败，请重试' };
          if (!outcome.ok) return { ...current, loading: false, error: text(outcome.error) || '暂时无法读取旧版本' };
          const versions = Array.isArray(outcome.versions) ? outcome.versions : [];
          return {
            ...current,
            loading: false,
            error: '',
            versions,
            total: Number(outcome.total) || versions.length,
            installedVersion: text(outcome.current),
            kind: text(outcome.kind),
          };
        });
      };
      const toggleRollbackOptions = (name) => {
        if (rollbackPanel && rollbackPanel.name === name) {
          closeRollback(name);
          return;
        }
        void loadRollbackOptions(name);
      };
      const armKill = (name) => {
        setConfirmKill(name);
        setTimeout(() => setConfirmKill((current) => (current === name ? null : current)), 5000);
      };
      const uninstall = async (item) => {
        if (!item || item.isSelf) return;
        if (confirmKill !== item.name) {
          armKill(item.name);
          return;
        }
        setConfirmKill(null);
        const outcome = await runAction(item.name, 'uninstall');
        if (outcome && outcome.ok !== false) {
          setOpenRows((previous) => {
            if (!previous.has(item.name)) return previous;
            const next = new Set(previous);
            next.delete(item.name);
            return next;
          });
          flash(`已移除 ${item.name}`, 'ok');
        }
      };
      const uninstallSelected = async () => {
        if (selectedNames.length === 0 || state.actionBusy) return;
        if (confirmKill !== '__batch__') {
          armKill('__batch__');
          return;
        }
        setConfirmKill(null);
        let done = 0;
        for (const name of [...selectedNames]) {
          const item = viewAll.find((candidate) => candidate.name === name);
          if (!item || item.isSelf) continue;
          const outcome = await runAction(name, 'uninstall');
          if (outcome && outcome.ok !== false) done += 1;
        }
        commit({ pickMode: false, selected: [] });
        flash(done > 0 ? `已卸载 ${done} 个插件` : '没有插件被卸载', done > 0 ? 'ok' : 'bad');
      };
      const openSheet = (next) => {
        setSheet(next);
        if (next === 'sources') void readStatus();
        if (next === 'settings') void refreshAccount();
      };

      const renderSwitch = (on, onClick, disabled) => h(
        'button',
        { type: 'button', role: 'switch', 'aria-checked': Boolean(on), className: `dsu-switch${on ? ' on' : ''}`, onClick, disabled: Boolean(disabled) },
        h('span', { className: 'knob' }),
      );

      const allPicked = (items, selectable) => {
        const possible = items.filter(selectable).map((item) => text(item.name));
        return possible.length > 0 && possible.every((name) => selectedNames.includes(name));
      };

      const renderPicker = () => {
        const preview = state.preview;
        if (!preview || !Array.isArray(preview.items) || preview.items.length === 0) return null;
        if (state.previewDismissed) {
          return h('p', { className: 'dsu-msg dim', style: { marginTop: '10px' } },
            '已收起上次的同步预览。 ',
            h('button', { type: 'button', className: 'dsu-act', onClick: () => commit({ previewDismissed: false }) }, '重新查看'));
        }
        const items = sortPickerItems([...preview.items]);
        const selectable = (item) => item.compatible !== false && !item.installed && !item.local && item.portable !== false;
        return h('div', { className: 'dsu-picker' },
          h('div', { className: 'dsu-pk-head' },
            h('b', null, preview.source === 'code' ? '从同步码导入' : '从账号快照选择'),
            h('span', null, `已选 ${selectedNames.length} / ${items.filter(selectable).length} 个可安装`)),
          h('div', { className: 'dsu-pk-list' }, items.map((item) => {
            const name = text(item.name);
            const canPick = selectable(item) && !accountBusy;
            const checked = selectedNames.includes(name);
            const st = pickerState(item);
            return h('label', { key: name, className: `dsu-pk${checked ? ' on' : ''}${!selectable(item) ? ' off' : ''}` },
              h('input', { type: 'checkbox', checked, disabled: !canPick, onChange: () => toggleSelected(name) }),
              h('span', { className: 'dsu-pk-main' },
                h('span', { className: 'dsu-pk-name' }, name, h('small', null, ` v${text(item.version) || '—'}`)),
                h('span', { className: 'dsu-pk-spec' }, shorten(text(item.displaySpec || item.spec) || '无可用安装规格', 52))),
              h('span', { className: `dsu-pk-state ${st.tone || ''}` }, st.label));
          })),
          h('div', { className: 'dsu-pk-foot' },
            h('button', { type: 'button', className: 'dsu-act', disabled: accountBusy, onClick: () => selectAllPreview(!allPicked(items, selectable)) }, allPicked(items, selectable) ? '取消全选' : '全选可安装'),
            state.accountError ? h('span', { className: 'dsu-msg bad' }, state.accountError) : h('span', { className: 'dsu-msg dim' }, '已安装、不可移植和不兼容的插件会保留原样'),
            h('span', { className: 'dsu-pk-grow' }),
            h('button', { type: 'button', className: 'dsu-act', disabled: accountBusy, onClick: () => commit({ previewDismissed: true, accountError: null }) }, '取消'),
            h('button', { type: 'button', className: 'dsu-btn accent', disabled: accountBusy || selectedNames.length === 0, onClick: async () => {
              const result = await applySelected();
              if (result) {
                if (result.pending) {
                  commit({ accountError: null });
                  flash(result.text, 'info');
                } else {
                  commit(result.ok ? { accountError: null } : { accountError: result.text });
                  flash(result.text, result.ok ? 'ok' : 'bad');
                }
              }
            } }, accountBusy ? '正在安装…' : `安装所选 (${selectedNames.length})`)),
        );
      };

      const renderSettings = () => {
        const saving = Boolean(state.settingsSaving);
        const autoCheck = settings.autoCheck !== false;
        const codeTab = syncTab === 'code';
        const info = state.account || null;
        const acct = (info && info.account) || null;
        const snapshot = info && info.snapshot;
        const accountLine = !acct || !acct.available
          ? translate('account.unavailable')
          : acct.signedIn
            ? translate('account.signedIn', { id: text(acct.userId) || text(acct.deviceId) || '—', device: translate(`account.device.${DEVICE}`) })
            : translate('account.signedOut');
        return h(React.Fragment, null,
          h('div', { className: 'dsu-sheet-head' },
            h('div', null,
              h('h2', { className: 'dsu-sheet-title' }, '同步与自检'),
              h('p', { className: 'dsu-sheet-sub' }, '按你的习惯决定什么时候检查、什么时候安装，以及怎样把插件带到另一台设备。')),
            h('button', { type: 'button', className: 'dsu-x', 'aria-label': '关闭', onClick: () => setSheet(null) }, h(DsuIcon, { name: 'close', size: 15 }))),
          h('div', { className: 'dsu-sec first' },
            h('div', { className: 'dsu-sec-head' },
              h('span', { className: 'dsu-sec-title' }, '后台自检'),
              h('span', { className: `dsu-saved${saving ? ' saving' : ''}` }, saving ? '保存中…' : h(React.Fragment, null, h(DsuIcon, { name: 'check', size: 11 }), '已保存'))),
            h('div', { className: 'dsu-panel' },
              h('div', { className: 'dsu-set' },
                h('div', { className: 'dsu-set-main' }, h('div', { className: 'dsu-set-label' }, '按间隔自动检查'), h('div', { className: 'dsu-set-desc' }, '按固定间隔在后台检查，不需要打开面板。')),
                renderSwitch(autoCheck, () => void updateSettings({ autoCheck: !autoCheck }), saving)),
              h('div', { className: `dsu-interval${autoCheck ? '' : ' off'}` },
                h('div', { className: 'dsu-set-main' }, h('div', { className: 'dsu-set-label' }, '检查间隔'), h('div', { className: 'dsu-set-desc' }, '后台自检的频率。')),
                h('select', { className: 'dsu-select', value: Number(settings.intervalMinutes) || 120, disabled: !autoCheck || saving, 'aria-label': '检查间隔', onChange: (event) => void updateSettings({ intervalMinutes: Number(event.target.value) }) },
                  INTERVAL_CHOICES.map((minutes) => h('option', { key: minutes, value: minutes }, minutes < 60 ? `${minutes} 分钟` : `${minutes / 60} 小时`)))),
              h('div', { className: 'dsu-set' },
                h('div', { className: 'dsu-set-main' }, h('div', { className: 'dsu-set-label' }, '启动时检查一次'), h('div', { className: 'dsu-set-desc' }, 'DSH 启动后在后台核对一轮，不打扰当前页面。')),
                renderSwitch(settings.checkOnStartup !== false, () => void updateSettings({ checkOnStartup: !(settings.checkOnStartup !== false) }), saving)),
              h('div', { className: 'dsu-set' },
                h('div', { className: 'dsu-set-main' }, h('div', { className: 'dsu-set-label' }, '发现新版本自动安装'), h('div', { className: 'dsu-set-desc' }, '自动升级已安装的插件，也会更新 npm 安装的更新器自身并由 DSH 热重载；本地源码版不会被覆盖。')),
                renderSwitch(settings.autoUpdate !== false, () => void updateSettings({ autoUpdate: !(settings.autoUpdate !== false) }), saving))),
            h('p', { className: 'dsu-set-note' }, '关闭「按间隔自动检查」后，只有打开面板或手动点击「立即检查」时才检查。每项更改都会即时保存；之后的检查会按新设定重新排期。')),
          h('div', { className: 'dsu-sec' },
            h('div', { className: 'dsu-sec-head' },
              h('span', { className: 'dsu-sec-title' }, '同步到其他设备'),
              h('div', { className: 'dsu-tabs' },
                h('button', { type: 'button', className: `dsu-tab${codeTab ? ' on' : ''}`, onClick: () => { setSyncTab('code'); commit({ accountError: null }); } }, '同步码'),
                h('button', { type: 'button', className: `dsu-tab${codeTab ? '' : ' on'}`, onClick: () => { setSyncTab('account'); void refreshAccount(); } }, '账号快照'))),
            codeTab
              ? h(React.Fragment, null,
                  h('p', { className: 'dsu-codehint' }, '生成一段同步码，自动复制到剪贴板，粘贴到另一台设备即可导入。不需要账号、网盘或文件。'),
                  h('div', { className: 'dsu-syncbtns' },
                    h('button', { type: 'button', className: 'dsu-btn accent', disabled: state.codeBusy || Boolean(state.syncBusy), onClick: async () => {
                      await generateSyncCode();
                      setCopiedTag('');
                    } }, state.codeBusy ? '生成中…' : state.syncCode ? '重新生成并复制' : '生成同步码'),
                    h('button', { type: 'button', className: 'dsu-btn soft', disabled: state.codeBusy, onClick: () => commit({ showImport: !state.showImport, accountError: null }) }, state.showImport ? '收起导入' : '导入同步码')),
                  state.syncCode
                    ? h('div', { className: 'dsu-codebox' },
                        h('div', { className: 'dsu-codehead' },
                          h('span', { className: 'dsu-codeok' }, h(DsuIcon, { name: state.codeCopied ? 'check' : 'copy', size: 12 }), state.codeCopied ? '已自动复制到剪贴板' : '同步码已生成，尚未复制'),
                          h('span', { className: 'dsu-codemet' }, `DSHU1 · ${state.syncCode.length} 字符`)),
                        h('div', { className: 'dsu-codemask', 'aria-hidden': 'true' }, 'DSHU1-', '•'.repeat(20), '••••'),
                        h('div', { className: 'dsu-codestr' },
                          h('button', { type: 'button', className: 'dsu-act', onClick: async () => {
                            const ok = await copySyncCode();
                            if (ok) {
                              setCopiedTag('sync-recopy');
                              setTimeout(() => setCopiedTag((current) => (current === 'sync-recopy' ? '' : current)), 2600);
                            }
                          } }, copiedTag === 'sync-recopy' ? '已再次复制' : state.codeCopied ? '再次复制' : '复制同步码'),
                          h('span', { className: 'dsu-msg dim' }, '完整内容只在剪贴板里，不在界面上铺开。')))
                    : null,
                  state.showImport
                    ? h('div', { className: 'dsu-import' },
                        h('textarea', { rows: 3, value: state.codeInput || '', placeholder: '在这一台设备粘贴同步码（DSHU1-…）', 'aria-label': '同步码', onChange: (event) => commit({ codeInput: event.target.value }) }),
                        h('div', { className: 'dsu-import-foot' },
                          h('span', { className: `dsu-msg ${state.accountError ? 'bad' : 'dim'}` }, state.accountError || '先解析并预览，确认只会安装缺少的插件。'),
                          h('span', null,
                            h('button', { type: 'button', className: 'dsu-btn soft', onClick: () => commit({ showImport: false, accountError: null }) }, '取消'),
                            ' ',
                            h('button', { type: 'button', className: 'dsu-btn accent', disabled: state.codeBusy || !text(state.codeInput).trim(), onClick: async () => { await importSyncCode(); } }, state.codeBusy ? '解析中…' : '解析并预览'))))
                    : state.accountError && !state.showImport ? h('p', { className: 'dsu-msg bad', style: { marginTop: '9px' } }, state.accountError) : null,
                  state.preview && state.preview.source === 'code' ? renderPicker() : null)
              : h(React.Fragment, null,
                  h('div', { className: 'dsu-account' },
                    h('dl', { className: 'dsu-acc-row' }, h('dt', null, '账号'), h('dd', { className: acct && acct.available ? 'ok' : 'dim' }, accountLine)),
                    h('dl', { className: 'dsu-acc-row' }, h('dt', null, '快照'), h('dd', null, snapshot && snapshot.exists ? translate('account.snapshot', { time: formatClock(snapshot.savedAt), n: snapshot.count }) : translate('account.noSnapshot'))),
                    h('dl', { className: 'dsu-acc-row' }, h('dt', null, '存放位置'), h('dd', null, info && info.root ? text(info.root) : '—')),
                    h('dl', { className: 'dsu-acc-row' }, h('dt', null, '同步盘'), h('dd', { className: info && info.syncedFolder ? 'ok' : 'warn' }, info && info.syncedFolder ? translate('account.syncedBy', { name: text(info.syncedFolder) }) : translate('account.notSynced'))),
                    h('div', { className: 'dsu-msg dim' }, translate('account.noCloud'))),
                  state.savedInfo ? h('p', { className: 'dsu-msg ok', style: { marginTop: '8px' } }, translate('account.saved', { n: state.savedInfo.count })) : null,
                  state.accountError && !state.preview ? h('p', { className: 'dsu-msg bad', style: { marginTop: '8px' } }, state.accountError) : null,
                  h('div', { className: 'dsu-acc-actions' },
                    h('button', { type: 'button', className: 'dsu-btn accent', disabled: accountBusy, onClick: () => void saveAccount() }, accountBusy ? '正在处理…' : translate('account.save')),
                    h('button', { type: 'button', className: 'dsu-btn soft', disabled: accountBusy, onClick: () => void openAccountPreview() }, translate('account.pull'))),
                  renderPicker())));
      };

      const renderSources = () => {
        const sourceRows = (display && display.sources) || [];
        const same = (a, b) => text(a).replace(/\/+$/, '').toLowerCase() === text(b).replace(/\/+$/, '').toLowerCase();
        const addSources = async (urls, label) => {
          const result = await runSourceManage('add', { urls });
          if (result) {
            flash(`${label}：已加入 ${(result.added || []).length} 个源`, 'ok');
            setTimeout(() => void readStatus(), 900);
          }
        };
        const missingPresets = DSU_PRESETS.filter((preset) => !sourceRows.some((row) => row && same(row.url, preset.url)));
        return h(React.Fragment, null,
          h('div', { className: 'dsu-sheet-head' },
            h('div', null,
              h('h2', { className: 'dsu-sheet-title' }, '插件源管理'),
              h('p', { className: 'dsu-sheet-sub' }, '这些索引供插件列表核对版本、查找兼容资产。一个源超时不会阻塞其它源。')),
            h('button', { type: 'button', className: 'dsu-x', 'aria-label': '关闭', onClick: () => setSheet(null) }, h(DsuIcon, { name: 'close', size: 15 }))),
          h('div', { className: 'dsu-sec first' },
            h('div', { className: 'dsu-sec-head' },
              h('span', { className: 'dsu-sec-title' }, `已配置的源 (${sourceRows.length})`),
              h('button', { type: 'button', className: 'dsu-act', disabled: retryingSources, onClick: () => void runSourceRetry() }, retryingSources ? '正在重读…' : '重试全部')),
            retryingSources && sourceRows.length === 0 ? h('p', { className: 'dsu-msg dim' }, '正在读取插件源，索引较大时可能需要几秒…') : null,
            sourceRows.length > 0
              ? h('div', { className: 'dsu-src-list' }, sourceRows.map((row) => {
                  const url = text(row.url);
                  const title = localized(row.title) || text(row.title) || url;
                  const ok = row.reachable !== false && !row.error;
                  const removing = confirmSource === url;
                  const copied = sourceCopied === url;
                  return h('div', { key: url, className: 'dsu-src' },
                    h('div', { className: 'dsu-src-top' },
                      h('span', { className: `dsu-dot ${ok ? 'good' : 'bad'}` }),
                      h('span', { className: 'dsu-src-name', title }, title)),
                    h('div', { className: 'dsu-src-meta' },
                      h('span', null, ok ? `可读取 · ${Number(row.entries) || 0} 个插件` : '读取失败'),
                      row.stale ? h('span', null, '沿用上次缓存') : null,
                      row.fetchedAt ? h('span', null, `读取于 ${formatClock(row.fetchedAt)}`) : null),
                    h('div', { className: 'dsu-src-url', title: url }, url),
                    row.error ? h('div', { className: 'dsu-msg bad', style: { marginTop: '5px' } }, text(row.error)) : null,
                    h('div', { className: 'dsu-src-tools' },
                      !ok ? h('button', { type: 'button', className: 'dsu-act', disabled: retryingSources, onClick: () => runSourceRetry().then(() => { flash('已请求重新读取插件源', 'ok'); setTimeout(() => void readStatus(), 1600); }) }, '重试读取') : null,
                      !ok ? h('button', { type: 'button', className: 'dsu-act', onClick: () => copyText(buildSourcePrompt(row), `source:${url}`, '已复制诊断信息，可交给 DeepSeek 处理') }, copied ? '已复制诊断' : '复制诊断') : null,
                      h('button', { type: 'button', className: 'dsu-act warn', disabled: state.sourceBusy, onClick: async () => {
                        if (!removing) { setConfirmSource(url); setTimeout(() => setConfirmSource((current) => (current === url ? '' : current)), 3800); return; }
                        setConfirmSource('');
                        const result = await runSourceManage('remove', { url });
                        if (result) { flash(`已移除 ${title}`, 'ok'); setTimeout(() => void readStatus(), 900); }
                      } }, state.sourceBusy ? '处理中…' : removing ? '再点一次确认移除' : '移除')));
                }))
              : null,
            state.sourceError ? h('p', { className: 'dsu-msg bad dsu-src-error' }, state.sourceError) : null),
          h('div', { className: 'dsu-sec' },
            h('div', { className: 'dsu-sec-title' }, '添加自定义源'),
            h('label', { className: 'dsu-addlabel', htmlFor: 'dsu-source-input' }, '索引地址、GitHub 仓库或 owner/repo', h('small', null, '支持一次粘贴多个')),
            h('textarea', { id: 'dsu-source-input', className: 'dsu-srcinput', rows: 3, value: sourceDraft, placeholder: 'https://example.com/index.json\nowner/repo\nhttps://github.com/owner/repo/tree/main/path/to/index.json', onChange: (event) => setSourceDraft(event.target.value) }),
            h('div', { className: 'dsu-addrow' },
              h('button', { type: 'button', className: 'dsu-btn accent', disabled: state.sourceBusy || !sourceDraft.trim(), onClick: async () => {
                const urls = sourceDraft.split(/\s+/).map((part) => part.trim()).filter(Boolean);
                const result = await runSourceManage('add', { urls });
                if (result) {
                  setSourceDraft('');
                  flash(`已加入 ${(result.added || []).length} 个源`, 'ok');
                  setTimeout(() => void readStatus(), 900);
                }
              } }, state.sourceBusy ? '正在写入…' : '添加源'),
              h('span', { className: 'dsu-msg dim' }, '自动补全 https；GitHub 仓库会展开为 raw 的 index.json。'),
              h('button', { type: 'button', className: 'dsu-act', onClick: () => { setSourceDraft(''); setSheet(null); } }, '关闭')),
            state.sourceError ? h('p', { className: 'dsu-msg bad', style: { marginTop: '7px' } }, state.sourceError) : null),
          h('div', { className: 'dsu-sec' },
            h('div', { className: 'dsu-sec-head' },
              h('span', { className: 'dsu-sec-title' }, '社区预设'),
              missingPresets.length > 0
                ? h('button', { type: 'button', className: 'dsu-act', disabled: state.sourceBusy, onClick: () => addSources(missingPresets.map((preset) => preset.url), '社区预设') }, `加入全部未添加 (${missingPresets.length})`)
                : h('span', { className: 'dsu-msg dim' }, '已全部添加')),
            h('div', { className: 'dsu-presets' }, DSU_PRESETS.map((preset) => {
              const added = !missingPresets.some((item) => item.id === preset.id);
              return h('button', { key: preset.id, type: 'button', className: `dsu-preset${added ? ' added' : ''}`, disabled: added || state.sourceBusy, title: preset.url, onClick: () => void addSources([preset.url], preset.name) },
                h('span', { className: 'dsu-preset-mark' }, preset.mark),
                h('span', { className: 'dsu-preset-main' },
                  h('span', { className: 'dsu-preset-name' }, preset.name, h('small', null, preset.note)),
                  h('span', { className: 'dsu-preset-desc' }, preset.desc)),
                h('span', { className: `dsu-preset-state${added ? '' : ' add'}` }, added ? '已添加' : '添加'));
            })),
            h('p', { className: 'dsu-set-note' }, '预设均为已验证的 format=1 索引；是否包含某个插件取决于该目录自身。全量索引较大，首次读取会慢一些。')),
        );
      };

      const renderRow = (item) => {
        const { row, name, origin, category, status, rawStatus, failed, total, from, to, hasNewer, displayNote, canUpgrade, isSelf, selfUpdateable, links, missing, optionalMissing, installable, blocked, needsAgent, unverified, checkIgnored, checkKey } = item;
        const open = openRows.has(name);
        const busy = (action) => state.actionBusy === `${name}:${action}`;
        const repairing = busy('repair');
        const repaired = item.repaired;
        const versionIgnored = text(row.note) === 'version-ignored';
        const canActOnSelf = !isSelf || selfUpdateable;
        const canRetrySelf =
          selfUpdateable &&
          rawStatus === 'failed' &&
          hasNewer &&
          text(row.note) === 'self-update-failed' &&
          supportsApi('updateBundle');
        const canInstallDeps = supportsApi('installBundle');
        const canRepairApi = supportsApi('setPluginEnabled') || supportsApi('setBundleEnabled');
        const rollback = row.rollback && typeof row.rollback === 'object' && text(row.rollback.from) ? row.rollback : null;
        const rollbackSourceSupported = (text(row.category) || 'registry') === 'registry';
        const rollbackApiSupported =
          supportsApi('listVersions') &&
          supportsApi('installBundle') &&
          supportsApi('removeBundle');
        const rollbackSupported = rollbackSourceSupported && rollbackApiSupported;
        const rawCategory = text(row.category) || 'registry';
        const checkpointCapable = !isSelf && (['registry', 'alias', 'npm'].includes(rawCategory) || text(row.source).startsWith('github:'));
        const restorePoints = !isSelf && Array.isArray(row.restorePoints)
          ? row.restorePoints.filter((point) => point && typeof point.id === 'string' && typeof point.from === 'string')
          : [];
        const readyRestoreCount = restorePoints.filter((point) => point.status === 'ready' || point.status === 'restored').length;
        const restoreHint = readyRestoreCount > 0 ? `${readyRestoreCount} 个恢复点` : '';
        const baseRowHint = displayNote || (!isSelf && status === 'current' && rollback ? `可回滚至 ${text(rollback.from)}` : '');
        const rowHint = baseRowHint && restoreHint && ['current', 'updated'].includes(status)
          ? `${baseRowHint} · ${restoreHint}`
          : baseRowHint || restoreHint;
        const rollbackView = rollbackPanel && rollbackPanel.name === name ? rollbackPanel : null;
        const rollbackRunning = busy('rollback');
        const tone = status === 'failed' ? 'bad' : status === 'current' || status === 'repaired' || status === 'updated' ? 'good' : status === 'skipped' || status === 'unknown' || status === 'ignored' || status === 'blocked' ? 'dim' : 'accent';
        const repo = text(links.repository);
        const source = text(links.source);
        const sourceText = text(links.sourceText);
        const runtimeProblems = ((row.runtime && row.runtime.rows) || []).filter((entry) => entry && (entry.phase === 'failed' || entry.diagnostic));
        const diagnostic = runtimeProblems.map((entry) => `${text(entry.moduleName) || text(entry.entryId)}${entry.diagnostic ? `: ${text(entry.diagnostic)}` : ` (${text(entry.phase) || 'failed'})`}`).join('\n');
        const normalized = total - failed;
        const depTone = missing.length > 0 ? ' bad' : ' ok';
        const copyTag = `agent:${name}`;
        const selected = selectedNames.includes(name);
        const factNodes = [
          h('span', { key: 'deps', className: `dsu-fact${depTone}` }, missing.length > 0 ? `依赖缺失 ${missing.length} 项` : optionalMissing.length > 0 ? `依赖基本完整 · 可选 ${optionalMissing.length} 项未装` : h(React.Fragment, null, h(DsuIcon, { name: 'check', size: 12 }), '依赖完整')),
          total > 0 ? h('span', { key: 'ext', className: 'dsu-fact' }, `${normalized} 个扩展正常`) : null,
          text(item.deps && item.deps.dsh) ? h('span', { key: 'dsh', className: 'dsu-fact' }, `DSH ${text(item.deps.dsh)}`) : null,
          h('span', { key: 'origin', className: 'dsu-fact' }, `来源 ${origin === 'npm' ? 'npm' : origin === 'git' ? 'git' : '本地'}`),
        ];
        const actionNodes = [];
        if ((canUpgrade || canRetrySelf) && canActOnSelf) {
          actionNodes.push(h('button', { key: 'up', type: 'button', className: 'dsu-act accent', disabled: anyBusy, title: isSelf ? `更新到 ${to}，由 DSH 热重载新版本；失败时保留原版本` : `${name} → ${to}`, onClick: () => void runAction(name, 'upgrade') }, busy('upgrade') ? (isSelf ? '正在更新并重载…' : '正在升级…') : canRetrySelf ? '重试更新' : isSelf ? '更新并重载' : '升级到此版本'));
          actionNodes.push(h('button', { key: 'ignore-version', type: 'button', className: 'dsu-act', disabled: anyBusy, title: `忽略 ${name}@${to}；以后发布更新的版本仍会提示`, onClick: async () => {
            const outcome = await runAction(name, 'ignore-version', { version: to });
            if (outcome && outcome.ok) flash(`已忽略 ${name} 的 ${to}，以后发布更新的版本仍会提示`, 'ok');
            else if (outcome && outcome.error) flash(outcome.error, 'bad');
          } }, busy('ignore-version') ? '正在忽略…' : '忽略此版本'));
        }
        if (versionIgnored && canActOnSelf) {
          const held = text(row.ignoredVersion) || to;
          actionNodes.push(h('button', { key: 'restore-version', type: 'button', className: 'dsu-act accent', disabled: anyBusy, title: `恢复接收 ${name}@${held} 的升级提示`, onClick: async () => {
            const outcome = await runAction(name, 'restore-version', { version: held });
            if (outcome && outcome.ok) flash(`已恢复 ${name} 的 ${held}，可以重新选择是否升级`, 'ok');
            else if (outcome && outcome.error) flash(outcome.error, 'bad');
          } }, busy('restore-version') ? '正在恢复…' : `恢复 ${held}`));
        }
        if (unverified && !checkIgnored && canActOnSelf) {
          actionNodes.push(h('button', { key: 'ignore-unverified', type: 'button', className: 'dsu-act', disabled: anyBusy, title: `忽略 ${checkKey} 的未核对提示；可在「已忽略」中恢复`, onClick: async () => {
            const outcome = await runAction(name, 'ignore-unverified', { version: from });
            if (outcome && outcome.ok) flash(`已忽略 ${checkKey} 的未核对提示，可在「已忽略」中恢复`, 'ok');
            else if (outcome && outcome.error) flash(outcome.error, 'bad');
          } }, busy('ignore-unverified') ? '正在忽略…' : '忽略未核对'));
        }
        if (checkIgnored && canActOnSelf) {
          actionNodes.push(h('button', { key: 'restore-unverified', type: 'button', className: 'dsu-act accent', disabled: anyBusy, title: `恢复显示 ${checkKey} 的未核对提示`, onClick: async () => {
            const outcome = await runAction(name, 'restore-unverified', { version: from });
            if (outcome && outcome.ok) flash(`已恢复显示 ${checkKey} 的未核对提示`, 'ok');
            else if (outcome && outcome.error) flash(outcome.error, 'bad');
          } }, busy('restore-unverified') ? '正在恢复…' : '恢复核对'));
        }
        if (checkpointCapable) {
          actionNodes.push(h('button', {
            key: 'checkpoint',
            type: 'button',
            className: 'dsu-act',
            disabled: anyBusy,
            title: `立即为 ${name}@${from || '当前版本'} 保存一个本地恢复点；不包含会话、凭据或插件数据`,
            onClick: async () => {
              const outcome = await runAction(name, 'checkpoint');
              if (outcome && outcome.ok) flash(`已保存 ${name}@${from} 的本地恢复点`, 'ok');
              else if (outcome && outcome.error) flash(outcome.error, 'bad');
            },
          }, busy('checkpoint') ? '正在保存…' : '保存恢复点'));
        }
        actionNodes.push(h('button', {
          key: 'rollback',
          type: 'button',
          className: `dsu-act${rollbackView ? ' accent' : ''}`,
          disabled: isSelf || !rollbackSupported || anyBusy,
          title: isSelf ? '更新器自身只支持向新版本更新，不能回滚' : !rollbackApiSupported ? '当前 DSH 未提供回滚所需的版本查询或安装接口' : !rollbackSourceSupported ? '只有普通 npm 与 npm 别名安装可以回滚到已发布版本；本地、Git 和发布包安装没有可用的 npm 版本历史' : rollbackView ? '收起历史版本列表' : `查看 ${name} 早于 ${from || '当前版本'} 的所有已发布版本，并选择要回滚的版本`,
          'aria-expanded': Boolean(rollbackView),
          onClick: () => toggleRollbackOptions(name),
        }, busy('rollback-options') ? '正在读取版本…' : rollbackRunning ? '正在回滚…' : isSelf || !rollbackSupported ? '不可回滚' : rollbackView ? '收起回滚列表' : '回滚版本'));
        if ((rawStatus === 'failed' || canUpgrade || missing.length > 0 || text(row.note) === 'alias-manual') && needsAgent) {
          actionNodes.push(h('button', { key: 'agent', type: 'button', className: 'dsu-act agent', title: translate('action.agentHint'), onClick: () => copyText(buildAgentPrompt(row, profileDir), copyTag, '已复制专属处理指令，粘贴给 DeepSeek 即可') }, h(DsuIcon, { name: 'copy', size: 12 }), copiedTag === copyTag ? '已复制处理指令' : '让 DeepSeek 处理'));
        }
        if (installable.length > 0 && canInstallDeps) {
          actionNodes.push(h('button', { key: 'deps', type: 'button', className: 'dsu-act warn', disabled: anyBusy, title: `安装：${installable.join('、')}`, onClick: () => void runAction(name, 'install-deps') }, busy('install-deps') ? '正在安装依赖…' : `安装缺失依赖 (${installable.length})`));
        }
        if (repo) actionNodes.push(h('a', { key: 'repo', className: 'dsu-act', href: repo, target: '_blank', rel: 'noreferrer noopener', title: repo }, '仓库', h(DsuIcon, { name: 'external', size: 11 })));
        else if (source) actionNodes.push(h('a', { key: 'source', className: 'dsu-act', href: source, target: '_blank', rel: 'noreferrer noopener', title: source }, '源', h(DsuIcon, { name: 'external', size: 11 })));
        const localTarget = text(links.localPath) || sourceText;
        if (localTarget) actionNodes.push(h('button', { key: 'local', type: 'button', className: 'dsu-act', title: `在文件管理器中显示：${localTarget}`, onClick: () => void runOpenPath(localTarget) }, '本地', h(DsuIcon, { name: 'external', size: 11 })));
        let rollbackNode = null;
        if (rollbackView) {
          const versions = Array.isArray(rollbackView.versions) ? rollbackView.versions : [];
          const needle = String(rollbackView.query || '').trim().toLowerCase();
          const visibleVersions = needle ? versions.filter((entry) => String(entry.version || '').toLowerCase().includes(needle)) : versions;
          const chosen = versions.find((entry) => entry.version === rollbackView.selected) || null;
          const compatibleCount = versions.filter((entry) => entry && entry.compatible !== false).length;
          const installed = rollbackView.installedVersion || from;
          rollbackNode = h('div', { className: 'dsu-rbpanel', role: 'region', 'aria-label': `回滚 ${name} 的版本选择` },
            h('div', { className: 'dsu-rbhead' },
              h('b', null, `回滚 ${name}`),
              rollbackView.loading ? h('span', { className: 'dsu-rbmeta' }, '正在查询…') : h('span', { className: 'dsu-rbmeta' }, `当前 ${installed} · 共 ${rollbackView.total || versions.length} 个更早版本`)),
            rollbackView.loading
              ? h('div', { className: 'dsu-rbnote' }, h('span', { className: 'dsu-spin' }), '正在从 npm 读取早于当前版本的全部历史版本…')
              : null,
            rollbackView.error ? h('div', { className: 'dsu-rberr', role: 'alert' }, rollbackView.error) : null,
            !rollbackView.loading && !rollbackView.error
              ? h(React.Fragment, null,
                  versions.length === 0
                    ? h('div', { className: 'dsu-rbempty' }, `npm 上没有找到早于 ${installed} 的可回滚版本。`)
                    : h(React.Fragment, null,
                        h('div', { className: 'dsu-rbtools' },
                          h('input', { type: 'search', className: 'dsu-rbsearch', value: rollbackView.query || '', placeholder: '筛选版本号，例如 1.2.3', 'aria-label': `筛选 ${name} 的历史版本`, disabled: rollbackRunning, onChange: (event) => setRollbackPanel((current) => (current && current.name === name ? { ...current, query: event.target.value } : current)) }),
                          h('span', { className: 'dsu-rbcount' }, needle ? `匹配 ${visibleVersions.length} / ${versions.length}` : `${compatibleCount} 个可选`)),
                        h('div', { className: 'dsu-rbnotes' }, `列表包含所有早于 ${installed} 的已发布版本（含预发布），不是 DSH 插件包的版本不可选。回滚时由 DSH 校验兼容性，不兼容时保持当前版本；回滚后 ${installed} 会被暂缓更新，可随时恢复。`),
                        h('div', { className: 'dsu-rblist', role: 'radiogroup', 'aria-label': `选择 ${name} 要回滚到的版本` },
                          visibleVersions.length === 0
                            ? h('div', { className: 'dsu-rbempty' }, needle ? '没有匹配的版本号，清空筛选即可查看全部旧版本。' : '没有可供回滚的旧版本。')
                            : visibleVersions.map((entry) => {
                                const compatible = entry.compatible !== false;
                                const active = rollbackView.selected === entry.version;
                                const reason = !compatible ? (entry.reason === 'not-bundle' ? '不是可安装的插件包' : '与当前 DSH 不兼容') : '';
                                return h('label', { key: entry.version, className: `dsu-rbopt${active ? ' on' : ''}${compatible ? '' : ' off'}` },
                                  h('input', { type: 'radio', name: `dsu-rb-${name}`, value: entry.version, checked: active, disabled: !compatible || rollbackRunning, onChange: () => setRollbackPanel((current) => (current && current.name === name ? { ...current, selected: entry.version } : current)) }),
                                  h('span', { className: 'dsu-rbver' }, `v${entry.version}`),
                                  entry.prerelease ? h('span', { className: 'dsu-rbtag' }, '预发布') : null,
                                  h('span', { className: `dsu-rbstate${compatible ? '' : ' off'}` }, compatible ? (active ? '已选择' : '可选') : reason));
                              })),
                        h('div', { className: 'dsu-rbfoot' },
                          h('span', { className: 'dsu-rbchosen' }, chosen ? `已选 v${chosen.version}` : '请在上方选择一个旧版本'),
                          h('span', { className: 'dsu-rbgrow' }),
                          h('button', { type: 'button', className: 'dsu-act', disabled: rollbackRunning, onClick: () => closeRollback(name) }, rollbackRunning ? '请稍候…' : '取消'),
                          h('button', { type: 'button', className: 'dsu-btn dsu-danger dsu-sm', disabled: anyBusy || !chosen || chosen.compatible === false, title: chosen ? `把 ${name} 从 ${installed} 回滚到 ${chosen.version}` : '先在列表中选择一个旧版本', onClick: async () => {
                            if (!chosen || chosen.compatible === false) return;
                            const targetVersion = chosen.version;
                            const outcome = await runAction(name, 'rollback', { version: targetVersion });
                            if (outcome && outcome.ok) {
                              closeRollback(name);
                              flash(`已将 ${name} 回滚到 ${targetVersion}；${installed} 已暂缓更新，可随时恢复`, 'ok');
                            } else if (outcome && outcome.error) {
                              setRollbackPanel((current) => (current && current.name === name ? { ...current, error: text(outcome.error) || '回滚失败' } : current));
                              flash(`回滚失败：${text(outcome.error) || '未知原因'}`, 'bad');
                            }
                          } }, rollbackRunning ? '正在回滚…' : chosen ? `确认回滚到 ${chosen.version}` : '确认回滚')))
                  )
              : null,
            rollbackView.error
              ? h('div', { className: 'dsu-rbfoot' },
                  h('span', { className: 'dsu-rbchosen' }, '没有更改任何插件'),
                  h('span', { className: 'dsu-rbgrow' }),
                  h('button', { type: 'button', className: 'dsu-act', disabled: anyBusy, onClick: () => closeRollback(name) }, '关闭'),
                  h('button', { type: 'button', className: 'dsu-btn soft dsu-sm', disabled: anyBusy, onClick: () => void loadRollbackOptions(name) }, anyBusy ? '正在重试…' : '重试'))
              : null);
        }
        const restorePointNode = restorePoints.length > 0
          ? h('section', { className: 'dsu-restores', 'aria-label': `${name} 的本地恢复点` },
              h('div', { className: 'dsu-rhead' },
                h('b', null, '本地恢复点'),
                h('span', { className: 'dsu-rbmeta' }, `本地最多保留 8 个 · 当前 ${restorePoints.length} 个`)),
              h('p', { className: 'dsu-rnote' }, '升级或回滚前自动保存已安装的插件文件与配置声明；不包含会话、凭据或插件数据。更新失败会先自动尝试还原；也可以手动还原到任意可用恢复点，还原前会先备份当前版本。'),
              h('div', { className: 'dsu-rlist' }, restorePoints.map((point) => {
                const stateLabel = point.status === 'restored' ? '上次已恢复' : point.status === 'needs-recovery' ? '需要恢复' : '可还原';
                const actionLabel = ({ update: '更新保护', rollback: '回滚保护', safety: '手动保护', restore: '还原保护' })[point.action] || '保护点';
                const kindLabel = ({ registry: 'npm', alias: 'npm 别名', release: 'Release 包', git: 'Git', local: '本地' })[point.kind] || text(point.kind);
                const bytes = Number(point.bytes) || 0;
                const size = bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${bytes} B`;
                const sameTarget = point.from === point.to;
                const restoring = busy('restore-point');
                const deleting = busy('delete-restore');
                return h('div', { key: point.id, className: 'dsu-ritem' },
                  h('div', { className: 'dsu-rmain' },
                    h('b', null, `v${point.from}`),
                    !sameTarget && text(point.to) ? h(React.Fragment, null, h('span', { className: 'dsu-rarrow' }, '→'), h('b', null, `v${point.to}`)) : null,
                    h('span', { className: `dsu-rtag ${point.status || 'ready'}` }, stateLabel)),
                  h('div', { className: 'dsu-rmeta' },
                    h('span', null, `${actionLabel} · ${kindLabel}`),
                    h('span', null, `${text(point.files) || '0'} 个文件 · ${size}`),
                    h('span', null, formatWhen(point.createdAt)),
                    Array.isArray(point.declarations) && point.declarations.length > 0 ? h('span', null, `配置声明：${point.declarations.join('、')}`) : null),
                  h('div', { className: 'dsu-ractions' },
                    h('button', {
                      type: 'button',
                      className: 'dsu-act accent',
                      disabled: anyBusy,
                      title: `先备份当前版本，再还原已校验的 ${name}@${point.from}；不会还原会话、凭据或插件数据`,
                      onClick: async () => {
                        const outcome = await runAction(name, 'restore-point', { id: point.id });
                        if (outcome && outcome.ok) {
                          const same = outcome.status === 'restore-current';
                          flash(same
                            ? `${name} 当前已是 ${outcome.to}，无需重复还原；恢复点已标记为已恢复`
                            : `已把 ${name} 从 ${outcome.from} 还原到 ${outcome.to}${outcome.restartRequired ? '；重启 DSH 后生效' : ''}；原版本已暂缓更新，可随时恢复`, 'ok');
                        } else if (outcome && outcome.error) flash(`还原失败：${outcome.error}`, 'bad');
                      },
                    }, restoring ? '正在还原…' : point.status === 'restored' ? '再次还原' : point.status === 'needs-recovery' ? '重试恢复' : '还原到此版本'),
                    h('button', {
                      type: 'button',
                      className: 'dsu-act danger',
                      disabled: anyBusy || deleting,
                      title: point.status === 'needs-recovery'
                        ? '需要恢复的恢复点会先二次确认再丢弃；丢弃不会改动当前安装'
                        : `删除 ${name}@${point.from} 的这个本地备份，不影响当前安装`,
                      onClick: async () => {
                        if (point.status === 'needs-recovery' && confirmDiscard !== point.id) {
                          setConfirmDiscard(point.id);
                          clearTimeout(discardTimer.current);
                          discardTimer.current = setTimeout(() => setConfirmDiscard(null), 5000);
                          flash(`再次点击确认丢弃 ${name}@${point.from} 的失败恢复点；当前安装不会被修改`, 'bad');
                          return;
                        }
                        clearTimeout(discardTimer.current);
                        setConfirmDiscard(null);
                        const outcome = await runAction(name, 'delete-restore', {
                          id: point.id,
                          force: point.status === 'needs-recovery',
                        });
                        if (outcome && outcome.ok) flash(`已删除 ${name}@${point.from} 的本地恢复点`, 'ok');
                        else if (outcome && outcome.error) flash(outcome.error, 'bad');
                      },
                    }, deleting ? '正在删除…' : point.status === 'needs-recovery' && confirmDiscard === point.id ? '确认丢弃' : point.status === 'needs-recovery' ? '放弃并删除' : '删除')));
              })),
              h('p', { className: 'dsu-rdesc' }, '恢复点只是受校验的本地备份，不代表每次更新都能事务化回退。重装旧包后扩展由 DSH 重新加载；若只能恢复文件，会明确提示重启。'))
          : null;
        const detail = open ? h('div', { className: 'dsu-detail' },
          text(row.description) ? h('p', { className: 'dsu-desc' }, text(row.description)) : null,
          h('div', { className: 'dsu-facts' }, factNodes),
          isSelf && selfUpdateable ? h('div', { className: 'dsu-msg dim', style: { margin: '9px 0 0' } }, '这是 npm 安装的更新器本体：只有它可以替换自身，升级由 DSH 热重载；安装或激活失败时宿主保留原版本并在这里显示原因。本地或 Git 源码版不会自动覆盖。') : null,
          rollback ? h('div', { className: 'dsu-msg dim', style: { margin: '9px 0 0' } }, `上次通过本面板从 ${rollback.from} 更新到了 ${rollback.to}。也可以在「回滚版本」里选择其它历史版本；回滚后当前版本会被暂缓更新，可随时恢复。`) : null,
          h('div', { className: 'dsu-actrow' }, actionNodes),
          rollbackNode,
          restorePointNode,
          diagnostic ? h('div', { className: 'dsu-diag' }, diagnostic) : null,
          (failed > 0 && !repaired && canRepairApi) || repaired
            ? h('div', { className: `dsu-repair${repaired ? ' done' : ''}` },
                h('div', { className: 'dsu-repair-top' },
                  h('span', { className: 'dsu-repair-title' }, h(DsuIcon, { name: repaired ? 'check' : 'wrench', size: 13 }), repaired ? '修复完成' : '修复这个插件'),
                  h('span', { className: 'dsu-repair-tag' }, repaired ? '已处理' : '仅影响此插件')),
                repaired
                  ? h(React.Fragment, null,
                      h('div', { className: 'dsu-repair-diag' }, h('span', { className: 'rdot' }), `重新挂载成功：${name} 的 ${Array.isArray(state.lastAction.rows) && state.lastAction.rows.length ? state.lastAction.rows.length : Math.max(1, failed || 1)} 个扩展已恢复加载，其它插件不受影响。`),
                      h('div', { className: 'dsu-repair-actions' }, h('button', { type: 'button', className: 'dsu-act', onClick: () => toggleOpen(name) }, '收起')))
                  : h(React.Fragment, null,
                      h('div', { className: 'dsu-repair-diag' }, h('span', { className: 'rdot' }), `${failed} 个扩展没有加载。插件本体已安装，先重新启用这个扩展，同时刷新它的加载状态并检查依赖是否完整。`),
                      h('div', { className: 'dsu-step' },
                        h('span', { className: 'dsu-step-num' }, '1'),
                        h('div', { className: 'dsu-step-text' },
                          h('b', null, `重新挂载未加载的扩展（${failed} 个）`),
                          h('span', null, '依次停用再启用加载失败的扩展，重新读取加载状态；不重装插件，也不清空它的数据。'))),
                      h('div', { className: 'dsu-repair-actions' },
                        h('button', { type: 'button', className: 'dsu-btn warn', disabled: anyBusy, onClick: () => void runAction(name, 'repair') }, repairing ? h(React.Fragment, null, h('span', { className: 'dsu-spin' }), ' 正在重新挂载…') : `重新挂载这 ${failed} 个扩展`),
                        h('span', { className: 'dsu-repair-alt' }, '暂不处理', h('span', { style: { margin: '0 5px' } }, '·'), '若没有失败扩展但加载异常，会改为重新启用整个插件。'))))
            : null,
        ) : null;

        return h('div', { key: name, 'data-name': name, className: `dsu-item${open ? ' open' : ''}` },
          h('div', { className: `dsu-row${open ? ' open' : ''}${status === 'current' || status === 'repaired' || status === 'updated' ? ' quiet' : ''}${pickMode ? ' picking' : ''}`,
            onClick: (event) => { if (event.target && event.target.closest && event.target.closest('button,a,input,select,label')) return; toggleOpen(name); } },
            h('span', { className: 'dsu-pkcell' }, pickMode ? h('input', { type: 'checkbox', 'aria-label': `选择 ${name} 卸载`, checked: selected, disabled: isSelf, onChange: () => toggleSelected(name) }) : null),
            h('span', { className: 'dsu-origin-host' },
              h('span', { className: `dsu-origin ${origin}` }, origin),
              h('button', { type: 'button', className: 'dsu-namebtn', title: `${name} · ${open ? '收起插件详情' : '点击展开插件详情'}`, 'aria-expanded': open, onClick: () => toggleOpen(name) },
                h('span', { className: 'dsu-name-text' }, name),
                h(DsuIcon, { name: open ? 'up' : 'down', size: 12, className: 'dsu-chev' }))),
            h('span', { className: `dsu-health${failed > 0 && !repaired ? ' bad' : ''}` }, failed > 0 && !repaired ? `${failed} 个扩展未加载` : total > 0 ? `${normalized} 个扩展正常` : total === 0 ? '无扩展入口' : ''),
            h('span', { className: 'dsu-vers' },
              h('span', { className: 'dsu-vcur' }, from || '—'),
              canUpgrade ? h(React.Fragment, null, h('span', { className: 'dsu-arrow', 'aria-hidden': 'true' }, '→'), h('span', { className: 'dsu-vto' }, to)) : null),
            h('span', { className: `dsu-status tone-${tone}` },
              h('span', { className: 'dsu-sline' }, h('span', { className: `dsu-dot ${tone === 'good' ? 'good' : tone === 'bad' ? 'bad' : tone === 'accent' ? 'accent' : tone === 'dim' ? 'dim' : 'dim'}` }), h('span', { className: 'dsu-txt' }, versionIgnored || checkIgnored ? statusText('ignored') : statusText(status))),
              rowHint ? h('span', { className: 'dsu-snote' }, rowHint) : null),
          ),
          detail,
        );
      };

      const errors = Array.isArray(display && display.errors) ? display.errors.filter((row) => row && !row.ignored) : [];
      const warningRows = errors.filter((row) => text(row.severity) === 'warning');
      const errorRows = errors.filter((row) => text(row.severity) !== 'warning');
      const renderErrorGroup = (list, warning) => list.length === 0 ? null : h('div', { className: `dsu-errors${warning ? ' warn' : ''}` },
        h('div', { className: 'dsu-err-head' }, warning ? `提示 ${list.length}` : `检测到 ${list.length} 个问题`, h('span', { className: 'dsu-msg dim' }, '可在下一轮检查中重试')),
        list.map((row) => h('div', { className: 'dsu-err', key: `${text(row.key)}:${text(row.target)}` },
          h('span', { className: 'dsu-err-dot' }),
          h('div', { className: 'dsu-err-body' },
            h('div', { className: 'dsu-err-line' }, `${translate(`stage.${text(row.stage)}`) || text(row.stage)} · ${text(row.target)}`),
            h('div', { className: 'dsu-err-msg' }, text(row.message) || text(row.detail)),
            row.hint ? h('div', { className: 'dsu-msg dim' }, text(row.hint)) : null),
          h('div', { className: 'dsu-err-actions' },
            String(text(row.stage)).startsWith('github') || String(text(row.stage)).startsWith('source')
              ? h('button', { type: 'button', className: 'dsu-btn soft dsu-sm', onClick: () => { if (String(text(row.stage)).startsWith('source')) void runSourceRetry(); else void runCheck(); } }, '重试')
              : null,
            h('button', { type: 'button', className: 'dsu-btn soft dsu-sm', disabled: Boolean(state.ackBusy), onClick: () => void runAck('ignore', text(row.key)) }, state.ackBusy === text(row.key) ? '忽略中…' : '忽略')))));

      const header = h('div', { className: 'dsu-head' },
        h('div', { className: 'dsu-head-left' },
          h('span', { className: 'dsu-mark' }, h(UpdaterMark, { size: 36 })),
          h('div', null,
            h('h1', { className: 'dsu-h1' }, translate('panel.title')),
            h('p', { className: 'dsu-sub' }, translate('panel.subtitle')))),
        h('div', { className: 'dsu-head-actions' },
          h('span', { className: 'dsu-last' }, `上次检查 ${formatWhen(display && display.finishedAt)}`),
          h('button', { type: 'button', className: 'dsu-btn soft', onClick: () => openSheet('settings') }, h(DsuIcon, { name: 'sliders', size: 14 }), '同步与自检'),
          h('button', { type: 'button', className: 'dsu-btn soft', onClick: () => openSheet('sources') }, h(DsuIcon, { name: 'layers', size: 14 }), '插件源'),
          h('button', { type: 'button', className: 'dsu-btn soft', disabled: running, onClick: () => void runCheck() }, running ? h('span', { className: 'dsu-spin' }) : h(DsuIcon, { name: 'refresh', size: 14 }), running ? '检查中…' : translate('panel.check'))));

      React.useEffect(() => {
        if (!sheet) return undefined;
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            setSheet(null);
          }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
      }, [sheet]);

      return h('div', { className: 'dshu-page dsu-shell' },
        h('style', null, CSS),
        header,
        autoReloading ? h('div', { className: 'dsu-banner' }, h('span', { className: 'dsu-spin' }), '操作完成，正在自动刷新页面以加载最新状态…') : null,
        h('div', { className: 'dsu-bar' },
          h('div', { className: 'dsu-filters' }, CHIPS.map(([key, label, tone]) => h('button', { key, type: 'button', className: `dsu-chip${filter === key ? ' on' : ''}`, 'aria-pressed': filter === key, onClick: () => commit({ filter: key, page: 1 }) },
            tone ? h('span', { className: `dsu-dot ${tone}` }) : null, label, h('b', null, counts[key])))),
          h('div', { className: 'dsu-bar-right' },
            h('label', { className: 'dsu-pick' }, '排序',
              h('select', { className: 'dsu-select', value: state.sortMode || 'default', 'aria-label': '排序方式', onChange: (event) => commit({ sortMode: event.target.value, page: 1 }) },
                SORT_MODES.map((mode) => h('option', { key: mode, value: mode }, translate(`panel.sort.${mode}`) || mode)))),
            h('button', { type: 'button', className: `dsu-btn ${upgradeRunning ? '' : 'accent'}`, disabled: anyBusy || pickMode || !supportsApi('updateBundle') || counts.upgrade === 0 && !upgradeAll, onClick: () => void runUpgradeAll(), title: !supportsApi('updateBundle') ? '当前 DSH 未提供必要的升级接口' : pickMode ? '正在卸载模式中，退出后再升级' : '逐个升级所有有新版本的插件' }, upgradeRunning ? h('span', { className: 'dsu-spin' }) : null, upgradeRunning ? '正在升级…' : `${translate('panel.upgradeAll') || '一键升级'} (${Object.values(viewAll).filter((item) => item.canUpgrade && !item.isSelf).length})`),
            h('button', { type: 'button', className: `dsu-btn dsu-bulk${pickMode ? ' on' : ''}`, disabled: anyBusy || !supportsApi('removeBundle'), title: !supportsApi('removeBundle') ? '当前 DSH 未提供卸载接口' : pickMode ? '退出卸载模式' : '卸载插件：点开后勾选要卸载的插件', 'aria-label': pickMode ? '退出卸载模式' : '卸载插件', 'aria-pressed': pickMode, onClick: () => { setConfirmKill(null); commit(pickMode ? { pickMode: false, selected: [] } : { pickMode: true, selected: [], preview: null, previewDismissed: false, accountError: null }); } }, h(DsuIcon, { name: pickMode ? 'close' : 'retire', size: 13 }), pickMode ? '退出' : '卸载'))),
        running ? h('div', { className: 'dsu-banner' }, h('span', { className: 'dsu-spin' }), running && display && display.phase ? `正在检查… ${text(display.phase)}` : '正在检查插件与插件源…') : null,
        upgradeRunning ? h('div', { className: 'dsu-banner dsu-taskbar', role: 'status', 'aria-live': 'polite' },
          h('span', { className: 'dsu-spin', 'aria-hidden': 'true' }),
          h('div', { className: 'dsu-task-copy' },
            h('span', { className: 'dsu-task-title' }, upgradeCancelRequested ? '正在停止批量升级…' : '正在逐个升级插件'),
            h('span', { className: 'dsu-task-detail' }, upgradeAll && upgradeAll.running ? `已完成 ${upgradeDone} / ${upgradeTotal}${upgradeCurrent ? ` · 当前 ${upgradeCurrent}` : ''}` : '正在准备第一项…'),
            h('span', { className: 'dsu-task-note' }, upgradeCancelRequested ? '当前插件完成或恢复后停止；其余插件保持原版本。' : '每次只处理一个插件，先保存恢复点；失败会先尝试还原。')),
          h('button', { type: 'button', className: 'dsu-btn soft dsu-sm', disabled: Boolean(state.upgradeCancelBusy) || !(upgradeAll && upgradeAll.running) || upgradeCancelRequested, title: '不会强行中断正在进行的安装；当前插件完成或恢复后停止批量操作', onClick: () => void cancelUpgradeAll() }, upgradeCancelRequested ? '正在停止…' : state.upgradeCancelBusy ? '正在发送…' : '停止后续')) : null,
        state.error ? h('div', { className: 'dsu-errors' }, h('div', { className: 'dsu-err-head' }, '操作遇到问题'), h('div', { className: 'dsu-err' }, h('span', { className: 'dsu-err-dot' }), h('div', { className: 'dsu-err-body' }, h('div', { className: 'dsu-err-msg' }, state.error)))) : null,
        state.openError ? h('div', { className: 'dsu-errors', role: 'alert' }, h('div', { className: 'dsu-err-head' }, '未能打开本地位置'), h('div', { className: 'dsu-err' }, h('span', { className: 'dsu-err-dot' }), h('div', { className: 'dsu-err-body' }, h('div', { className: 'dsu-err-msg' }, state.openError), state.openErrorPath ? h('div', { className: 'dsu-msg dim' }, state.openErrorPath) : null))) : null,
        renderErrorGroup(errorRows, false),
        renderErrorGroup(warningRows, true),
        h('div', { className: 'dsu-card' },
          h('div', { className: 'dsu-list-head' },
            h('input', { type: 'checkbox', className: 'dsu-check', disabled: !supportsApi('removeBundle'), 'aria-label': pickMode ? '全选或取消全选当前页可卸载插件' : '进入批量卸载模式', title: !supportsApi('removeBundle') ? '当前 DSH 未提供卸载接口' : pickMode ? '全选或取消全选当前页' : '进入批量卸载模式', checked: pickMode && allVisibleSelected, onChange: (event) => { const on = event.target.checked; setConfirmKill(null); if (!pickMode) { commit({ pickMode: true, selected: on ? selectableRows.map((item) => item.name) : [], preview: null, previewDismissed: false, accountError: null }); return; } const next = new Set(selectedNames); for (const item of selectableRows) { if (on) next.add(item.name); else next.delete(item.name); } commit({ selected: Array.from(next) }); } }),
            h('span', { className: 'dsu-th name' }, '名称'),
            h('span', { className: 'dsu-th ext' }, '扩展'),
            h('span', { className: 'dsu-th ver' }, '版本'),
            h('span', { className: 'dsu-th st' }, '状态')),
          pickMode ? h('div', { className: 'dsu-pickbar' },
            h('span', null, '卸载模式：', h('b', null, `已选 ${selectedNames.length} 个插件`), ' · 勾选要卸载的插件，再点确认。'),
            h('div', { className: 'dsu-pickbar-actions' },
              h('button', { type: 'button', className: 'dsu-btn soft dsu-sm', disabled: state.actionBusy, onClick: () => commit({ selected: selectedNames.length > 0 ? [] : viewAll.filter((item) => !item.isSelf).map((item) => item.name) }) }, selectedNames.length > 0 ? '取消全选' : '全选'),
              h('button', { type: 'button', className: 'dsu-btn dsu-danger dsu-sm', disabled: Boolean(state.actionBusy) || selectedNames.length === 0, onClick: () => void uninstallSelected() }, state.actionBusy && String(state.actionBusy).endsWith(':uninstall') ? '正在卸载…' : confirmKill === '__batch__' ? `确认卸载 (${selectedNames.length})` : `卸载所选 (${selectedNames.length})`),
              h('button', { type: 'button', className: 'dsu-btn soft dsu-sm', disabled: Boolean(state.actionBusy), onClick: () => commit({ pickMode: false, selected: [] }) }, '取消'))) : null,
          running && rows.length === 0 && !display ? h('div', { className: 'dsu-empty' }, h(DsuIcon, { name: 'refresh', size: 26 }), translate('panel.loadingList')) : null,
          rows.length === 0 && display && !running ? h('div', { className: 'dsu-empty' }, h(DsuIcon, { name: 'layers', size: 26 }), translate('panel.empty')) : null,
          sorted.length === 0 && rows.length > 0 ? h('div', { className: 'dsu-empty' }, h(DsuIcon, { name: filter === 'upgrade' ? 'check' : 'layers', size: 26 }), filter === 'upgrade' ? '当前没有可更新的插件。' : '这个筛选下没有插件。') : null,
          grouped.map((group) => h('div', { key: group.key, className: 'dsu-group' },
            h('div', { className: 'dsu-group-head' }, group.title, h('span', { className: 'dsu-group-count' }, String(group.items.length)), h('span', { className: 'dsu-group-note' }, '· ' + group.note)),
            group.items.map((item) => renderRow(item)))),
          rows.length > 0 || updaterVersion ? h(React.Fragment, null,
            rows.length > 0 ? h('div', { className: 'dsu-foot' },
              h('span', { className: 'dsu-footinfo' }, `共 ${rows.length} 个插件 ·`, filter === 'all' && sorted.length === rows.length ? ` 当前显示 ${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, sorted.length)}` : ` 当前筛选 ${sorted.length} 个`),
              h('span', { className: 'dsu-pk-grow' }),
              h('label', { className: 'dsu-pick' }, '每页',
                h('select', { className: 'dsu-select', value: pageSize, 'aria-label': '每页数量', onChange: (event) => commit({ pageSize: Number(event.target.value), page: 1 }) }, PAGE_SIZES.map((size) => h('option', { key: size, value: size }, `${size} 条`)))),
              h('span', { className: 'dsu-msg dim' }, `第 ${page} / ${totalPages} 页`),
              totalPages > 1 ? h(React.Fragment, null,
                h('button', { type: 'button', className: 'dsu-pgbtn', disabled: page <= 1, onClick: () => commit({ page: page - 1 }) }, '上一页'),
                h('button', { type: 'button', className: 'dsu-pgbtn', disabled: page >= totalPages, onClick: () => commit({ page: page + 1 }) }, '下一页')) : null) : null,
            updaterVersion ? h('div', { className: 'dsu-versionbar', 'aria-label': '更新器版本信息', title: updaterVersionMismatch ? `磁盘已安装 v${installedUpdaterVersion.replace(/^v/i, '')}，当前 DSH 进程仍运行 v${updaterVersion.replace(/^v/i, '')}。完全退出并重新打开 DSH 后加载新版本。` : '当前正在运行并绘制这个面板的 dsh-panel-updater 版本' },
              h('span', { className: 'dsu-versionname' }, 'dsh-panel-updater'),
              h('span', { className: 'dsu-versiondot', 'aria-hidden': 'true' }),
              updaterVersionMismatch
                ? h('span', { className: 'dsu-versionnum' }, `已安装 v${installedUpdaterVersion.replace(/^v/i, '')} · 运行中 v${updaterVersion.replace(/^v/i, '')} · 重启 DSH 后加载`)
                : h('span', { className: 'dsu-versionnum' }, `v${updaterVersion.replace(/^v/i, '')}`)) : null) : null),
        sheet ? h('div', { className: 'dsu-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': sheet === 'settings' ? '同步与自检' : '插件源管理', onMouseDown: (event) => { if (event.target === event.currentTarget) setSheet(null); } },
          h('div', { className: 'dsu-scrim', onClick: () => setSheet(null) }),
          h('div', { className: 'dsu-sheet' }, sheet === 'settings' ? renderSettings() : renderSources())) : null,
        notice ? h('div', { className: `dsu-toast${notice.tone === 'bad' ? ' bad' : notice.tone === 'info' ? ' info' : ''}`, role: 'status' }, h(DsuIcon, { name: notice.tone === 'bad' ? 'close' : notice.tone === 'info' ? 'refresh' : 'check', size: 15 }), h('span', null, notice.text), h('button', { type: 'button', 'aria-label': '关闭提示', onClick: () => setNotice(null) }, '×')) : null,
      );
    }

    return {
      inject: ['slots'],
      /** Pure open-panel decision, exposed so the client regression test can pin it. */
      shouldCheckOnOpen,
      apply(ctx) {
        // Localized text: the locale service when it answers, the built-in copy otherwise.
        ctx.effect(() => {
          const disposers = [];
          const locale = ctx.get('locale');
          if (locale) {
            try {
              // DSH 0.4 exposes { active, locales, revision }; older hosts used
              // id/locale. Accept a string too so a tiny locale stub still works.
              // Only zh and en dictionaries are registered; other active
              // locales resolve to English through the service fallback chain.
              let seenRevision = null;
              const readSnapshot = () => {
                try {
                  return locale.getSnapshot?.() ?? locale.getLocale?.() ?? null;
                } catch {
                  return null;
                }
              };
              const applySnapshot = (snapshot) => {
                if (!snapshot) return;
                const revision = typeof snapshot === 'object' && Number.isFinite(snapshot.revision)
                  ? snapshot.revision
                  : null;
                // A queued older snapshot must not switch the language back.
                if (revision !== null && seenRevision !== null && revision < seenRevision) return;
                const id = typeof snapshot === 'string'
                  ? snapshot
                  : snapshot?.active ?? snapshot?.id ?? snapshot?.locale ?? snapshot?.code;
                let next = activeLocale;
                if (typeof id === 'string' && id) next = id.toLowerCase().startsWith('zh') ? 'zh' : 'en';
                let changed = next !== activeLocale;
                activeLocale = next;
                if (revision !== null && revision !== seenRevision) {
                  seenRevision = revision;
                  changed = true;
                }
                if (changed) commit({ localeRevision: (store.localeRevision || 0) + 1 });
              };
              applySnapshot(readSnapshot() ?? locale.getLocale?.());
              if (typeof locale.subscribe === 'function') {
                const removeLocale = locale.subscribe((snapshot) => {
                  // The real service passes no argument; read the latest
                  // snapshot so a queued older callback cannot win.
                  applySnapshot(readSnapshot() ?? snapshot);
                });
                if (typeof removeLocale === 'function') disposers.push(removeLocale);
              }
              const removeZh = locale.register(NS, 'zh', COPY.zh);
              const removeEn = locale.register(NS, 'en', COPY.en);
              if (typeof removeZh === 'function') disposers.push(removeZh);
              if (typeof removeEn === 'function') disposers.push(removeEn);
              const bound = locale.bind(NS);
              if (typeof bound === 'function') {
                translate = (key, vars) => {
                  let rendered;
                  try {
                    rendered = bound(key);
                    if (rendered && typeof rendered === 'object') rendered = rendered.default;
                  } catch {
                    rendered = undefined;
                  }
                  if (typeof rendered !== 'string' || !rendered || rendered === key) {
                    return builtinCopy(key, vars);
                  }
                  if (!vars) return rendered;
                  return rendered.replace(/\{(\w+)\}/g, (whole, name) =>
                    vars[name] === undefined ? whole : String(vars[name]),
                  );
                };
              }
              // Dictionary registration can bump the revision without a
              // language switch; make sure the rendered copy catches up.
              applySnapshot(readSnapshot() ?? locale.getLocale?.());
            } catch {
              /* the built-in copy stays */
            }
          }
          return () => {
            for (const dispose of disposers) {
              try {
                dispose();
              } catch {
                /* ignore */
              }
            }
          };
        }, 'updater locale');

        // Keep the sidebar dot current even while the panel is closed.
        ctx.effect(() => {
          void readStatus();
          const timer = setInterval(() => {
            if (document.hidden) return;
            void readStatus();
          }, POLL_MS);
          return () => clearInterval(timer);
        }, 'updater poll');

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: 'updater',
              order: 20,
              label: () => translate('panel.title'),
            },
            UpdaterGlyph,
          ),
        );

        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: 'updater' }, UpdaterPage),
        );
      },
    };
  },
});
