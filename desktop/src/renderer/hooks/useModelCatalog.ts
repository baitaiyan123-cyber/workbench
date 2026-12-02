import { useCallback, useEffect, useRef, useState } from "react";

import type { ProviderModelCatalog } from "../types";

export type ModelCatalogState = {
  providers: ProviderModelCatalog[];
  loading: boolean;
  loaded: boolean;
  error: string | null;
};

export function useModelCatalog(): {
  catalog: ModelCatalogState;
  loadCatalog: (force?: boolean) => Promise<void>;
} {
  const [catalog, setCatalog] = useState<ModelCatalogState>({ providers: [], loading: false, loaded: false, error: null });
  const catalogRef = useRef(catalog);

  const update = useCallback((next: ModelCatalogState) => {
    catalogRef.current = next;
    setCatalog(next);
  }, []);

  const loadCatalog = useCallback(async (force = false) => {
    const current = catalogRef.current;
    if (current.loading || (current.loaded && !force)) return;
    update({ ...current, loading: true });
    try {
      const result = await window.agentDesktop.listModelCatalog();
      update({
        providers: Array.isArray(result.providers) ? result.providers : [],
        loading: false,
        loaded: true,
        error: result.error ?? null,
      });
    } catch {
      update({ providers: [], loading: false, loaded: true, error: "模型目录暂不可用，已切换为手动输入" });
    }
  }, [update]);

  useEffect(() => {
    void loadCatalog(false);
  }, [loadCatalog]);

  return { catalog, loadCatalog };
}
