    function buildUpdaterPlugin() {
    return {
      inject: ['slots'],
      /** Pure open-panel decision, exposed so the client regression test can pin it. */
      shouldCheckOnOpen,
      apply(ctx) {
        const hasEffect = ctx && typeof ctx.effect === 'function';
        // Localized text: the locale service when it answers, the built-in copy otherwise.
        if (hasEffect) ctx.effect(() => {
          const disposers = [];
          let locale = null;
          try {
            locale = typeof ctx.get === 'function' ? ctx.get('locale') : null;
          } catch {
            locale = null;
          }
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
              const removeZh = typeof locale.register === 'function' ? locale.register(NS, 'zh', COPY.zh) : null;
              const removeEn = typeof locale.register === 'function' ? locale.register(NS, 'en', COPY.en) : null;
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
        if (hasEffect) ctx.effect(() => {
          void readStatus();
          const timer = setInterval(() => {
            if (document.hidden) return;
            void readStatus();
          }, POLL_MS);
          const onVisibility = () => {
            if (!document.hidden) void readStatus();
          };
          if (typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', onVisibility);
          }
          return () => {
            clearInterval(timer);
            if (typeof document.removeEventListener === 'function') {
              document.removeEventListener('visibilitychange', onVisibility);
            }
          };
        }, 'updater poll');

        // Slots are a Host capability, not a private module. A Host without
        // them can still load the plugin; it simply has nowhere to render.
        let slots = ctx && ctx.slots;
        if (!slots && ctx && typeof ctx.get === 'function') {
          try {
            slots = ctx.get('slots');
          } catch {
            slots = null;
          }
        }
        if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') return;
        try {
          slots.inject('sidebar.panellist', () =>
            slots.register(
              {
                name: 'sidebar.panellist',
                id: 'updater',
                order: 20,
                label: () => translate('panel.title'),
              },
              UpdaterGlyph,
            ),
          );

          slots.inject('main', () =>
            slots.register({ name: 'main', key: 'updater' }, UpdaterPage),
          );
        } catch {
          /* an older Host without the expected slots must not lose its loader */
        }
      },
    };
    }
