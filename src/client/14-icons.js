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

