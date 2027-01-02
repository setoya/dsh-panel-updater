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
