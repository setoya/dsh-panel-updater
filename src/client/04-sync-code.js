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

    const SYNC_SETTING_KEYS = ['autoCheck', 'autoUpdate', 'checkOnStartup', 'intervalMinutes'];

    /**
     * Settings that describe user preferences and are meaningful on another
     * device. Ignore lists, tokens, cookies, paths and device state never cross.
     */
    const portableSettings = (source) => {
      const settings = {};
      const invalid = [];
      const dropped = [];
      if (!source || typeof source !== 'object' || Array.isArray(source)) {
        return { settings, invalid: source === undefined || source === null ? [] : ['settings'], dropped };
      }
      for (const key of Object.keys(source)) {
        if (!SYNC_SETTING_KEYS.includes(key)) {
          dropped.push(key);
          continue;
        }
        const value = source[key];
        if (key === 'intervalMinutes') {
          if (typeof value === 'number' && Number.isFinite(value) && value >= 5 && value <= 1440) {
            settings[key] = Math.round(value);
          } else {
            invalid.push(key);
          }
        } else if (typeof value === 'boolean') {
          settings[key] = value;
        } else {
          invalid.push(key);
        }
      }
      return { settings, invalid, dropped };
    };

    /** The same portable-spec rules the Host applies to imports. */
    const portableInstallSpecFor = (name, remote, fallback = '') => {
      const candidate = text(remote && remote.spec ? remote.spec : fallback).trim();
      const pkg = String.raw`(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*`;
      const version = String.raw`[0-9A-Za-z*^~<>=|.+_-]+`;
      const plain = new RegExp(String.raw`^${pkg}(?:@${version})?$`, 'i');
      const npm = new RegExp(String.raw`^npm:${pkg}(?:@${version})?$`, 'i');
      const alias = new RegExp(String.raw`^${pkg}@npm:${pkg}(?:@${version})?$`, 'i');
      const valid = (() => {
        if (!candidate || candidate.length > 2048 || /\s/.test(candidate)) return false;
        if (/^(file|link):/i.test(candidate) || /^[\\/~]/.test(candidate)) return false;
        if (plain.test(candidate) || npm.test(candidate) || alias.test(candidate)) return true;
        if (/^git@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?:[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(candidate)) return true;
        if (!/^(?:git\+(?:https|ssh):\/\/|https:\/\/)/i.test(candidate)) return false;
        let parsed;
        try {
          parsed = new URL(candidate);
        } catch {
          return false;
        }
        if (!parsed.hostname || !parsed.pathname || parsed.pathname === '/' || parsed.pathname.includes('//')) return false;
        if (parsed.search || parsed.hash || parsed.password) return false;
        if (parsed.protocol === 'https:') return !parsed.username && /\.(?:tgz|tar\.gz|git)$/i.test(parsed.pathname);
        if (parsed.protocol === 'git+https:') return !parsed.username;
        if (parsed.protocol === 'git+ssh:') return !parsed.username || parsed.username === 'git';
        return false;
      })();
      if (!valid || !text(name)) return null;
      if (/^(?:git\+|git:|https?:\/\/|git@)/i.test(candidate)) return candidate;
      const aliasAt = candidate.indexOf('@npm:');
      const target = aliasAt > 0 ? `npm:${candidate.slice(aliasAt + 5)}` : candidate;
      const targetName = target.replace(/^npm:/i, '').replace(/(?!^)@[^/]*$/, '');
      if (targetName === text(name)) return target;
      const normalized = /^npm:/i.test(target) ? target : `npm:${target}`;
      return `${text(name)}@${normalized}`;
    };

    const cleanPlatform = (platform) => {
      if (!platform || typeof platform !== 'object' || Array.isArray(platform)) return null;
      const profiles = Array.isArray(platform.profiles)
        ? platform.profiles.filter((entry) => typeof entry === 'string').slice(0, 8)
        : undefined;
      const client = typeof platform.client === 'string' ? platform.client : undefined;
      if (!profiles && !client) return null;
      return { ...(profiles ? { profiles } : {}), ...(client ? { client } : {}) };
    };

    /** Restrict a decoded sync document to fields that are safe to carry. */
    const sanitizeSyncDocument = (source) => {
      const result = { document: null, invalidPlugins: 0, duplicates: 0, invalidSettings: [], droppedSettings: [] };
      if (!source || typeof source !== 'object' || Array.isArray(source)) return result;
      if (source.format !== 'dsh-updater/sync') return result;
      if (source.version !== undefined && source.version !== 1 && source.version !== 2) return result;
      if (source.plugins !== undefined && !Array.isArray(source.plugins)) return result;
      const settings = portableSettings(source.settings);
      result.invalidSettings = settings.invalid;
      result.droppedSettings = settings.dropped;
      const seen = new Set();
      const plugins = [];
      for (const plugin of Array.isArray(source.plugins) ? source.plugins : []) {
        const name = plugin && typeof plugin === 'object' && !Array.isArray(plugin) ? text(plugin.name) : '';
        if (!name) {
          result.invalidPlugins += 1;
          continue;
        }
        if (seen.has(name)) {
          result.duplicates += 1;
          continue;
        }
        seen.add(name);
        const remote = plugin.remote && typeof plugin.remote === 'object' && !Array.isArray(plugin.remote)
          && typeof plugin.remote.spec === 'string'
          ? { spec: plugin.remote.spec, kind: typeof plugin.remote.kind === 'string' ? plugin.remote.kind : undefined }
          : null;
        plugins.push({
          name,
          version: typeof plugin.version === 'string' ? plugin.version : null,
          // Never turn a missing spec into an npm package name: the importer
          // must treat that row as non-portable instead of installing someone
          // else's package from the registry.
          spec: typeof plugin.spec === 'string' ? plugin.spec : '',
          remote,
          platform: cleanPlatform(plugin.platform),
        });
      }
      result.document = {
        format: 'dsh-updater/sync',
        version: 2,
        exportedAt: typeof source.exportedAt === 'number' && Number.isFinite(source.exportedAt)
          ? source.exportedAt
          : Date.now(),
        ...(source.settings !== undefined ? { settings: settings.settings } : {}),
        plugins,
      };
      return result;
    };

    /** The portable document a sync code carries. */
    const buildSyncDocument = () => {
      const settings = portableSettings(
        store.settings ?? (store.report && store.report.settings) ?? {},
      ).settings;
      return {
        format: 'dsh-updater/sync',
        version: 2,
        exportedAt: Date.now(),
        ...(Object.keys(settings).length > 0 ? { settings } : {}),
        plugins: (store.report && store.report.plugins ? store.report.plugins : [])
          .filter((row) => text(row.name) !== 'dsh-panel-updater')
          .map((row) => {
            const name = text(row.name);
            const remoteSpec = portableInstallSpecFor(name, row.remote, '');
            const directSpec = portableInstallSpecFor(name, null, row.spec);
            // Portable sync codes never carry a local file:// path, credentials
            // or other device-only install metadata. A row with no portable
            // source stays in the list but is shown as requiring manual install.
            const spec = (directSpec ? text(row.spec).trim() : '')
              || (remoteSpec ? text(row.remote && row.remote.spec).trim() : '');
            return {
              name,
              version: text(row.from) || null,
              spec,
              /** What another device can install this from, resolved by the Host. */
              remote: remoteSpec
                ? {
                    spec: text(row.remote && row.remote.spec).trim(),
                    kind: text(row.remote && row.remote.kind) || specKind(remoteSpec),
                  }
                : null,
              platform: cleanPlatform(row.platform),
            };
          }),
      };
    };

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
