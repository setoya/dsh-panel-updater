    /** Build the instruction a fresh DeepSeek chat needs to finish the job. */
    const buildAgentPrompt = (row, profileDir) => {
      const name = text(row.name);
      const missing = Array.isArray(row.deps?.missing) ? row.deps.missing : [];
      const optionalMissing = Array.isArray(row.deps?.optionalMissing) ? row.deps.optionalMissing : [];
      const installed = text(row.from);
      const target = text(row.to);
      const canUpgrade = Boolean(target) && target !== installed;
      const failed = row.runtime?.failed ?? 0;
      const cd = profileDir ? `cd ${shellQuote(profileDir)}` : 'cd <DSH profile 目录>';
      const lines = [`请在这台机器上处理 DSH 插件「${name}」的问题，并确认结果。`];
      lines.push(
        `- 这里写的版本是生成这段文字时的快照（当前 ${installed || '未知'}${canUpgrade ? `，可升级到 ${target}` : ''}），执行前请先核对插件当前的实际版本。`,
        '- 只处理这一个插件：不要运行更新器的「检查」（那会顺带升级其它插件），也不要改动其它插件的版本。',
      );
      if (canUpgrade) {
        lines.push(
          `- 请在 profile 目录执行：`,
          `  ${cd}`,
          `  pnpm add ${shellQuote(`${name}@${target}`)}`,
          '- 如果这是 npm 别名安装，请按包的原始名称升级。',
        );
      }
      if (missing.length > 0) {
        lines.push(
          `- 缺少必需依赖：${missing.join(', ')}。`,
          `- 安装方法：`,
          `  ${cd}`,
          `  pnpm add ${missing.map((entry) => shellQuote(entry)).join(' ')}`,
        );
      }
      if (optionalMissing.length > 0) {
        lines.push(
          `- 可选依赖未安装：${optionalMissing.join(', ')}（只影响对应的附加功能）。`,
          '- 如果需要启用这些附加功能，请安装：',
          `  ${cd}`,
          `  pnpm add ${optionalMissing.map((entry) => shellQuote(entry)).join(' ')}`,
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
      const quotedUrl = shellQuote(url);
      const reason = text(row.error) || (row.stale ? 'read failed; last good data is stale' : 'unreachable');
      return [
        `请排查一台机器上 DSH 插件源为什么不可用，并给出结论。`,
        ``,
        `- 源地址：${url}`,
        `- 更新器记录的失败原因：${reason}`,
        ``,
        `请依次确认：`,
        `1. 网络是否可达：curl -sS -m 10 -I ${quotedUrl} | head -n 1`,
        `2. 返回的是不是 JSON 索引：curl -sS -m 10 ${quotedUrl} | head -c 300`,
        `3. 是否需要 Referer / User-Agent / 鉴权，或地址已改路径`,
        `4. 如果确认该源已废弃，建议我在更新器里移除它`,
        ``,
        `完成后告诉我：根因、可执行的修复办法、以及你实际执行的命令与输出。`,
      ].join('\n');
    };

    /** Upgrade every row that has a known newer version, one after another. */
    const runUpgradeAll = async () => {
      if (store.upgradeBusy) {
        return { ok: false, busy: true, status: 'busy', error: '批量升级已在进行中。' };
      }
      const ticket = beginReportRequest();
      commit({ upgradeBusy: true });
      try {
        const body = await postJson(UPGRADE_ALL_URL);
        if (!body.report || typeof body.report !== 'object') {
          throw new Error('服务器没有返回批量升级的起始状态；结果未确认，请稍后刷新查看。');
        }
        commit({ request: ticket, report: body.report });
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
          const message = '批量升级仍在后台进行，完成后会自动刷新页面。';
          return { ok: false, pending: true, status: 'running', text: message };
        }
        const operation = latest && latest.upgradeAll && typeof latest.upgradeAll === 'object'
          ? latest.upgradeAll
          : null;
        if (!operation) {
          const message = '服务器没有返回批量升级结果；无法确认是否完成，请稍后刷新查看。';
          const outcome = { ok: false, action: 'upgrade-all', name: '', status: 'invalid-result', error: message };
          commit({ lastAction: { ...outcome, at: Date.now() }, error: message, errorSource: 'action' });
          return outcome;
        }
        const items = Array.isArray(operation.items) ? operation.items : [];
        const declaredTotal = Number(operation.total);
        const total = Number.isFinite(declaredTotal) && declaredTotal > 0 ? declaredTotal : items.length;
        if (typeof operation.error === 'string' && operation.error) {
          const outcome = {
            ok: false, action: 'upgrade-all', name: '', status: 'failed',
            error: `批量升级未完成：${operation.error}`, items,
          };
          commit({ lastAction: { ...outcome, at: Date.now() }, error: outcome.error, errorSource: 'action' });
          return outcome;
        }
        if (total > 0 && items.length === 0) {
          const message = `批量升级报告不完整（计划 ${total} 项，但没有任何结果）；未确认成功。`;
          const outcome = { ok: false, action: 'upgrade-all', name: '', status: 'invalid-result', error: message, items };
          commit({ lastAction: { ...outcome, at: Date.now() }, error: message, errorSource: 'action' });
          return outcome;
        }
        const counts = { updated: 0, current: 0, failed: 0, skipped: 0, unknown: 0 };
        for (const item of items) {
          const status = text(item && item.status);
          if (Object.prototype.hasOwnProperty.call(counts, status)) counts[status] += 1;
          else counts.unknown += 1;
        }
        const failedDetails = items
          .filter((item) => item && (item.status === 'failed' || item.status === 'skipped'))
          .slice(0, 2)
          .map((item) => `${text(item.name)}：${text(item.reason) || (item.status === 'skipped' ? '已跳过' : '失败')}`)
          .join('；');
        const cancelled = Boolean(operation.cancelled);
        const parts = [`已更新 ${counts.updated} 个`];
        if (counts.current) parts.push(`${counts.current} 个已是最新`);
        if (counts.failed) parts.push(`${counts.failed} 个失败`);
        if (counts.skipped) parts.push(`${counts.skipped} 个跳过`);
        if (counts.unknown) parts.push(`${counts.unknown} 个状态未知`);
        if (cancelled) parts.push('后续项目已取消');
        const ok = total === 0
          ? false
          : !cancelled && counts.failed === 0 && counts.skipped === 0 && counts.unknown === 0
            && (counts.updated > 0 || counts.current > 0);
        const prefix = total === 0
          ? '没有可升级的插件'
          : cancelled || counts.failed || counts.unknown
            ? '批量升级未全部完成'
            : counts.skipped
              ? '批量升级部分跳过'
              : '批量升级完成';
        const message = `${prefix}：${parts.join('，')}${failedDetails ? `（${failedDetails}）` : ''}`;
        const outcome = {
          ok,
          pending: false,
          partial: !ok && (counts.updated > 0 || counts.current > 0),
          action: 'upgrade-all',
          name: '',
          status: total === 0 ? 'noop' : ok ? 'updated' : 'partial',
          items,
          counts,
          cancelled,
          count: counts.updated,
          text: message,
          ...(ok ? {} : { error: message }),
        };
        commit({
          lastAction: { ...outcome, at: Date.now() },
          ...(ok ? (store.errorSource === 'action' ? { error: null, errorSource: null } : {})
            : { error: message, errorSource: 'action' }),
        });
        return outcome;
      } catch (error) {
        const message = describe(error);
        commit({ request: ticket, error: message, errorSource: 'action' });
        return { ok: false, status: 'request-failed', error: message };
      } finally {
        commit({ upgradeBusy: false });
      }
    };

    /**
     * Ask the Host to stop before its next plugin. The package operation which
     * already started is never killed; it finishes (or recovers) first.
     */
    const cancelUpgradeAll = async () => {
      if (store.upgradeCancelBusy) {
        return { ok: false, busy: true, status: 'busy', error: '正在发送停止请求，请稍候。' };
      }
      const ticket = beginReportRequest();
      commit({ upgradeCancelBusy: true });
      try {
        const body = await postJson(UPGRADE_ALL_CANCEL_URL);
        if (!body.report || typeof body.report !== 'object') {
          throw new Error('服务器没有返回批量升级状态；停止请求结果未确认。');
        }
        const batch = body.report.upgradeAll;
        const confirmed = body.cancelling === true
          || (batch && batch.running === false && (batch.cancelRequested || batch.cancelled));
        if (!confirmed) {
          throw new Error('服务器没有确认停止请求；批量升级可能仍在继续。');
        }
        commit({ request: ticket, report: body.report });
        return {
          ok: true,
          status: 'cancelling',
          text: '已请求停止后续批量升级；当前插件完成或恢复后停止。',
          report: body.report,
        };
      } catch (error) {
        const message = describe(error);
        commit({ request: ticket, error: message, errorSource: 'action' });
        return { ok: false, action: 'upgrade-all-cancel', name: '', status: 'failed', error: message };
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
        const parsed = await parseSyncCode(store.codeInput);
        const cleaned = sanitizeSyncDocument(parsed);
        const document = cleaned.document;
        if (!document) {
          throw new Error('同步码的格式或版本不受支持；没有导入任何内容。');
        }
        if (document.plugins.length === 0) {
          throw new Error('同步码里没有有效的插件条目；没有导入任何内容。');
        }
        const installed = new Set((store.report && store.report.plugins ? store.report.plugins : []).map((row) => text(row.name)));
        const items = (Array.isArray(document.plugins) ? document.plugins : []).map((plugin) => {
          const name = text(plugin.name);
          const original = text(plugin.spec);
          const remote = plugin.remote && text(plugin.remote.spec) ? plugin.remote : null;
          const displaySpec = remote ? text(remote.spec) : (original || name);
          const kind = remote
            ? text(remote.kind) || specKind(displaySpec)
            : specKind(original);
          const installSpec = portableInstallSpecFor(name, remote, original);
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
        const selected = previewSelection(items);
        const warnings = [];
        if (cleaned.invalidPlugins) warnings.push(`忽略了 ${cleaned.invalidPlugins} 个无效插件条目`);
        if (cleaned.duplicates) warnings.push(`忽略了 ${cleaned.duplicates} 个重复插件`);
        if (cleaned.invalidSettings.length) warnings.push(`无效设置未导入：${cleaned.invalidSettings.join('、')}`);
        if (cleaned.droppedSettings.length) warnings.push(`已过滤不可跨设备的设置字段：${cleaned.droppedSettings.join('、')}`);
        commit({
          pickMode: false,
          codeDoc: document,
          preview: { source: 'code', items },
          previewDismissed: false,
          previewSelected: selected,
          accountError: warnings.length ? warnings.join('；') : null,
        });
      } catch (error) {
        // Keep the previous preview and the user's selections: a typo in a new
        // code must not discard a picker the user was already reviewing.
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
        // Preserve any selection the user is working on; only the stale save
        // confirmation is invalid after a failed account read.
        commit({ accountError: describe(error), savedInfo: null });
      }
    };

    /** Write this machine's plugin list into the account snapshot. */
    const saveAccount = async () => {
      if (store.accountBusy || applyRunning(store.report)) {
        return { ok: false, busy: true, status: 'busy', error: '已有同步操作正在进行，请稍候。' };
      }
      commit({ accountBusy: true, accountError: null });
      try {
        const body = await postJson(ACCOUNT_SAVE_URL);
        if (typeof body.count !== 'number' || !Number.isFinite(body.count)) {
          throw new Error('服务器没有确认保存的插件数量；保存结果未确认。');
        }
        commit({ savedInfo: { count: body.count, at: body.savedAt } });
        await refreshAccount();
        const refreshFailed = Boolean(store.accountError);
        return refreshFailed
          ? {
              ok: true,
              warning: true,
              status: 'saved-refresh-failed',
              count: body.count,
              text: `已保存 ${body.count} 个插件，但账号状态刷新失败：${store.accountError}`,
            }
          : { ok: true, status: 'saved', count: body.count, text: `已保存 ${body.count} 个插件到账号。` };
      } catch (error) {
        const message = describe(error);
        commit({ accountError: message, savedInfo: null });
        return { ok: false, status: 'failed', error: message, text: message };
      } finally {
        commit({ accountBusy: false });
      }
    };

    /** Fetch the snapshot and open the picker for the current device. */
    const openAccountPreview = async () => {
      if (store.accountBusy || applyRunning(store.report)) {
        return { ok: false, busy: true, status: 'busy', error: '已有同步操作正在进行，请稍候。' };
      }
      commit({ accountBusy: true, accountError: null });
      try {
        const response = await fetchRead(`${ACCOUNT_PREVIEW_URL}?device=${DEVICE}`, {
          headers: { accept: 'application/json' },
        });
        const body = await readJson(response);
        if (!response.ok || !body?.ok) {
          throw new Error(text(body?.error) || (body ? `HTTP ${response.status}` : `服务器返回了无法解析的响应（HTTP ${response.status}）`));
        }
        if (!Array.isArray(body.items)) {
          throw new Error('服务器没有返回可预览的插件清单；快照内容未确认。');
        }
        const items = body.items.map((item) => {
          const printable = item && typeof item === 'object' ? item : {};
          return {
            ...printable,
            portable: printable.portable === true,
            installSpec: typeof printable.installSpec === 'string' ? printable.installSpec : '',
            compatible: printable.compatible !== false,
          };
        });
        // Preselect exactly what this device can install right now.
        const selected = previewSelection(items);
        commit({
          pickMode: false,
          preview: { ...body, source: 'account', items },
          previewDismissed: false,
          previewSelected: selected,
          accountError: items.length === 0 ? '这个账号快照里没有可显示的插件。' : null,
        });
        return items.length === 0
          ? { ok: false, status: 'empty', error: '这个账号快照里没有可显示的插件。', text: '这个账号快照里没有可显示的插件。' }
          : { ok: true, status: 'previewed', count: items.length, text: `已加载 ${items.length} 个账号插件。` };
      } catch (error) {
        // Keep the previous preview and selection so a failed refresh does not
        // destroy the user's choices.
        const message = describe(error);
        commit({ accountError: message });
        return { ok: false, status: 'failed', error: message, text: message };
      } finally {
        commit({ accountBusy: false });
      }
    };

    /** Toggle one plugin in the picker. */
    const toggleSelected = (name) => {
      const items = (store.preview && store.preview.items) || [];
      const item = items.find((candidate) => text(candidate.name) === text(name));
      if (!previewSelectable(item)) return;
      const current = new Set(store.previewSelected || []);
      if (current.has(name)) current.delete(name);
      else current.add(name);
      commit({ previewSelected: Array.from(current) });
    };

    /** Select every installable item, or none. */
    const selectAllPreview = (on) => {
      const items = (store.preview && store.preview.items) || [];
      commit({
        previewSelected: on ? previewSelection(items) : [],
      });
    };

    const summarizeApply = (operation) => {
      const list = Array.isArray(operation?.items) ? operation.items : [];
      const counts = { installed: 0, present: 0, failed: 0, skipped: 0, manual: 0, unknown: 0 };
      for (const item of list) {
        const key = text(item && item.status);
        if (Object.prototype.hasOwnProperty.call(counts, key)) counts[key] += 1;
        else counts.unknown += 1;
      }
      const failedNames = list
        .filter((item) => item && !['installed', 'present'].includes(text(item.status)))
        .map((item) => text(item.name))
        .filter(Boolean)
        .filter((name, index, all) => all.indexOf(name) === index);
      if (operation?.error) {
        return {
          ...counts, ok: false, failedNames,
          text: `同步未完成：${text(operation.error)}${failedNames.length ? `（未完成：${failedNames.join('、')}）` : ''}`,
        };
      }
      const total = Number(operation?.total);
      if (list.length === 0) {
        return {
          ...counts, ok: false, failedNames: [],
          text: Number.isFinite(total) && total > 0
            ? `宿主没有返回任何安装结果（计划 ${total} 项）；未确认成功，请刷新后核对。`
            : '宿主没有返回任何安装结果；未确认成功，请刷新后核对。',
        };
      }
      const notes = [];
      if (counts.failed) notes.push(`${counts.failed} 个失败`);
      if (counts.skipped) notes.push(`${counts.skipped} 个不兼容已跳过`);
      if (counts.manual) notes.push(`${counts.manual} 个需手动处理`);
      if (counts.unknown) notes.push(`${counts.unknown} 个状态未知`);
      const parts = [`实际安装 ${counts.installed} 个`];
      if (counts.present) parts.push(`${counts.present} 个已存在`);
      if (notes.length) parts.push(notes.join('、'));
      const badReasons = list
        .filter((item) => item && item.reason && ['failed', 'skipped', 'manual'].includes(text(item.status)))
        .slice(0, 2)
        .map((item) => `${text(item.name)}：${text(item.reason)}`);
      const summary = `${parts.join('，')}${badReasons.length ? `（${badReasons.join('；')}）` : ''}`;
      const ok = counts.failed === 0 && counts.skipped === 0 && counts.manual === 0 && counts.unknown === 0;
      return {
        ...counts,
        ok,
        failedNames,
        text: `${ok ? '同步完成' : '同步未全部完成'}：${summary}`,
      };
    };

    const waitForApply = async (kind, expected = []) => {
      const deadline = Date.now() + 10 * 60 * 1000;
      let current = store.report;
      while (Date.now() < deadline && current && current[kind] && current[kind].running) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        const next = await readStatus();
        const latest = next || store.report;
        if (latest) current = latest;
      }
      const operation = current && current[kind];
      if (!operation) return { ok: false, pending: true, status: 'unknown', text: '同步已提交，但还没有返回可核实的结果；完成后状态会自动刷新，请稍后回来查看。' };
      if (operation.running) return { ok: false, pending: true, started: true, status: 'running', text: '同步仍在后台运行；完成后状态会自动刷新，请稍后回来查看结果。' };
      const summary = summarizeApply(operation);
      const returned = new Set((Array.isArray(operation.items) ? operation.items : [])
        .map((item) => text(item && item.name)).filter(Boolean));
      const missing = (Array.isArray(expected) ? expected : [])
        .map(text).filter((name) => name && !returned.has(name));
      if (missing.length === 0) return summary;
      return {
        ...summary,
        ok: false,
        failedNames: Array.from(new Set([...(summary.failedNames || []), ...missing])),
        text: `${summary.text}；宿主没有返回这些项的结果：${missing.join('、')}`,
      };
    };

    /** Install the selected plugins, from the account snapshot or from a code. */
    const applySelected = async () => {
      const previewItems = (store.preview && Array.isArray(store.preview.items)) ? store.preview.items : [];
      const selectable = new Set(previewSelection(previewItems));
      const selected = (Array.isArray(store.previewSelected) ? store.previewSelected : [])
        .filter((name) => selectable.has(name));
      if (selected.length === 0) {
        return { ok: false, status: 'empty-selection', text: '没有可安装的已选项，请重新选择。' };
      }
      if (store.accountBusy) return { ok: false, busy: true, status: 'busy', text: '已有同步操作正在进行，请稍候。' };
      if (applyRunning(store.report)) {
        return { ok: false, pending: true, status: 'running', text: '已有同步任务正在运行；完成后状态会自动刷新，请稍后回来查看结果。' };
      }
      const fromCode = Boolean(store.preview && store.preview.source === 'code');
      const kind = fromCode ? 'sync' : 'accountSync';
      const ticket = beginReportRequest();
      commit({ accountBusy: true, accountError: null });
      try {
        let body;
        if (fromCode) {
          const chosen = new Set(selected);
          const source = store.codeDoc || {};
          const includeSettings = store.applyImportedSettings !== false;
          const portable = portableSettings(source.settings);
          const hasPortableSettings = Object.keys(portable.settings).length > 0;
          const document = {
            format: 'dsh-updater/sync',
            version: 2,
            exportedAt: Date.now(),
            ...(includeSettings && hasPortableSettings ? { settings: portable.settings } : {}),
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
          body = await postJson(ACCOUNT_APPLY_URL, { names: selected, device: DEVICE });
        }
        const report = body && body.report && typeof body.report === 'object' ? body.report : null;
        const operation = report && report[kind] && typeof report[kind] === 'object' ? report[kind] : null;
        if (Number(body && body.httpStatus) !== 202) {
          // HTTP 200: the Host did not queue this request (a transaction is
          // already running). Keep the picker and selection for a retry and
          // report it as a running task, not as a failure.
          const message = '已有同步任务正在运行，本次未提交；完成后会自动刷新，请稍后重试。';
          commit({
            ...(report ? { request: ticket, report } : {}),
            accountError: null,
          });
          return { ok: false, pending: true, started: false, status: 'running', text: message };
        }
        if (!report) {
          const message = '同步已提交，但服务器没有返回进度；结果未确认，预览和选择已保留，请稍后刷新核对。';
          return { ok: false, pending: true, started: false, status: 'unknown', text: message };
        }
        if (!operation) {
          const message = '服务器确认接收请求，但没有返回同步任务状态；结果未确认，预览和选择已保留。';
          commit({ request: ticket, report, accountError: message });
          return { ok: false, pending: true, started: false, status: 'unknown', text: message };
        }
        if (operation && !operation.running && operation.error) {
          const message = `同步未完成：${text(operation.error)}`;
          commit({ request: ticket, report, accountError: message });
          return { ok: false, started: false, text: message };
        }
        // The Host accepted the request: close the picker now and keep the
        // progress visible in the page. A transaction the Host did not accept
        // took the branches above and keeps the preview/selection for a retry.
        commit({ request: ticket, report });
        commit({
          preview: null,
          previewDismissed: false,
          previewSelected: [],
          ...(fromCode ? { codeDoc: null, codeInput: '' } : {}),
        });
        const result = await waitForApply(kind, selected);
        if (!result.pending) commit({ accountError: result.ok ? null : result.text });
        return result;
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
      if (store.sourceBusy) {
        return { ok: false, busy: true, status: 'busy', error: '已有插件源操作正在进行，请稍候。' };
      }
      const ticket = beginReportRequest();
      commit({ sourceBusy: true, sourceError: null });
      try {
        const request = typeof payload === 'string' ? { action, url: payload } : { action, ...payload };
        const body = await postJson(SOURCES_URL, request);
        if (!body.report || typeof body.report !== 'object') {
          throw new Error('服务器没有返回更新后的插件源状态；结果未确认。');
        }
        if (action === 'add' && !Array.isArray(body.added)) {
          throw new Error('服务器没有确认新增了哪些插件源；结果未确认，请刷新后核对。');
        }
        commit({ request: ticket, report: body.report });
        return {
          ok: true,
          status: 'updated',
          added: Array.isArray(body.added) ? body.added : [],
          removed: Array.isArray(body.removed) ? body.removed : [],
          report: body.report,
        };
      } catch (error) {
        const message = describe(error);
        commit({ request: ticket, sourceError: message });
        return actionFailure('', `source-${action}`, 'failed', message);
      } finally {
        commit({ sourceBusy: false });
      }
    };
