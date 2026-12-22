(() => {
  const ADAPTERS = globalThis.__CAELUM_ADAPTERS__ || {};

  globalThis.__CAELUM_ADAPTER_REGISTRY__ = {
    get(platform) {
      const key = String(platform || "").trim().toLowerCase().replace(/-/g, "_");
      return ADAPTERS[key] || null;
    },
    list() {
      return Object.keys(ADAPTERS);
    },
  };
})();
