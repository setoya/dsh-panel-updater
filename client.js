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
    const ACCOUNT_URL = 'api/dsh-updater/account';
    const ACCOUNT_SAVE_URL = 'api/dsh-updater/account/save';
    const ACCOUNT_PREVIEW_URL = 'api/dsh-updater/account/preview';
    const ACCOUNT_APPLY_URL = 'api/dsh-updater/account/apply';
    const ACK_URL = 'api/dsh-updater/ack';
    /** Rows per page offered in the plugin card head. */
    const PAGE_SIZES = [10, 20, 30];
    const DEFAULT_PAGE_SIZE = 20;
    /** A report older than this is re-checked when the panel opens. */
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
    /** Idle poll so the sidebar dot stays truthful without opening the panel. */
    const POLL_MS = 8_000;
    /** Notes that mean "the source could not be asked", not "already newest". */
    const UNVERIFIED_NOTES = new Set(['not-updatable', 'not-found', 'no-compatible-version', 'github-rate-limited']);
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
        'row.depsManual': '这个依赖不在插件市场，需要在 profile 目录里手动安装。',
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
        'settings.autoCheckHint': '关闭后只有打开面板或手动点击时才检查。',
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
        'status.skipped': '跳过',
        'status.unknown': '未核对',
        'status.failed': '失败',
        'note.self': '不自动更新自身',
        'note.git': '随源仓库更新',
        'note.not-updatable': '本地安装，无源可拉取',
        'note.not-found': '源中未找到该包',
        'note.no-compatible-version': '源中有新版本但不可用',
        'note.incompatible-host': '新版本要求更高版本的 DSH，已跳过',
        'note.restart-required': '重启后生效',
        'note.overridden': '被更高优先级配置覆盖',
        'note.auto-update-off': '已关闭自动安装',
        'note.deferred': '下次打开面板时安装',
        'note.registry-network': '源请求失败',
        'note.github-rate-limited': 'GitHub 查询被限流，稍后自动重试',
        'note.registry-error': '源查询异常',
        'note.update-threw': '更新异常',
        'note.alias-manual': 'npm 别名安装，需手动升级',
        'stage.registry': '源查询',
        'stage.update': '更新',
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
        'row.depsManual': 'This dependency is not in the plugin market; install it in the profile directory.',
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
        'settings.autoCheckHint': 'Off means checking only when you open this panel.',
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
        'status.skipped': 'Skipped',
        'status.unknown': 'Not checked',
        'status.failed': 'Failed',
        'note.self': 'Never updates itself',
        'note.git': 'Follows its repository',
        'note.not-updatable': 'Local install; no source to pull',
        'note.not-found': 'Not published on the source',
        'note.no-compatible-version': 'A newer version exists but is unusable',
        'note.incompatible-host': 'The newer release needs a newer DSH; skipped',
        'note.restart-required': 'Applies after a restart',
        'note.overridden': 'Overridden by a higher-priority layer',
        'note.auto-update-off': 'Automatic install is off',
        'note.deferred': 'Installs the next time this panel opens',
        'note.registry-network': 'Source request failed',
        'note.github-rate-limited': 'GitHub API rate-limited; will retry later',
        'note.registry-error': 'Source lookup failed',
        'note.update-threw': 'Update failed',
        'note.alias-manual': 'npm alias install; upgrade manually',
        'stage.registry': 'Source lookup',
        'stage.update': 'Update',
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
      upgradeBusy: false,
      account: null,
      accountError: null,
      accountBusy: false,
      preview: null,
      previewDismissed: false,
      selected: [],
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
      listeners: new Set(),
    };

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
      Object.assign(store, patch);
      const report = store.report;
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
      const body = await response.json();
      if (!response.ok || !body?.ok) {
        const failure = new Error(text(body?.error) || `HTTP ${response.status}`);
        failure.status = response.status;
        throw failure;
      }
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
      try {
        const response = await fetchRead(STATUS_URL, { headers: { accept: 'application/json' } });
        const body = await response.json();
        if (!response.ok || !body?.ok) {
          const failure = new Error(text(body?.error) || `HTTP ${response.status}`);
          failure.status = response.status;
          throw failure;
        }
        const clear = store.errorSource === 'status' ? { error: null, errorSource: null } : {};
        commit({
          report: body.report,
          retryingSources: Boolean(body.report && body.report.retryingSources),
          ...clear,
        });
        return body.report;
      } catch (error) {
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
    const runAck = async (action, key) => {      try {
        const body = await postJson(ACK_URL, { action, key });
        commit({ report: body.report, error: null, errorSource: null });
      } catch (error) {
        commit({ error: describe(error), errorSource: 'ack' });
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
    const runAction = async (name, action) => {
      const key = `${name}:${action}`;
      if (store.actionBusy) return;
      commit({ actionBusy: key, lastAction: null });
      try {
        const body = await postJson(ACTION_URL, { name, action });
        const clear = store.errorSource === 'action' ? { error: null, errorSource: null } : {};
        commit({ report: body.report, lastAction: body.action, ...clear });
      } catch (error) {
        commit({ error: describe(error), errorSource: 'action' });
      } finally {
        commit({ actionBusy: null });
      }
    };

    /** Save one settings patch; the Host re-arms its timer from it. */
    const updateSettings = async (patch) => {
      const draft = { ...(store.settings ?? {}), ...patch };
      commit({ settings: draft, settingsSaving: true });
      try {
        const body = await postJson(SETTINGS_URL, patch);
        commit({ report: body.report, settings: body.settings, settingsSaving: false });
      } catch (error) {
        commit({ error: describe(error), errorSource: 'action', settingsSaving: false });
      }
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
        `1. 网络是否可达：curl -sS -m 10 -o /dev/null -w '%{http_code}' "${url}"`,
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
      commit({ upgradeBusy: true });
      try {
        const body = await postJson(UPGRADE_ALL_URL);
        commit({ report: body.report });
      } catch (error) {
        commit({ error: describe(error), errorSource: 'action' });
      } finally {
        commit({ upgradeBusy: false });
      }
    };

    /** Copy the generated code to the clipboard. */
    const copySyncCode = async () => {
      if (!store.syncCode) return;
      try {
        await navigator.clipboard.writeText(store.syncCode);
        commit({ codeCopied: true, accountError: null });
      } catch (error) {
        commit({ codeCopied: false, accountError: describe(error) });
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
      try {
        const response = await fetch(ACCOUNT_URL, { headers: { accept: 'application/json' } });
        const body = await response.json();
        if (!response.ok || !body?.ok) throw new Error(text(body?.error) || `HTTP ${response.status}`);
        commit({ account: body, accountError: null });
      } catch (error) {
        commit({ accountError: describe(error) });
      }
    };

    /** Write this machine's plugin list into the account snapshot. */
    const saveAccount = async () => {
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
      commit({ accountBusy: true, accountError: null });
      try {
        const response = await fetch(`${ACCOUNT_PREVIEW_URL}?device=${DEVICE}`, {
          headers: { accept: 'application/json' },
        });
        const body = await response.json();
        if (!response.ok || !body?.ok) throw new Error(text(body?.error) || `HTTP ${response.status}`);
        const items = Array.isArray(body.items) ? body.items : [];
        // Preselect exactly what this device can install right now.
        const selected = items
          .filter((item) => item.compatible && !item.installed && !item.local)
          .map((item) => item.name);
        commit({ preview: body, previewDismissed: false, selected });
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
          ? items.filter((item) => item.compatible && !item.local).map((item) => item.name)
          : [],
      });
    };

    /** Install the selected plugins, from the account snapshot or from a code. */
    const applySelected = async () => {
      if (store.selected.length === 0) return;
      const fromCode = Boolean(store.preview && store.preview.source === 'code');
      commit({ accountBusy: true, accountError: null });
      try {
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
          const body = await postJson(IMPORT_URL, { document });
          commit({
            report: body.report,
            preview: null,
            previewDismissed: false,
            selected: [],
            codeDoc: null,
            codeInput: '',
          });
        } else {
          const body = await postJson(ACCOUNT_APPLY_URL, { names: store.selected, device: DEVICE });
          commit({ report: body.report });
        }
      } catch (error) {
        commit({ accountError: describe(error) });
      } finally {
        commit({ accountBusy: false });
      }
    };

    /** Ask the Host to reveal a local path in the system file manager. */
    const runOpenPath = async (path) => {
      try {
        await postJson(OPEN_URL, { path });
        commit({ openError: null });
      } catch (error) {
        commit({ openError: describe(error) });
      }
    };

    /** Add or remove one plugin source; the Host re-reads the list. */
    const runSourceManage = async (action, url) => {
      commit({ sourceBusy: true, sourceError: null });
      try {
        const body = await postJson(SOURCES_URL, { action, url });
        commit({ report: body.report });
        return true;
      } catch (error) {
        commit({ sourceError: describe(error) });
        return false;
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
.dshu-page { height: 100%; overflow: auto; box-sizing: border-box;
  /* ---- theme-adaptive palette ----------------------------------------------
     Every colour asks the theme first and falls back to a literal of its own. A
     theme's semantic tokens are guaranteed to be readable on that theme's surfaces,
     which is what lets the panel survive the many community themes; the literals
     only apply when a token is absent or unusable. --dshu-accent-fg mirrors the
     theme's "text on brand" colour so a filled button can never become invisible. */
  --dshu-fg: var(--dsw-alias-label-primary, #f2f2f4);
  --dshu-fg-dim: var(--dsw-alias-label-secondary, #a9aeb6);
  --dshu-surface: var(--dsw-alias-bg-layer-1, rgba(24, 24, 26, 0.72));
  --dshu-surface-2: var(--dsw-alias-bg-layer-2, rgba(38, 38, 42, 0.72));
  --dshu-line: var(--dsw-alias-border-l1, rgba(255, 255, 255, 0.14));
  --dshu-line-2: var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.24));
  --dshu-accent: var(--dsw-alias-brand-primary, #4a63c8);
  --dshu-accent-fg: var(--dsw-alias-label-primary-inverted, #ffffff);
  /* Status colours are fixed on purpose. "Error is red, warning is orange" is a
     universal meaning: a theme is free to restyle surfaces, but a theme that turns
     state-error purple would make a real failure read as decoration. */
  --dshu-warn: #c2760c;
  --dshu-warn-fg: #1a1205;
  --dshu-danger: #dc2626;
  --dshu-danger-fg: #ffffff;
  --dshu-good: #15803d;
  --dshu-good-fg: #ffffff;
  --dshu-idle: #9ca3af;
  --dshu-on-brand: var(--dshu-accent-fg, #ffffff);
  padding: 26px clamp(20px, 4vw, 44px) 52px; max-width: 1000px; margin: 0 auto;
  color: var(--dshu-fg); background: var(--dshu-surface);
  font-size: 13.5px; line-height: 1.55; scrollbar-gutter: stable; }
/* The scheme only swaps the *fallback* literals: a theme that defines the tokens is
   always obeyed, and a theme that defines none still gets a palette that suits it. */
.dshu-page[data-scheme="light"] {
  --dshu-accent: var(--dsw-alias-brand-primary, #2563eb);
  --dshu-line-2: var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.24));
  --dshu-surface: var(--dsw-alias-bg-layer-1, #ffffff);
}
.dshu-page[data-scheme="dark"] {
  --dshu-line-2: var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.26));
}
.dshu-head { display: flex; align-items: flex-start; gap: 18px; justify-content: space-between; }
.dshu-title { font-size: 21px; font-weight: 600; letter-spacing: .01em; line-height: 1.3; }
.dshu-sub { margin-top: 5px; font-size: 13px; color: var(--dshu-fg-dim); max-width: 580px; }
.dshu-actions { display: flex; align-items: center; gap: 12px; flex-shrink: 0; }
.dshu-time { font-size: 12.5px; color: var(--dshu-fg-dim); white-space: nowrap; }
.dshu-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  text-decoration: none;
  height: 34px; padding: 0 16px; border-radius: 9px; font-size: 13.5px; font-weight: 500;
  border: 1px solid var(--dshu-line-2); background: var(--dshu-surface-2);
  color: var(--dshu-fg); cursor: pointer; white-space: nowrap;
  transition: background .15s ease, border-color .15s ease, color .15s ease; }
.dshu-btn:disabled { opacity: .45; cursor: default; }
.dshu-btn:hover, a.dshu-btn:hover { text-decoration: none; }
.dshu-btn:focus-visible { outline: 2px solid var(--dshu-accent); outline-offset: 2px; }
@media (hover: hover) {
  .dshu-btn:hover:not(:disabled) { background: var(--dshu-surface); border-color: var(--dshu-line-2); }
}
.dshu-btn-sm { height: 28px; padding: 0 11px; font-size: 12px; border-radius: 7px; font-weight: 500; }
.dshu-btn-primary { background: var(--dshu-accent); border-color: var(--dshu-accent);
  color: var(--dshu-on-brand); font-weight: 600; }
@media (hover: hover) {
  .dshu-btn-primary:hover:not(:disabled) { background: var(--dshu-accent);
    border-color: var(--dshu-accent); filter: brightness(1.08); }
}
.dshu-btn-upgrade { background: var(--dshu-accent);
  border-color: var(--dshu-accent); color: var(--dshu-on-brand); font-weight: 600; }
@media (hover: hover) {
  .dshu-btn-upgrade:hover:not(:disabled) { background: var(--dshu-accent);
    border-color: var(--dshu-accent); filter: brightness(1.08); }
}
.dshu-btn-warn { background: var(--dshu-warn);
  border-color: var(--dshu-warn); color: var(--dshu-warn-fg); font-weight: 600; }
@media (hover: hover) {
  .dshu-btn-warn:hover:not(:disabled) { background: var(--dshu-warn);
    border-color: var(--dshu-warn); filter: brightness(1.06); }
}
.dshu-btn-success { background: var(--dshu-good);
  border-color: var(--dshu-good); color: var(--dshu-good-fg); font-weight: 600; }
@media (hover: hover) {
  .dshu-btn-success:hover:not(:disabled) { background: var(--dshu-good);
    border-color: var(--dshu-good); filter: brightness(1.06); }
}
/* "Let DeepSeek handle it": an outline button. Painting the label colour as the
   background inverts the contrast, and a theme whose label colour is white turns
   that into white on white — an outline can never do that. */
.dshu-btn-agent { background: transparent; border-color: var(--dshu-line-2);
  color: var(--dshu-fg); font-weight: 600; }
@media (hover: hover) {
  .dshu-btn-agent:hover:not(:disabled) { background: var(--dshu-surface-2);
    border-color: var(--dshu-fg); }
}
.dshu-btn-repo { background: var(--dshu-good);
  border-color: var(--dshu-good); color: var(--dshu-good-fg); font-weight: 600; }
@media (hover: hover) {
  .dshu-btn-repo:hover:not(:disabled) { background: var(--dshu-good);
    border-color: var(--dshu-good); filter: brightness(1.06); }
}
.dshu-btn-source { background: var(--dshu-surface-2);
  border-color: var(--dshu-accent); color: var(--dshu-accent); font-weight: 600; }
@media (hover: hover) {
  .dshu-btn-source:hover:not(:disabled) { background: var(--dshu-surface-2);
    border-color: var(--dshu-accent); color: var(--dshu-accent); }
}
.dshu-footer { margin-top: 18px; font-size: 11.5px; color: var(--dshu-fg-dim);
  display: flex; justify-content: flex-end; gap: 10px; }
.dshu-account { padding: 12px 16px 16px; display: flex; flex-direction: column; gap: 8px; }
.dshu-account-line { font-size: 12.5px; color: var(--dshu-fg-dim); }
.dshu-account-line strong { color: var(--dshu-fg); font-weight: 600; }
.dshu-picker-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
  padding: 10px 16px; background: var(--dshu-surface-2);
  border-top: 1px solid var(--dshu-line); font-size: 12.5px;
  color: var(--dshu-fg-dim); }
.dshu-picker { max-height: 330px; overflow: auto; }
.dshu-pick { display: flex; align-items: center; gap: 10px; padding: 8px 16px; font-size: 12.5px;
  border-bottom: 1px solid var(--dshu-line); }
.dshu-pick:last-child { border-bottom: 0; }
.dshu-pick input[type="checkbox"] { width: 15px; height: 15px; flex-shrink: 0;
  accent-color: var(--dshu-accent); cursor: pointer; }
.dshu-pick-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dshu-pick-version { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px; color: var(--dshu-fg-dim); }
.dshu-pick-state { font-size: 11.5px; white-space: nowrap; color: var(--dshu-fg-dim); }
.dshu-pick-bad { color: var(--dshu-warn); }
.dshu-pick-warn { color: var(--dshu-warn); }
.dshu-pick-main { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; cursor: pointer; }
.dshu-pick-source { max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px;
  color: var(--dshu-fg-dim); }
.dshu-pick-good { color: var(--dshu-good); }
.dshu-picker-actions { display: flex; gap: 10px; padding: 12px 16px; justify-content: flex-end;
  border-top: 1px solid var(--dshu-line); flex-wrap: wrap; }
.dshu-note-warn { font-size: 12px; color: var(--dshu-warn); }
.dshu-code { padding: 12px 16px 16px; display: flex; flex-direction: column; gap: 10px; }
.dshu-code-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.dshu-code-meta { font-size: 12px; color: var(--dshu-fg-dim); }
.dshu-code-area { width: 100%; box-sizing: border-box; min-height: 76px; resize: vertical;
  padding: 9px 11px; border-radius: 8px; border: 1px solid var(--dshu-line);
  background: var(--dshu-surface-2); color: var(--dshu-fg);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px; line-height: 1.5; word-break: break-all; }
.dshu-code-area:focus-visible { outline: 2px solid var(--dshu-accent); outline-offset: 1px; }
.dshu-origin { display: inline-flex; align-items: center; height: 17px; padding: 0 6px;
  border-radius: 5px; border: 1px solid var(--dshu-line); background: var(--dshu-surface-2);
  font-size: 10.5px; letter-spacing: .02em; color: var(--dshu-fg-dim); text-transform: lowercase; }
.dshu-guide { margin-top: 6px; padding: 9px 11px; border-radius: 8px;
  background: var(--dshu-surface-2); border: 1px solid var(--dshu-line);
  font-size: 12px; line-height: 1.6; color: var(--dshu-fg-dim); }
.dshu-guide strong { color: var(--dshu-fg); font-weight: 600; }
.dshu-guide code { display: block; margin-top: 5px; padding: 6px 8px; border-radius: 6px;
  background: var(--dshu-surface-2); color: var(--dshu-fg);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px;
  white-space: pre-wrap; word-break: break-all; }
.dshu-guide-actions { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
.dshu-sync { padding: 12px 16px 16px; display: flex; flex-direction: column; gap: 11px; }
.dshu-sync-note { font-size: 12.5px; line-height: 1.6; color: var(--dshu-fg-dim); }
.dshu-sync-actions { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.dshu-file { display: none; }
.dshu-sync-list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column;
  gap: 5px; font-size: 12.5px; }
.dshu-sync-list li { display: flex; gap: 8px; align-items: baseline; }
.dshu-sync-ok { color: var(--dshu-good); }
.dshu-sync-bad { color: var(--dshu-danger); }
.dshu-sync-dim { color: var(--dshu-fg-dim); }
.dshu-counts { margin-top: 16px; font-size: 12.5px; color: var(--dshu-fg-dim); }
.dshu-card { margin-top: 16px; border: 1px solid var(--dshu-line); border-radius: 11px;
  background: var(--dshu-surface); overflow: hidden; }
.dshu-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 13px 16px; font-size: 16px; font-weight: 600; letter-spacing: .01em;
  color: var(--dshu-fg); border-bottom: 1px solid var(--dshu-line); }
.dshu-section-head { display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 10px 16px; background: var(--dshu-surface-2); font-size: 14px; font-weight: 600;
  color: var(--dshu-fg); border-top: 1px solid var(--dshu-line);
  border-bottom: 1px solid var(--dshu-line); }
.dshu-tabs { display: inline-flex; gap: 3px; padding: 3px; border-radius: 8px;
  background: var(--dshu-surface-2); border: 1px solid var(--dshu-line); }
.dshu-tab { border: 0; background: transparent; color: var(--dshu-fg-dim);
  font-size: 12px; font-weight: 600; padding: 4px 12px; border-radius: 6px; cursor: pointer;
  white-space: nowrap; }
.dshu-tab:focus-visible { outline: 2px solid var(--dshu-accent); outline-offset: 1px; }
.dshu-tab-on { background: var(--dshu-accent); color: var(--dshu-on-brand); }
.dshu-settings { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 4px 20px; padding: 8px 16px 14px; }
/* One row of switches: the interval moved up into the card head. */
.dshu-settings-row { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 22px;
  padding: 8px 16px 12px; }
.dshu-settings-row .dshu-field-hint { flex: 1 0 100%; margin: 0; }
.dshu-head-right { display: inline-flex; align-items: center; gap: 12px; font-weight: 400; }
.dshu-headselect { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px;
  color: var(--dshu-fg-dim); cursor: pointer; }
.dshu-headselect select { height: 26px; border-radius: 7px; border: 1px solid var(--dshu-line);
  background: var(--dshu-surface-2); color: var(--dshu-fg);
  font-size: 12.5px; padding: 0 6px; cursor: pointer; }
.dshu-field { display: flex; align-items: center; gap: 9px; padding: 7px 0; font-size: 13px; }
.dshu-field label { cursor: pointer; }
.dshu-field input[type="checkbox"] { width: 15px; height: 15px; accent-color: var(--dshu-accent); cursor: pointer; }
.dshu-field select { height: 30px; border-radius: 8px; border: 1px solid var(--dshu-line);
  background: var(--dshu-surface-2); color: var(--dshu-fg);
  font-size: 13px; padding: 0 8px; cursor: pointer; }
.dshu-field-hint { grid-column: 1 / -1; margin: 0 0 4px; font-size: 12px; color: var(--dshu-fg-dim); }
/* Sliding switch: the checkbox stays in the DOM for keyboard and screen readers.
   On: brand track darkened by a flat overlay (so it reads blue without glowing)
   with the theme background as the knob, which stays legible in either theme. */
.dshu-switch { position: relative; display: inline-flex; align-items: center; gap: 10px;
  padding: 7px 0; cursor: pointer; user-select: none; }
.dshu-switch input { position: absolute; width: 1px; height: 1px; opacity: 0; margin: 0; pointer-events: none; }
.dshu-switch-track { position: relative; flex: none; width: 40px; height: 22px; border-radius: 11px;
  background: var(--dshu-surface-2); border: 1px solid var(--dshu-line);
  transition: background-color .16s ease, border-color .16s ease; }
.dshu-switch-track::after { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px;
  border-radius: 50%; background: var(--dshu-fg-dim);
  transition: transform .16s ease, background .16s ease; }
.dshu-switch input:checked + .dshu-switch-track {
  background-color: var(--dshu-accent);
  background-image: linear-gradient(rgba(0, 0, 0, .18), rgba(0, 0, 0, .18));
  border-color: var(--dshu-accent); }
.dshu-switch input:checked + .dshu-switch-track::after {
  transform: translateX(18px); background: var(--dsw-alias-bg-layer-1, #232324);
  box-shadow: 0 1px 2px rgba(0, 0, 0, .45); }
.dshu-switch input:focus-visible + .dshu-switch-track { outline: 2px solid var(--dshu-accent); outline-offset: 2px; }
.dshu-switch input:disabled + .dshu-switch-track { opacity: .45; }
.dshu-switch-text { font-size: 13px; color: var(--dshu-fg); }
.dshu-saved { font-size: 12px; color: var(--dshu-good); }
.dshu-hostnote { font-size: 11.5px; color: var(--dshu-warn); max-width: 260px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dshu-grouphead { display: flex; align-items: center; gap: 8px; padding: 10px 16px;
  font-size: 15px; font-weight: 600; color: var(--dshu-fg);
  background: var(--dshu-surface-2); border-bottom: 1px solid var(--dshu-line); }
.dshu-groupcount { font-weight: 400; opacity: .8; }
/* Selection column, then the five data columns. The action column wraps instead of
   overflowing: several buttons on a narrow panel used to slide under the status
   text, which is what made the row look overlapped. */
.dshu-row { display: grid; grid-template-columns: 26px minmax(0, 1fr) 72px 72px 132px minmax(200px, 268px);
  gap: 12px; align-items: start; padding: 11px 16px; font-size: 13px;
  border-bottom: 1px solid var(--dshu-line); }
.dshu-pick { display: flex; align-items: center; justify-content: center; padding-top: 2px; }
.dshu-pick input { width: 14px; height: 14px; margin: 0; accent-color: var(--dshu-accent); cursor: pointer; }
/* Top-aligned so a row with several meta lines keeps its version and status on the
   same line as the name; only the button block centres in the taller row. */
.dshu-row > .dshu-version, .dshu-row > .dshu-chip { padding-top: 1px; }
.dshu-row > .dshu-rowactions { align-self: center; }
.dshu-row:last-child { border-bottom: 0; }
.dshu-row-head { font-size: 12px; color: var(--dshu-fg-dim); padding-top: 9px; padding-bottom: 9px; }
.dshu-nameblock { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
/* Badge and name share the first line, so the version and status columns line up
   with the name instead of the badge above it. */
.dshu-name-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.dshu-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.dshu-version { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px;
  color: var(--dshu-fg-dim); }
.dshu-link { color: var(--dshu-fg); text-decoration: none; }
.dshu-link:hover { color: var(--dshu-accent); text-decoration: underline; }
.dshu-link:focus-visible { outline: 2px solid var(--dshu-accent); outline-offset: 2px; border-radius: 3px; }
.dshu-meta { min-width: 0; display: flex; flex-wrap: wrap; gap: 3px 10px; font-size: 11.5px;
  color: var(--dshu-fg-dim); }
.dshu-flag-bad { color: var(--dshu-danger); }
.dshu-flag-warn { color: var(--dshu-warn); }
.dshu-chip { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 2px 6px;
  min-width: 0; max-width: 100%; overflow-wrap: anywhere; font-size: 12px; }
.dshu-note { flex-basis: 100%; margin-left: 12px; font-size: 11.5px; color: var(--dshu-fg-dim); }
.dshu-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--dshu-idle); flex-shrink: 0; }
.dshu-dot-current { background: var(--dshu-good); }
.dshu-dot-updated { background: var(--dshu-accent); }
.dshu-dot-skipped { background: var(--dshu-warn); }
.dshu-dot-unknown { background: var(--dshu-idle); }
.dshu-dot-failed { background: var(--dshu-danger); }
.dshu-rowactions { display: flex; align-items: center; gap: 5px; justify-content: flex-end;
  flex-wrap: wrap; row-gap: 5px; }
.dshu-tier { height: 24px; border-radius: 7px; border: 1px solid var(--dshu-line);
  background: var(--dshu-surface-2); color: var(--dshu-fg);
  font-size: 12px; padding: 0 2px; cursor: pointer; flex: none; }
.dshu-pager { display: flex; align-items: center; justify-content: flex-end; gap: 12px;
  padding: 10px 16px 14px; font-size: 12.5px; color: var(--dshu-fg-dim);
  border-top: 1px solid var(--dshu-line); }
/* An open/selected toggle: a tinted outline instead of a filled brand block, which
   reads as a bright slab in dark themes. */
.dshu-btn-on { background: var(--dshu-surface-2); border: 1px solid var(--dshu-accent);
  color: var(--dshu-accent); }
/* Destructive action: outline until it is armed, filled while waiting for the
   second click, so it never looks like an ordinary button. */
.dshu-btn-danger-line { background: transparent; border: 1px solid var(--dshu-danger);
  color: var(--dshu-danger); }
.dshu-errors { border-color: var(--dshu-danger); }
.dshu-errors .dshu-card-head { color: var(--dshu-danger); }
.dshu-warn { border-color: var(--dshu-warn); }
.dshu-warn .dshu-card-head { color: var(--dshu-warn); }
.dshu-error { display: flex; gap: 11px; padding: 11px 16px; font-size: 13px;
  border-bottom: 1px solid var(--dshu-line); }
.dshu-error:last-child { border-bottom: 0; }
.dshu-error-mark { margin-top: 6px; width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0;
  background: var(--dshu-danger); }
.dshu-error-mark-warn { background: var(--dshu-warn); }
.dshu-error-body { min-width: 0; flex: 1; }
.dshu-error-line { display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; }
.dshu-error-stage { font-weight: 600; color: var(--dshu-danger); }
.dshu-error-stage-warn { color: var(--dshu-warn); }
.dshu-error-target { min-width: 0; overflow-wrap: anywhere;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.dshu-error-message { margin-top: 3px; color: var(--dshu-fg); word-break: break-word; }
.dshu-error-hint { margin-top: 5px; font-size: 12px; color: var(--dshu-fg-dim); }
.dshu-error-side { flex-shrink: 0; align-self: flex-start; }
.dshu-detail { margin-top: 7px; }
.dshu-detail summary { cursor: pointer; font-size: 12px; color: var(--dshu-fg-dim); }
.dshu-error-detail { margin: 6px 0 0; padding: 9px 11px; max-height: 200px; overflow: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px;
  white-space: pre-wrap; word-break: break-word; color: var(--dshu-fg-dim);
  background: var(--dshu-surface-2); border-radius: 7px; }
.dshu-detail-note { margin-top: 4px; font-size: 11.5px; color: var(--dshu-fg-dim); }
.dshu-hint { margin-top: 14px; font-size: 13px; color: var(--dshu-fg-dim);
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dshu-hint-strong { color: var(--dshu-accent); }
.dshu-offline { border-color: var(--dshu-warn); }
.dshu-offline .dshu-card-head { color: var(--dshu-warn); }
.dshu-offline-body { padding: 11px 16px; display: flex; gap: 12px; align-items: center;
  justify-content: space-between; flex-wrap: wrap; }
.dshu-offline-reason { min-width: 0; overflow-wrap: anywhere;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px;
  color: var(--dshu-fg-dim); }
.dshu-source { display: flex; justify-content: space-between; gap: 14px; padding: 11px 16px;
  font-size: 13px; border-bottom: 1px solid var(--dshu-line); }
.dshu-source:last-child { border-bottom: 0; }
.dshu-source-text { min-width: 0; }
.dshu-source-url { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px; color: var(--dshu-fg-dim); word-break: break-all; }
.dshu-empty { padding: 20px 16px; font-size: 13px; color: var(--dshu-fg-dim); }
.dshu-input { height: 30px; padding: 0 10px; border-radius: 8px;
  border: 1px solid var(--dshu-line); background: var(--dshu-surface-2);
  color: var(--dshu-fg); font-size: 12.5px; min-width: 260px; }
.dshu-input:focus-visible { outline: 2px solid var(--dshu-accent); outline-offset: 1px; }
.dshu-source-manage { display: flex; gap: 8px; align-items: center; flex-wrap: wrap;
  padding: 11px 16px; border-top: 1px solid var(--dshu-line); }
.dshu-source-manage-title { font-size: 12.5px; color: var(--dshu-fg-dim);
  margin-right: 4px; white-space: nowrap; }
/* Narrower panels keep the five columns, just tighter: the columns must stay on one
   line or the versions drift under the name and every row looks ragged. */
@media (max-width: 900px) {
  .dshu-row { grid-template-columns: 24px minmax(0, 1fr) 68px 68px 108px minmax(170px, 220px); gap: 8px; }
  .dshu-rowactions { gap: 5px; }
  .dshu-version { font-size: 11.5px; }
}
@media (max-width: 640px) {
  .dshu-row { grid-template-columns: 24px minmax(0,1fr) auto; row-gap: 6px; }
  .dshu-row-head { display: none; }
  .dshu-row > :nth-child(3), .dshu-row > :nth-child(4) { grid-row: 2; }
  .dshu-rowactions { grid-column: 1 / -1; justify-content: flex-start; }
}
@media (max-width: 640px) {
  .dshu-page { padding: 18px 14px 32px; }
  .dshu-head { flex-direction: column; align-items: stretch; gap: 12px; }
  .dshu-actions { justify-content: space-between; }
  .dshu-settings { grid-template-columns: minmax(0, 1fr); }
}
`;

    /**
     * Glyph shown in the left sidebar: a circular arrow drawn with a stroke ring
     * plus one solid arrowhead. The status dot is a fixed-size HTML span, because
     * the owner asks for 16–18 px and a dot drawn in the 36-unit viewBox would
     * shrink well under 3 px there.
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
        h(
          'svg',
          {
            viewBox: '0 0 36 36',
            width: size,
            height: size,
            'aria-hidden': true,
            focusable: 'false',
            style: { display: 'block' },
          },
          h('path', {
            d: 'M18 9.5A11 11 0 1 0 29 20.5',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 3.2,
            strokeLinecap: 'round',
          }),
          h('path', { d: 'M18.6 5.4L25.4 9.5L18.6 13.6Z', fill: 'currentColor' }),
        ),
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
                  disabled: !text(links.sourceText),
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
    function UpdaterPage() {
      const state = useStore();
      const started = React.useRef(false);
      /**
       * Pick the colour scheme from the theme itself: a light theme has dark body
       * text, a dark theme has light body text. Reading the resolved colour beats
       * trusting prefers-color-scheme, which the in-app theme does not have to follow.
       */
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
        const scheme = luminance > 0.5 ? 'light' : 'dark';
        if (page.dataset.scheme !== scheme) page.dataset.scheme = scheme;
      };
      const [sourceDraft, setSourceDraft] = React.useState('');
      /** URL whose diagnosis prompt was just copied, shown as a short confirmation. */
      const [sourceCopied, setSourceCopied] = React.useState('');

      const copySourcePrompt = async (row) => {
        try {
          await navigator.clipboard.writeText(buildSourcePrompt(row));
          setSourceCopied(text(row.url));
          setTimeout(() => setSourceCopied(''), 1800);
        } catch (error) {
          commit({ error: describe(error), errorSource: 'source' });
        }
      };

      React.useEffect(() => {
        if (started.current) return;
        started.current = true;
        // Opening the panel only reads the stored report: a full cycle queries the
        // whole registry and would stall the panel. The Host checks in the
        // background, and the button starts a cycle when the user wants one.
        // A fresh visit also starts from the initial view: no code left over from
        // last time, no expanded import box, first page of the list.
        commit({ syncCode: null, codeCopied: false, showImport: false, codeInput: '', page: 1 });
        // The theme can change at any time, so the scheme is re-read whenever the
        // panel mounts and after every report refresh (the effect below).
        requestAnimationFrame(probeScheme);
        void readStatus().then((report) => {
          // A hand-off to DeepSeek happens in another conversation: it can upgrade,
          // install a peer or remove a plugin behind this panel's back. Reading the
          // stored report alone would keep showing the state from before that work,
          // so a stale report triggers one silent re-check on open.
          const finished = Number(report?.finishedAt) || 0;
          const ageMinutes = (Date.now() - finished) / 60000;
          // `updated` is the previous run's transient verdict. After a page reload —
          // exactly what the reload banner asks for — it would keep the banner alive
          // and the rows marked "updated" until the user pressed Check by hand. One
          // silent cycle settles them to "current" on its own.
          const justUpdated = (report?.plugins ?? []).some((row) => text(row.status) === 'updated');
          if (!report || finished === 0 || ageMinutes > STALE_REPORT_MINUTES || justUpdated) {
            void runCheck();
          }
        });
        void refreshAccount();
      }, []);

      React.useEffect(() => {
        requestAnimationFrame(probeScheme);
      });

      const live = state.report;
      const liveRows = live ? (live.plugins ?? []).length || (live.errors ?? []).length : 0;
      // Keep the previous finished report on screen while a new run fills in.
      const display = liveRows ? live : state.settled ?? live;
      const syncRunning = Boolean(state.syncBusy) || Boolean(live && live.sync && live.sync.running);
      const upgradeAll = (live && live.upgradeAll) || null;
      const upgradeRunning = Boolean(state.upgradeBusy) || Boolean(upgradeAll && upgradeAll.running);
      const accountSync = (live && live.accountSync) || null;
      const accountRunning = Boolean(state.accountBusy) || Boolean(accountSync && accountSync.running);
      const running =
        Boolean(state.loading) ||
        Boolean(state.retryingSources) ||
        syncRunning ||
        accountRunning ||
        upgradeRunning ||
        Boolean(live && (live.running || live.retryingSources));

      // While the Host is mid-cycle, poll so rows fill in as they settle.
      React.useEffect(() => {
        if (!running) return undefined;
        const timer = setInterval(() => {
          void readStatus();
        }, 1_500);
        return () => clearInterval(timer);
      }, [running]);

      const errors = (display && display.errors) || [];
      // Suppressed rows stay in the report so restoring them is instant, but they
      // are not drawn and not counted while ignored.
      const visibleErrors = errors.filter((row) => !row.ignored);
      const errorRows = visibleErrors.filter((row) => text(row.severity) !== 'warning');
      const warningRows = visibleErrors.filter((row) => text(row.severity) === 'warning');
      const plugins = (display && display.plugins) || [];
      const profileDir = text(display && display.runtime && display.runtime.profileDir);
      // Only rows that can actually be installed count towards "upgrade all": a
      // release the Host already refused is not an upgrade waiting to happen.
      const upgradable = plugins.filter(
        (row) =>
          text(row.name) !== 'dsh-panel-updater' &&
          text(row.note) !== 'incompatible-host' &&
          text(row.to) &&
          text(row.to) !== text(row.from),
      );
      const sources = (display && display.sources) || [];
      const counts = { checked: 0, updated: 0, current: 0, unknown: 0 };
      for (const row of plugins) {
        counts.checked += 1;
        const status = shownStatus(row);
        if (status === 'updated') counts.updated += 1;
        else if (status === 'current') counts.current += 1;
        else if (status === 'unknown') counts.unknown += 1;
      }

      // Bulk selection: every row except the updater itself can be ticked, and the
      // header checkbox reflects whether all of them are.
      const selectedSet = new Set(state.selected ?? []);
      const selectable = plugins
        .filter((row) => text(row.category) !== 'self')
        .map((row) => text(row.name));
      const toggleSelect = (name, on) => {
        const next = new Set(selectedSet);
        if (on) next.add(name);
        else next.delete(name);
        commit({ selected: [...next] });
      };
      /** Uninstall one by one: the Host serialises package work, so this must await. */
      const uninstallSelected = async () => {
        const targets = selectable.filter((n) => selectedSet.has(n));
        if (targets.length === 0) return;
        commit({ actionBusy: 'uninstall-all' });
        try {
          for (const target of targets) {
            try {
              const body = await postJson(ACTION_URL, { name: target, action: 'uninstall' });
              commit({ report: body.report, lastAction: body.action });
            } catch (error) {
              commit({ error: describe(error), errorSource: 'action' });
              break;
            }
          }
          commit({ selected: [] });
        } finally {
          commit({ actionBusy: null });
        }
      };

      // Category groups, ordered by the selected sort mode.
      const sortMode = SORT_MODES.includes(text(state.sortMode)) ? state.sortMode : 'default';
      const groups = CATEGORY_ORDER.map((category) => ({
        category,
        rows: plugins
          .filter((row) => (text(row.category) || 'registry') === category)
          .sort(compareRows(sortMode)),
      })).filter((group) => group.rows.length > 0);

      // Paging runs over the flattened row list, then the page is regrouped, so a
      // category header can continue across a page boundary without losing rows.
      const pageSize = PAGE_SIZES.includes(Number(state.pageSize))
        ? Number(state.pageSize)
        : DEFAULT_PAGE_SIZE;
      const totalRows = groups.reduce((sum, group) => sum + group.rows.length, 0);
      const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
      const currentPage = Math.min(Math.max(1, Number(state.page) || 1), totalPages);
      const offset = (currentPage - 1) * pageSize;
      let cursor = 0;
      const pageGroups = groups
        .map((group) => ({
          ...group,
          rows: group.rows.filter(() => {
            const keep = cursor >= offset && cursor < offset + pageSize;
            cursor += 1;
            return keep;
          }),
        }))
        .filter((group) => group.rows.length > 0);

      const trigger = display && display.trigger ? `panel.triggers.${display.trigger}` : null;
      const triggerLabel = trigger ? translate(trigger) : '';
      const marketOff = Boolean(live && live.runtime && live.runtime.market === false);
      const emptyText = running ? translate('panel.loadingList') : translate('panel.empty');
      const settings = state.settings ?? (display && display.settings) ?? null;
      const actionText = describeAction(state.lastAction, text(state.lastAction && state.lastAction.name));

      const issueCard = (rows, tone) => {
        if (rows.length === 0) return null;
        const warning = tone === 'warning';
        return h(
          'div',
          {
            className: `dshu-card ${warning ? 'dshu-warn' : 'dshu-errors'}`,
            role: warning ? 'status' : 'alert',
          },
          h(
            'div',
            { className: 'dshu-card-head' },
            translate(warning ? 'panel.warnings' : 'panel.errors', { n: rows.length }),
            h(
              'button',
              {
                type: 'button',
                className: 'dshu-btn dshu-btn-sm',
                disabled: state.retryingSources || running,
                title: translate('panel.ignoreAllHint'),
                onClick: () => {
                  void runAck('ignore-all');
                },
              },
              translate('panel.ignoreAll'),
            ),
          ),
          rows.map((row, index) => {
            const detail = plainDiagnostic(row && row.detail);
            const truncated = detail.startsWith('…');
            const busy = state.retryingSources || running;
            return h(
              'div',
              { className: 'dshu-error', key: `${text(row.stage)}-${text(row.target)}-${index}` },
              h('span', {
                className: `dshu-error-mark${warning ? ' dshu-error-mark-warn' : ''}`,
                'aria-hidden': true,
              }),
              h(
                'div',
                { className: 'dshu-error-body' },
                h(
                  'div',
                  { className: 'dshu-error-line' },
                  h(
                    'span',
                    { className: `dshu-error-stage${warning ? ' dshu-error-stage-warn' : ''}` },
                    translate(`stage.${text(row.stage)}`) || text(row.stage),
                  ),
                  row.target ? h('span', { className: 'dshu-error-target' }, text(row.target)) : null,
                ),
                h('div', { className: 'dshu-error-message' }, text(row.message)),
                row.hint ? h('div', { className: 'dshu-error-hint' }, text(row.hint)) : null,
                detail
                  ? h(
                      'details',
                      { className: 'dshu-detail' },
                      h('summary', null, translate('panel.detail', { n: detail.length })),
                      h('pre', { className: 'dshu-error-detail' }, detail),
                      truncated
                        ? h(
                            'div',
                            { className: 'dshu-detail-note' },
                            translate('panel.detailTail', { n: detail.length }),
                          )
                        : null,
                    )
                  : null,
              ),
              h(
                'div',
                { className: 'dshu-error-side' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: `dshu-btn dshu-btn-sm ${warning ? 'dshu-btn-warn' : 'dshu-btn-primary'}`,
                    disabled: busy,
                    onClick: () => {
                      if (warning) void runSourceRetry();
                      else void runCheck();
                    },
                  },
                  state.retryingSources
                    ? translate('panel.retrying')
                    : warning
                      ? translate('panel.retrySource')
                      : translate('panel.retry'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dshu-btn dshu-btn-sm',
                    disabled: busy,
                    title: translate('panel.ignoreHint'),
                    onClick: () => {
                      const key = text(row.key) || `${text(row.stage)}:${text(row.target)}`;
                      void runAck('ignore', key);
                    },
                  },
                  translate('panel.ignore'),
                ),
              ),
            );
          }),
        );
      };

      /**
       * Sync code: one pasteable string that carries the plugin list, plus the
       * picker for a code pasted on this device. No account, drive, or file.
       */
      const renderCode = () => {
        const busy = state.codeBusy || running;
        const codePreview = state.preview && state.preview.source === 'code' ? state.preview : null;
        const items = codePreview && Array.isArray(codePreview.items) ? codePreview.items : [];
        const chosen = new Set(state.selected);
        return h(
          React.Fragment,
          null,
          h(
            'div',
            { className: 'dshu-code' },
            h('div', { className: 'dshu-account-line' }, translate('code.hint')),
            h(
              'div',
              { className: 'dshu-code-row' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshu-btn dshu-btn-upgrade dshu-btn-sm',
                  disabled: busy,
                  onClick: () => {
                    void generateSyncCode();
                  },
                },
                state.codeBusy ? translate('code.busy') : translate('code.generate'),
              ),
              state.syncCode
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dshu-btn dshu-btn-success dshu-btn-sm',
                      onClick: () => {
                        void copySyncCode();
                      },
                    },
                    translate('code.copy'),
                  )
                : null,
              state.syncCode
                ? h('span', { className: 'dshu-code-meta' }, `${state.syncCode.length} 字符`)
                : null,
              // Import lives on the same row as generate: the paste box only
              // appears once the user actually asks to import something.
              h(
                'button',
                {
                  type: 'button',
                  className: `dshu-btn dshu-btn-sm${state.showImport ? ' dshu-btn-on' : ''}`,
                  disabled: busy,
                  onClick: () => commit({ showImport: !state.showImport }),
                },
                state.showImport ? translate('code.importClose') : translate('code.import'),
              ),
            ),
            state.syncCode
              ? h(
                  'div',
                  { className: 'dshu-account-line' },
                  state.codeCopied
                    ? translate('code.copiedHint')
                    : translate('code.copyFailed'),
                )
              : null,
            // Only when the browser refused the clipboard: the code still has to
            // be readable somewhere, so the box comes back just for that case.
            state.syncCode && !state.codeCopied
              ? h('textarea', {
                  className: 'dshu-code-area',
                  readOnly: true,
                  value: state.syncCode,
                  onFocus: (event) => event.target.select(),
                })
              : null,
            state.showImport
              ? h(
                  React.Fragment,
                  null,
                  h('textarea', {
                    className: 'dshu-code-area',
                    placeholder: translate('code.placeholder'),
                    value: state.codeInput,
                    onChange: (event) => commit({ codeInput: event.target.value }),
                  }),
                  h(
                    'div',
                    { className: 'dshu-code-row' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dshu-btn dshu-btn-upgrade dshu-btn-sm',
                        disabled: busy || !state.codeInput.trim(),
                        onClick: () => {
                          void importSyncCode();
                        },
                      },
                      translate('code.importConfirm'),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dshu-btn dshu-btn-sm',
                        disabled: busy,
                        onClick: () => commit({ showImport: false, codeInput: '' }),
                      },
                      translate('account.cancel'),
                    ),
                  ),
                )
              : null,
            state.accountError
              ? h('div', { className: 'dshu-note-warn' }, state.accountError)
              : null,
          ),
          codePreview
            ? h(
                'div',
                null,
                h(
                  'div',
                  { className: 'dshu-picker-head' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dshu-btn dshu-btn-sm',
                      disabled: state.previewDismissed || state.accountBusy,
                      onClick: () => selectAllPreview(true),
                    },
                    translate('account.selectAll'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dshu-btn dshu-btn-sm',
                      disabled: state.previewDismissed || state.accountBusy,
                      onClick: () => selectAllPreview(false),
                    },
                    translate('account.clearAll'),
                  ),
                  h('span', null, translate('account.selected', { n: state.selected.length })),
                  state.previewDismissed
                    ? h('span', { className: 'dshu-pick-bad' }, translate('account.dismissed'))
                    : null,
                ),
                h(
                  'div',
                  { className: 'dshu-picker' },
                  sortPickerItems(items).map((item) => {
                    const checked = chosen.has(item.name);
                    const verdict = pickerState(item);
                    const kind = item.kind || specKind(item.spec);
                    return h(
                      'div',
                      { className: 'dshu-pick', key: text(item.name) },
                      h(
                        'label',
                        { className: 'dshu-pick-main' },
                        h('input', {
                          type: 'checkbox',
                          checked,
                          disabled:
                            state.previewDismissed || !item.compatible || item.installed || !item.portable,
                          onChange: () => toggleSelected(item.name),
                        }),
                        h(
                          'span',
                          { className: 'dshu-pick-name', title: text(item.displaySpec || item.spec) },
                          text(item.name),
                        ),
                        h('span', { className: 'dshu-pick-version' }, text(item.version) || '—'),
                      ),
                      h(
                        'span',
                        { className: `dshu-pick-state ${verdict.tone}` },
                        item.compatible
                          ? verdict.label
                          : `${verdict.label} · ${text(item.compatReason)}`,
                      ),
                      kind !== 'registry' || (item.displaySpec && item.displaySpec !== item.spec)
                        ? h(
                            'span',
                            {
                              className: 'dshu-pick-source',
                              title: text(item.displaySpec || item.spec),
                            },
                            shorten(item.displaySpec || item.spec),
                          )
                        : null,
                      kind !== 'registry'
                        ? h(
                            'button',
                            {
                              type: 'button',
                              className: 'dshu-btn dshu-btn-sm',
                              title: translate('pick.agentHint'),
                              onClick: () => {
                                const prompt = buildInstallPrompt(item, profileDir);
                                const copy = navigator.clipboard && navigator.clipboard.writeText
                                  ? navigator.clipboard.writeText(prompt)
                                  : Promise.reject(new Error('no clipboard'));
                                Promise.resolve(copy).catch(() => {});
                              },
                            },
                            translate('pick.agent'),
                          )
                        : null,
                    );
                  }),
                ),
                h(
                  'div',
                  { className: 'dshu-picker-actions' },
                  state.previewDismissed
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dshu-btn dshu-btn-upgrade',
                          onClick: () => {
                            void importSyncCode();
                          },
                        },
                        translate('account.reopen'),
                      )
                    : h(
                        'button',
                        {
                          type: 'button',
                          className: 'dshu-btn',
                          // Cancel closes the picker entirely: the card must collapse
                          // back to its normal size instead of staying expanded.
                          onClick: () =>
                            commit({
                              preview: null,
                              previewDismissed: false,
                              selected: [],
                              codeDoc: null,
                              accountError: null,
                            }),
                        },
                        translate('account.cancel'),
                      ),
                  state.previewDismissed
                    ? null
                    : h(
                        'button',
                        {
                          type: 'button',
                          className: 'dshu-btn dshu-btn-upgrade',
                          disabled: state.accountBusy || state.selected.length === 0,
                          onClick: () => {
                            void applySelected();
                          },
                        },
                        translate('account.confirm', { n: state.selected.length }),
                      ),
                ),
              )
            : null,
        );
      };

      /**
       * Account sync: this is not a cloud service. DSH stores no configuration
       * server-side, so the snapshot lives in the DSH home directory; the card
       * says so, and a synced folder (OneDrive & co.) is what makes devices share
       * it. The picker is what protects a phone from desktop-only plugins.
       */
      const renderAccount = () => {
        const info = state.account;
        const preview = state.preview;
        const items = (preview && preview.items) || [];
        const chosen = new Set(state.selected);
        const deviceLabel = translate(`account.device.${DEVICE}`);
        const syncItems = (accountSync && accountSync.items) || [];
        const accountLine = !info || !info.account || !info.account.available
          ? translate('account.unavailable')
          : info.account.signedIn
            ? translate('account.signedIn', {
                id: text(info.account.userId) || text(info.account.deviceId) || '—',
              })
            : translate('account.signedOut');

        return h(
          React.Fragment,
          null,
          h(
            'div',
            { className: 'dshu-account' },
            h('div', { className: 'dshu-account-line' }, accountLine),
            h(
              'div',
              { className: 'dshu-account-line' },
              translate('account.device', { device: deviceLabel }),
            ),
            h(
              'div',
              { className: 'dshu-account-line' },
              info && info.snapshot && info.snapshot.exists
                ? translate('account.snapshot', {
                    time: formatClock(info.snapshot.savedAt),
                    n: info.snapshot.count,
                  })
                : translate('account.noSnapshot'),
            ),
            info && info.root
              ? h(
                  'div',
                  { className: 'dshu-source-url' },
                  translate('account.path', { path: text(info.root) }),
                )
              : null,
            info && info.syncedFolder
              ? h(
                  'div',
                  { className: 'dshu-account-line dshu-pick-good' },
                  translate('account.syncedBy', { name: text(info.syncedFolder) }),
                )
              : info
                ? h(
                    'div',
                    { className: 'dshu-account-line dshu-pick-bad' },
                    translate('account.notSynced'),
                  )
                : null,
            h('div', { className: 'dshu-account-line' }, translate('account.noCloud')),
            h(
              'div',
              { className: 'dshu-sync-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshu-btn dshu-btn-success dshu-btn-sm',
                  disabled: state.accountBusy || accountRunning,
                  onClick: () => {
                    void saveAccount();
                  },
                },
                translate('account.save'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshu-btn dshu-btn-upgrade dshu-btn-sm',
                  disabled: state.accountBusy || accountRunning,
                  onClick: () => {
                    void openAccountPreview();
                  },
                },
                translate('account.pull'),
              ),
              state.savedInfo
                ? h(
                    'span',
                    { className: 'dshu-account-line dshu-pick-good' },
                    translate('account.saved', { n: state.savedInfo.count }),
                  )
                : null,
            ),
            state.accountError
              ? h(
                  'div',
                  { className: 'dshu-note-warn' },
                  translate('account.loadFailed', { reason: state.accountError }),
                )
              : null,
            accountSync && accountSync.running
              ? h(
                  'div',
                  { className: 'dshu-account-line' },
                  translate('account.installing', {
                    done: syncItems.length,
                    total: accountSync.total ?? syncItems.length,
                  }),
                )
              : null,
            accountSync && !accountSync.running && syncItems.length > 0
              ? h(
                  'div',
                  null,
                  h('div', { className: 'dshu-account-line' }, translate('account.result')),
                  h(
                    'ul',
                    { className: 'dshu-sync-list' },
                    syncItems.map((item, index) =>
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
            accountSync && accountSync.error
              ? h(
                  'div',
                  { className: 'dshu-note-warn' },
                  translate('account.applyFailed', { reason: accountSync.error }),
                )
              : null,
          ),
          preview && preview.source !== 'code'
            ? h(
                'div',
                null,
                h(
                  'div',
                  { className: 'dshu-picker-head' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dshu-btn dshu-btn-sm',
                      disabled: state.previewDismissed || accountRunning,
                      onClick: () => selectAllPreview(true),
                    },
                    translate('account.selectAll'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dshu-btn dshu-btn-sm',
                      disabled: state.previewDismissed || accountRunning,
                      onClick: () => selectAllPreview(false),
                    },
                    translate('account.clearAll'),
                  ),
                  h('span', null, translate('account.selected', { n: state.selected.length })),
                  state.previewDismissed
                    ? h('span', { className: 'dshu-pick-bad' }, translate('account.dismissed'))
                    : null,
                ),
                h(
                  'div',
                  { className: 'dshu-picker' },
                  sortPickerItems(items).map((item) => {
                    const checked = chosen.has(item.name);
                    const verdict = pickerState(item);
                    const kind = item.kind || specKind(item.spec);
                    return h(
                      'div',
                      { className: 'dshu-pick', key: text(item.name) },
                      h(
                        'label',
                        { className: 'dshu-pick-main' },
                        h('input', {
                          type: 'checkbox',
                          checked,
                          disabled:
                            state.previewDismissed || !item.compatible || item.installed || !item.portable,
                          onChange: () => toggleSelected(item.name),
                        }),
                        h(
                          'span',
                          { className: 'dshu-pick-name', title: text(item.displaySpec || item.spec) },
                          text(item.name),
                        ),
                        h('span', { className: 'dshu-pick-version' }, text(item.version) || '—'),
                      ),
                      h(
                        'span',
                        { className: `dshu-pick-state ${verdict.tone}` },
                        item.compatible
                          ? verdict.label
                          : `${verdict.label} · ${text(item.compatReason)}`,
                      ),
                      kind !== 'registry' || (item.displaySpec && item.displaySpec !== item.spec)
                        ? h(
                            'span',
                            {
                              className: 'dshu-pick-source',
                              title: text(item.displaySpec || item.spec),
                            },
                            shorten(item.displaySpec || item.spec),
                          )
                        : null,
                      kind !== 'registry'
                        ? h(
                            'button',
                            {
                              type: 'button',
                              className: 'dshu-btn dshu-btn-sm',
                              title: translate('pick.agentHint'),
                              onClick: () => {
                                const prompt = buildInstallPrompt(item, profileDir);
                                const copy = navigator.clipboard && navigator.clipboard.writeText
                                  ? navigator.clipboard.writeText(prompt)
                                  : Promise.reject(new Error('no clipboard'));
                                Promise.resolve(copy).catch(() => {});
                              },
                            },
                            translate('pick.agent'),
                          )
                        : null,
                    );
                  }),
                ),
                h(
                  'div',
                  { className: 'dshu-picker-actions' },
                  state.previewDismissed
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dshu-btn dshu-btn-upgrade',
                          onClick: () => {
                            void openAccountPreview();
                          },
                        },
                        translate('account.reopen'),
                      )
                    : h(
                        'button',
                        {
                          type: 'button',
                          className: 'dshu-btn',
                          // Cancel closes the picker entirely: the card must collapse
                          // back to its normal size instead of staying expanded.
                          onClick: () =>
                            commit({
                              preview: null,
                              previewDismissed: false,
                              selected: [],
                              codeDoc: null,
                              accountError: null,
                            }),
                        },
                        translate('account.cancel'),
                      ),
                  state.previewDismissed
                    ? null
                    : h(
                        'button',
                        {
                          type: 'button',
                          className: 'dshu-btn dshu-btn-upgrade',
                          disabled: state.accountBusy || accountRunning || state.selected.length === 0,
                          onClick: () => {
                            void applySelected();
                          },
                        },
                        translate('account.confirm', { n: state.selected.length }),
                      ),
                ),
              )
            : null,
        );
      };

      /** One card with two modes behind a tab switch, so the panel stays short. */
      const renderSync = () => {
        const tab = state.syncTab === 'account' ? 'account' : 'code';
        return h(
          'div',
          { className: 'dshu-card' },
          h(
            'div',
            { className: 'dshu-card-head' },
            h('span', null, translate('sync.title')),
            h(
              'div',
              { className: 'dshu-tabs', role: 'tablist' },
              h(
                'button',
                {
                  type: 'button',
                  role: 'tab',
                  'aria-selected': tab === 'code',
                  className: `dshu-tab${tab === 'code' ? ' dshu-tab-on' : ''}`,
                  onClick: () => commit({ syncTab: 'code' }),
                },
                translate('sync.tab.code'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  role: 'tab',
                  'aria-selected': tab === 'account',
                  className: `dshu-tab${tab === 'account' ? ' dshu-tab-on' : ''}`,
                  onClick: () => commit({ syncTab: 'account' }),
                },
                translate('sync.tab.account'),
              ),
            ),
          ),
          tab === 'code' ? renderCode() : renderAccount(),
        );
      };

      return h(
        'div',
        { className: 'dshu-page' },
        h('style', null, CSS),
        h(
          'div',
          { className: 'dshu-head' },
          h(
            'div',
            null,
            h('div', { className: 'dshu-title' }, translate('panel.title')),
            h('div', { className: 'dshu-sub' }, translate('panel.subtitle')),
          ),
          h(
            'div',
            { className: 'dshu-actions' },
            h(
              'span',
              {
                className: 'dshu-time',
                title:
                  display && display.finishedAt
                    ? new Date(display.finishedAt).toLocaleString()
                    : undefined,
              },
              [
                translate('panel.lastCheck'),
                formatWhen(display && display.finishedAt),
                triggerLabel && triggerLabel !== trigger ? `· ${triggerLabel}` : '',
              ]
                .filter(Boolean)
                .join(' '),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dshu-btn dshu-btn-primary',
                disabled: running,
                onClick: () => {
                  void runCheck();
                },
              },
              running ? translate('panel.checking') : translate('panel.check'),
            ),
          ),
        ),

        display
          ? h(
              'div',
              { className: 'dshu-counts' },
              translate('panel.counts', {
                checked: counts.checked,
                updated: counts.updated,
                current: counts.current,
                unknown: counts.unknown,
                failed: errorRows.length,
              }),
            )
          : null,

        running ? h('div', { className: 'dshu-hint' }, translate('panel.running')) : null,
        actionText ? h('div', { className: 'dshu-hint dshu-hint-strong' }, actionText) : null,
        state.openError ? h('div', { className: 'dshu-hint dshu-sync-bad' }, state.openError) : null,

        state.error
          ? h(
              'div',
              { className: 'dshu-card dshu-offline', role: 'alert' },
              h('div', { className: 'dshu-card-head' }, translate('panel.offline')),
              h(
                'div',
                { className: 'dshu-offline-body' },
                h(
                  'span',
                  { className: 'dshu-offline-reason' },
                  translate('panel.offlineDetail', { reason: state.error }),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dshu-btn',
                    onClick: () => {
                      void readStatus();
                    },
                  },
                  translate('panel.retry'),
                ),
              ),
            )
          : null,

        issueCard(errorRows, 'error'),
        issueCard(warningRows, 'warning'),
        (display && Array.isArray(display.ignored) ? display.ignored : []).length > 0
          ? h(
              'div',
              { className: 'dshu-hint' },
              translate('panel.ignoredCount', {
                n: (display.ignored ?? []).length,
              }),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshu-btn dshu-btn-sm',
                  onClick: () => {
                    void runAck('clear');
                  },
                },
                translate('panel.restoreIgnored'),
              ),
            )
          : null,

        counts.updated > 0
          ? h(
              'div',
              { className: 'dshu-hint dshu-hint-strong' },
              translate('panel.refreshHint'),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshu-btn dshu-btn-sm',
                  onClick: () => {
                    window.location.reload();
                  },
                },
                translate('panel.refresh'),
              ),
            )
          : null,

        h(SettingsCard, { settings, saving: state.settingsSaving }),

        renderSync(),
        h(
          'div',
          { className: 'dshu-card' },
          h(
            'div',
            { className: 'dshu-card-head' },
            h('span', null, translate('panel.plugins')),
            h(
              'div',
              { className: 'dshu-head-right' },
              h(
                'label',
                { className: 'dshu-headselect' },
                h('span', null, translate('panel.sort')),
                h(
                  'select',
                  {
                    value: sortMode,
                    onChange: (event) => commit({ sortMode: event.target.value }),
                  },
                  SORT_MODES.map((mode) =>
                    h(
                      'option',
                      { value: mode, key: mode },
                      translate(`panel.sort.${mode}`),
                    ),
                  ),
                ),
              ),
              h(
                'label',
                { className: 'dshu-headselect', title: translate('panel.pageSizeTitle') },
                h('span', null, translate('panel.pageSize')),
                h(
                  'select',
                  {
                    value: String(pageSize),
                    onChange: (event) => commit({ pageSize: Number(event.target.value), page: 1 }),
                  },
                  PAGE_SIZES.map((size) =>
                    h(
                      'option',
                      { value: String(size), key: size },
                      translate('panel.pageSizeN', { n: size }),
                    ),
                  ),
                ),
              ),
              selectedSet.size > 0
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dshu-btn dshu-btn-danger dshu-btn-sm',
                      disabled: Boolean(state.actionBusy) || running,
                      title: translate('panel.uninstallSelectedHint'),
                      onClick: () => {
                        void uninstallSelected();
                      },
                    },
                    state.actionBusy === 'uninstall-all'
                      ? translate('panel.uninstalling')
                      : translate('panel.uninstallSelected', { n: selectedSet.size }),
                  )
                : null,
              h(
              'button',
              {
                type: 'button',
                className: 'dshu-btn dshu-btn-upgrade dshu-btn-sm',
                disabled: upgradable.length === 0 || running,
                title:
                  upgradable.length === 0 ? translate('upgradeAllNone') : translate('upgradeAll'),
                onClick: () => {
                  void runUpgradeAll();
                },
              },
              upgradeRunning && upgradeAll
                ? translate('upgradeAllRunning', {
                    done: (upgradeAll.items ?? []).length,
                    total: upgradeAll.total ?? upgradable.length,
                  })
                : upgradable.length === 0
                  ? translate('upgradeAll')
                  : translate('upgradeAllWithCount', { n: upgradable.length }),
            ),
            ),
          ),
          upgradeAll && !upgradeAll.running && (upgradeAll.items ?? []).length > 0
            ? h(
                'div',
                { className: 'dshu-empty', style: { padding: '8px 16px' } },
                translate('upgradeAllDone', {
                  ok: (upgradeAll.items ?? []).filter((item) => item.status === 'updated').length,
                  failed: (upgradeAll.items ?? []).filter((item) => item.status === 'failed').length,
                }),
              )
            : null,
          plugins.length === 0
            ? h('div', { className: 'dshu-empty' }, emptyText)
            : h(
                React.Fragment,
                null,
                h(
                  'div',
                  { className: 'dshu-row dshu-row-head' },
                  h(
                    'span',
                    { className: 'dshu-pick' },
                    // This box switches bulk mode on (selecting everything) and off
                    // (hiding every row box again).
                    h('input', {
                      type: 'checkbox',
                      checked: Boolean(state.pickMode),
                      title: translate('panel.selectAll'),
                      onChange: (event) => {
                        const on = event.target.checked;
                        commit({ pickMode: on, selected: on ? selectable : [] });
                      },
                    }),
                  ),
                  h('span', null, translate('panel.col.name')),
                  h('span', null, translate('panel.col.current')),
                  h('span', null, translate('panel.col.latest')),
                  h('span', null, translate('panel.col.status')),
                  h('span', { style: { textAlign: 'right' } }, translate('panel.col.actions')),
                ),
                pageGroups.map((group) =>
                  h(
                    React.Fragment,
                    { key: group.category },
                    h(
                      'div',
                      { className: 'dshu-grouphead' },
                      h('span', null, translate(`panel.category.${group.category}`)),
                      h(
                        'span',
                        { className: 'dshu-groupcount' },
                        `(${group.rows.length}) · ${translate(`panel.categoryHint.${group.category}`)}`,
                      ),
                    ),
                    group.rows.map((row) =>
                      h(PluginRow, {
                        key: text(row.name),
                        row,
                        busyKey: state.actionBusy,
                        running,
                        profileDir: text(display && display.runtime && display.runtime.profileDir),
                        selected: selectedSet.has(text(row.name)),
                        onSelect: toggleSelect,
                        pickMode: Boolean(state.pickMode),
                      }),
                    ),
                  ),
                ),
                totalPages > 1
                  ? h(
                      'div',
                      { className: 'dshu-pager' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dshu-btn dshu-btn-sm',
                          disabled: currentPage <= 1,
                          onClick: () => commit({ page: currentPage - 1 }),
                        },
                        translate('panel.prevPage'),
                      ),
                      h(
                        'span',
                        null,
                        translate('panel.pageOf', { i: currentPage, n: totalPages }),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dshu-btn dshu-btn-sm',
                          disabled: currentPage >= totalPages,
                          onClick: () => commit({ page: currentPage + 1 }),
                        },
                        translate('panel.nextPage'),
                      ),
                    )
                  : null,
              ),
        ),

        h(
          'div',
          { className: 'dshu-card' },
          h('div', { className: 'dshu-card-head' }, translate('panel.sources')),
          marketOff
            ? h('div', { className: 'dshu-empty' }, translate('panel.sourceNoService'))
            : sources.length === 0
              ? h('div', { className: 'dshu-empty' }, emptyText)
              : sources.map((row, index) =>
                  h(
                    'div',
                    { className: 'dshu-source', key: `${text(row.url)}-${index}` },
                    h(
                      'div',
                      { className: 'dshu-source-text' },
                      h('div', { className: 'dshu-source-url' }, localized(row.title) || text(row.url)),
                      localized(row.title) ? h('div', { className: 'dshu-source-url' }, text(row.url)) : null,
                      row.stale
                        ? h(
                            'div',
                            { className: 'dshu-source-url dshu-flag-warn' },
                            translate('sources.stale', { time: formatClock(row.fetchedAt) }),
                          )
                        : row.reachable
                          ? h(
                              'div',
                              { className: 'dshu-source-url' },
                              translate('sources.fetchedAt', { time: formatClock(row.fetchedAt) }),
                            )
                          : null,
                    ),
                    h(
                      'div',
                      { className: 'dshu-chip' },
                      h('span', {
                        className: `dshu-dot dshu-dot-${row.reachable ? (row.stale ? 'skipped' : 'current') : 'failed'}`,
                      }),
                      h(
                        'span',
                        null,
                        row.reachable
                          ? `${translate('panel.sourceReachable')} · ${translate('panel.sourceEntries', {
                              n: row.entries ?? 0,
                            })}`
                          : translate('panel.sourceFailed'),
                      ),
                      !row.reachable || row.stale
                        ? h(
                            'button',
                            {
                              type: 'button',
                              className: 'dshu-btn dshu-btn-warn dshu-btn-sm',
                              disabled: state.retryingSources || running,
                              onClick: () => {
                                void runSourceRetry();
                              },
                            },
                            state.retryingSources
                              ? translate('panel.retrying')
                              : translate('panel.retrySource'),
                          )
                        : null,
                      // A source that cannot be read is exactly the case a user cannot
                      // fix alone: offer the diagnosis as a prompt instead of a retry loop.
                      !row.reachable || row.stale
                        ? h(
                            'button',
                            {
                              type: 'button',
                              className: 'dshu-btn dshu-btn-sm',
                              title: translate('panel.sourceAgentHint'),
                              onClick: () => {
                                void copySourcePrompt(row);
                              },
                            },
                            sourceCopied === text(row.url)
                              ? translate('panel.sourceAgentCopied')
                              : translate('panel.sourceAgent'),
                          )
                        : null,
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dshu-btn dshu-btn-sm',
                          disabled: state.sourceBusy || running,
                          onClick: async () => {
                            if (await runSourceManage('remove', text(row.url))) return;
                          },
                        },
                        translate('sources.remove'),
                      ),
                    ),
                  ),
                ),
          marketOff
            ? null
            : h(
                'div',
                { className: 'dshu-source-manage' },
                h('span', { className: 'dshu-source-manage-title' }, translate('sources.manage')),
                h('input', {
                  className: 'dshu-input',
                  type: 'url',
                  placeholder: translate('sources.placeholder'),
                  value: sourceDraft,
                  onChange: (event) => setSourceDraft(event.target.value),
                }),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dshu-btn dshu-btn-sm',
                    disabled: state.sourceBusy || !sourceDraft.trim(),
                    onClick: async () => {
                      if (await runSourceManage('add', sourceDraft.trim())) setSourceDraft('');
                    },
                  },
                  translate('sources.add'),
                ),
                state.sourceError
                  ? h(
                      'span',
                      { className: 'dshu-source-url dshu-flag-bad' },
                      translate('sources.error', { reason: state.sourceError }),
                    )
                  : null,
              ),
        ),

        h(
          'div',
          { className: 'dshu-footer' },
          translate('footer', {
            version: text(display && display.runtime && display.runtime.version) || '1.0.0',
          }),
        ),
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // Localized text: the locale service when it answers, the built-in copy otherwise.
        ctx.effect(() => {
          const disposers = [];
          const locale = ctx.get('locale');
          if (locale) {
            try {
              const snapshot = locale.getSnapshot?.() ?? locale.getLocale?.();
              const id = snapshot?.id ?? snapshot?.locale;
              if (typeof id === 'string' && id.toLowerCase().startsWith('en')) activeLocale = 'en';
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

