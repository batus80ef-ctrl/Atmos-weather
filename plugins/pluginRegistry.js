/**
 * @file plugins/pluginRegistry.js
 * Modular Plugin Architecture for Gemini Atmos v2.0.
 * Allows registering, toggling, computing, and rendering self-contained
 * meteorological cards or data-source widgets without modifying core UI code.
 */

export class PluginRegistry {
  constructor() {
    this.plugins = new Map();
    this.disabledIds = this._loadDisabled();
  }

  _loadDisabled() {
    try {
      const raw = localStorage.getItem('atmos_disabled_plugins_v2');
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return new Set(arr);
      }
    } catch {
      // Ignore storage error
    }
    return new Set();
  }

  _saveDisabled() {
    try {
      localStorage.setItem('atmos_disabled_plugins_v2', JSON.stringify(Array.from(this.disabledIds)));
    } catch {
      // Ignore storage error
    }
  }

  /**
   * Registers a plugin conforming to:
   * { id, title, icon, version, order?, description?, compute(ctx), render(result, ctx) }
   */
  register(plugin) {
    if (!plugin || typeof plugin.id !== 'string' || typeof plugin.compute !== 'function' || typeof plugin.render !== 'function') {
      throw new Error('[PluginRegistry] Invalid plugin contract');
    }
    this.plugins.set(plugin.id, {
      order: 100,
      version: '2.0.0',
      ...plugin
    });
    return this;
  }

  unregister(id) {
    return this.plugins.delete(id);
  }

  isEnabled(id) {
    return !this.disabledIds.has(id);
  }

  setEnabled(id, enabled) {
    if (enabled) this.disabledIds.delete(id);
    else this.disabledIds.add(id);
    this._saveDisabled();
  }

  listPlugins() {
    return Array.from(this.plugins.values())
      .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
      .map((p) => ({
        id: p.id,
        title: p.title,
        icon: p.icon,
        version: p.version,
        description: p.description || '',
        enabled: this.isEnabled(p.id)
      }));
  }

  /**
   * Computes all enabled plugins cleanly with error isolation per plugin.
   */
  evaluateAll(context) {
    const active = Array.from(this.plugins.values())
      .filter((p) => this.isEnabled(p.id))
      .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));

    return active.map((plugin) => {
      try {
        const data = plugin.compute(context);
        return { plugin, data, error: null };
      } catch (err) {
        console.warn(`[Plugin:${plugin.id}] compute error:`, err?.message);
        return { plugin, data: null, error: err?.message || 'Hata' };
      }
    });
  }

  /**
   * Renders all enabled plugins into a target container element.
   */
  renderAll(container, context) {
    if (!container) return;
    const results = this.evaluateAll(context);
    if (results.length === 0) {
      container.innerHTML = `<div class="plugin-empty">Aktif eklenti yok. Ayarlar üzerinden eklentileri açabilirsiniz.</div>`;
      return;
    }

    container.innerHTML = results
      .map(({ plugin, data, error }) => {
        if (error || !data) {
          return `
            <article class="glass-card plugin-card" data-plugin-id="${plugin.id}">
              <div class="card-head-row">
                <span class="card-kicker">${plugin.icon || '🧩'} ${plugin.title}</span>
                <span class="plugin-ver-tag">v${plugin.version}</span>
              </div>
              <p class="card-sub-meta">Eklenti verisi geçici olarak hesaplanamadı.</p>
            </article>`;
        }
        return `
          <article class="glass-card plugin-card" data-plugin-id="${plugin.id}">
            <div class="card-head-row">
              <span class="card-kicker">${plugin.icon || '🧩'} ${plugin.title}</span>
              <span class="plugin-badge ${data.tone || 'neutral'}">${data.badge || `v${plugin.version}`}</span>
            </div>
            <div class="plugin-body">${plugin.render(data, context)}</div>
          </article>`;
      })
      .join('');
  }
}

export const pluginRegistry = new PluginRegistry();
