    const COPY = { zh: COPY_ZH, en: COPY_EN };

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

    /** Explicit fallback for dynamic keys; translate() returns the key itself when absent. */
    const translateOr = (key, fallback, vars) => {
      const value = translate(key, vars);
      return value && value !== key ? value : fallback;
    };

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
