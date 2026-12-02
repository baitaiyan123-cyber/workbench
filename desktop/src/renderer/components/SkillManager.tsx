import { useCallback, useEffect, useState, type UIEvent } from "react";

import { useDesktopActions } from "../actions";
import { useUi } from "../overlay";
import { useAppState } from "../store";
import type { MarketSkillView, SkillCategoryView, SkillView } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { CaretDownIcon } from "./Icons";
import { Popover } from "./Popover";
import { SkillDetailDialog, type SkillDetailTarget } from "./SkillDetailDialog";
import { SkillImportDialog } from "./SkillImportDialog";

type Tab = "market" | "installed";

const PAGE_SIZE = 24;

function formatDownloads(value: number): string {
  if (value >= 10000) return `${(value / 10000).toFixed(1)} 万次下载`;
  return `${value.toLocaleString("zh-CN")} 次下载`;
}

function CategorySelect({
  categories,
  value,
  onChange,
}: {
  categories: SkillCategoryView[];
  value: string;
  onChange: (key: string) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const options = [{ key: "", name: "全部分类" }, ...categories];
  const selectedName = categories.find((item) => item.key === value)?.name ?? "全部分类";

  return (
    <>
      <button
        className="skill-category-trigger"
        type="button"
        aria-label="技能分类"
        aria-haspopup="listbox"
        aria-expanded={anchor !== null}
        onClick={(event) => {
          event.stopPropagation();
          setAnchor(anchor ? null : event.currentTarget);
        }}
      >
        <span className="skill-category-trigger-label">{selectedName}</span>
        <span className="skill-category-trigger-caret"><CaretDownIcon /></span>
      </button>
      {anchor ? (
        <Popover
          anchor={anchor}
          width={200}
          placement="below-center"
          className="skill-category-menu"
          role="listbox"
          onClose={() => setAnchor(null)}
        >
          {options.map((item) => (
            <button
              key={item.key || "all"}
              className="skill-category-option"
              type="button"
              role="option"
              aria-selected={item.key === value}
              onClick={() => {
                onChange(item.key);
                setAnchor(null);
              }}
            >
              <span>{item.name}</span>
              {item.key === value ? <span className="skill-category-check" aria-hidden="true">✓</span> : null}
            </button>
          ))}
        </Popover>
      ) : null}
    </>
  );
}

function SkillSwitch({ skill, onToggle }: { skill: SkillView; onToggle: () => void }) {
  return (
    <button
      className={`skill-switch${skill.enabled ? " on" : ""}`}
      type="button"
      role="switch"
      aria-checked={skill.enabled}
      aria-label={`${skill.name} 启用开关`}
      onClick={onToggle}
    >
      <span className="skill-switch-knob" />
    </button>
  );
}

export function SkillManager() {
  const { closeSkillManager } = useUi();
  const actions = useDesktopActions();
  const { refreshSkills, listMarketSkills, listSkillCategories, installSkill, toggleSkill, uninstallSkill } = actions;
  const { skills } = useAppState();
  const [tab, setTab] = useState<Tab>("market");
  const [keyword, setKeyword] = useState("");
  const [category, setCategory] = useState("");
  const [installedKeyword, setInstalledKeyword] = useState("");
  const [categories, setCategories] = useState<SkillCategoryView[]>([]);
  const [market, setMarket] = useState<MarketSkillView[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [detail, setDetail] = useState<SkillDetailTarget | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [pendingUninstall, setPendingUninstall] = useState<SkillView | null>(null);

  const installedSlugs = new Set(skills.map((skill) => skill.slug));

  useEffect(() => {
    void refreshSkills().catch(() => undefined);
  }, [refreshSkills]);

  useEffect(() => {
    void listSkillCategories().then(setCategories).catch(() => undefined);
  }, [listSkillCategories]);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      setLoading(true);
      setError(null);
      setMarket([]);
      setTotal(0);
      setPage(0);
      listMarketSkills({
        keyword: keyword.trim() || undefined,
        category: category || undefined,
        page: 1,
        pageSize: PAGE_SIZE,
      })
        .then((result) => {
          if (cancelled) return;
          setMarket(result.skills);
          setTotal(result.total);
          setPage(1);
        })
        .catch((loadError) => {
          if (!cancelled) setError(loadError instanceof Error ? loadError.message : "无法加载技能市场");
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, keyword ? 250 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [keyword, category, reloadKey, listMarketSkills]);

  const loadMore = useCallback(() => {
    if (page === 0 || loadingMore || market.length >= total) return;
    const nextPage = page + 1;
    setLoadingMore(true);
    listMarketSkills({
      keyword: keyword.trim() || undefined,
      category: category || undefined,
      page: nextPage,
      pageSize: PAGE_SIZE,
    })
      .then((result) => {
        setMarket((prev) => {
          const seen = new Set(prev.map((skill) => skill.slug));
          return [...prev, ...result.skills.filter((skill) => !seen.has(skill.slug))];
        });
        setTotal(result.total);
        setPage(nextPage);
      })
      .catch(() => undefined)
      .finally(() => setLoadingMore(false));
  }, [category, keyword, listMarketSkills, loadingMore, market.length, page, total]);

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const node = event.currentTarget;
    if (node.scrollHeight - node.scrollTop - node.clientHeight < 200) loadMore();
  };

  const visibleInstalled = skills.filter((skill) => {
    const query = installedKeyword.trim().toLowerCase();
    if (!query) return true;
    return `${skill.name} ${skill.description} ${skill.slug}`.toLowerCase().includes(query);
  });

  const confirmUninstall = () => {
    const skill = pendingUninstall;
    if (!skill) return;
    setPendingUninstall(null);
    void uninstallSkill(skill.slug, skill.name);
  };

  return (
    <main className="skill-manager">
      <header className="skill-manager-header">
        <div className="skill-manager-titlebar">
          <button className="skill-manager-back" type="button" aria-label="返回聊天" onClick={closeSkillManager}>←</button>
          <h1>技能管理</h1>
          <div className="skill-manager-tabs" role="tablist" aria-label="技能分类视图">
            <button
              className={`skill-tab${tab === "market" ? " active" : ""}`}
              type="button"
              role="tab"
              aria-selected={tab === "market"}
              onClick={() => setTab("market")}
            >
              全部技能
            </button>
            <button
              className={`skill-tab${tab === "installed" ? " active" : ""}`}
              type="button"
              role="tab"
              aria-selected={tab === "installed"}
              onClick={() => setTab("installed")}
            >
              已安装 {skills.length}
            </button>
          </div>
        </div>
        <div className="skill-manager-toolbar">
          {tab === "market" ? (
            <>
              <input
                className="skill-search"
                type="search"
                aria-label="搜索技能"
                placeholder="搜索 SkillHub 技能"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
              />
              <CategorySelect categories={categories} value={category} onChange={setCategory} />
            </>
          ) : (
            <>
              <input
                className="skill-search"
                type="search"
                aria-label="搜索已安装技能"
                placeholder="搜索已安装的技能"
                value={installedKeyword}
                onChange={(event) => setInstalledKeyword(event.target.value)}
              />
              <button
                className="skill-import"
                type="button"
                onClick={() => setImportOpen(true)}
              >
                导入本地技能
              </button>
            </>
          )}
        </div>
      </header>

      <div className="skill-manager-body" onScroll={handleScroll}>
        {tab === "market" ? (
          <>
            {error ? (
              <div className="skill-error">
                <span>{error}</span>
                <button type="button" onClick={() => setReloadKey((value) => value + 1)}>重试</button>
              </div>
            ) : null}
            {loading && market.length === 0 ? (
              <div className="skill-status" role="status">
                <span className="skill-spinner" aria-hidden="true" />
                正在加载技能市场…
              </div>
            ) : null}
            {!loading && !error && market.length === 0 ? <div className="skill-empty">没有找到匹配的技能</div> : null}
            <div className="skill-grid">
              {market.map((skill) => {
                const isInstalled = installedSlugs.has(skill.slug);
                return (
                  <article className="skill-card" key={skill.slug}>
                    <span className="skill-avatar" aria-hidden="true">{skill.name.slice(0, 1)}</span>
                    <div className="skill-card-body">
                      <h3 className="skill-card-title">{skill.name}</h3>
                      <p className="skill-card-desc">{skill.description}</p>
                      <div className="skill-card-meta">{formatDownloads(skill.downloads)}</div>
                    </div>
                    <div className="skill-card-actions">
                      <button
                        className="skill-card-detail"
                        type="button"
                        aria-label={`查看 ${skill.name} 详情`}
                        onClick={() => setDetail({ kind: "market", skill })}
                      >
                        详情
                      </button>
                      <button
                        className={`skill-install${isInstalled ? " installed" : ""}`}
                        type="button"
                        aria-label={`${isInstalled ? "已安装" : "安装"} ${skill.name}`}
                        disabled={isInstalled}
                        onClick={() => { void installSkill(skill.slug, skill.name); }}
                      >
                        {isInstalled ? "已安装" : "安装"}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
            {loadingMore ? (
              <div className="skill-status" role="status">
                <span className="skill-spinner" aria-hidden="true" />
                正在加载更多技能…
              </div>
            ) : null}
            {!loading && !loadingMore && market.length > 0 && market.length >= total ? (
              <div className="skill-list-end">已经到底啦</div>
            ) : null}
          </>
        ) : (
          <>
            {visibleInstalled.length === 0 ? (
              <div className="skill-empty">
                {skills.length === 0 ? "还没有安装技能，去“全部技能”挑选一个吧" : "没有匹配的已安装技能"}
              </div>
            ) : null}
            <div className="skill-grid">
              {visibleInstalled.map((skill) => (
                <article className="skill-card installed" key={skill.slug}>
                  <span className="skill-avatar" aria-hidden="true">{skill.name.slice(0, 1)}</span>
                  <div className="skill-card-body">
                    <h3 className="skill-card-title">{skill.name}</h3>
                    <p className="skill-card-desc">{skill.description}</p>
                    <div className="skill-card-meta">
                      {skill.version ? `v${skill.version}` : "本地技能"} · {skill.source === "local" ? "本地导入" : "来自市场"}
                    </div>
                  </div>
                  <div className="skill-card-actions">
                    <button
                      className="skill-card-detail"
                      type="button"
                      aria-label={`查看 ${skill.name} 详情`}
                      onClick={() => setDetail({ kind: "installed", skill })}
                    >
                      详情
                    </button>
                    <button
                      className="skill-uninstall"
                      type="button"
                      aria-label={`卸载 ${skill.name}`}
                      onClick={() => setPendingUninstall(skill)}
                    >
                      卸载
                    </button>
                    <SkillSwitch skill={skill} onToggle={() => { void toggleSkill(skill.slug, !skill.enabled); }} />
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
      </div>

      {detail ? <SkillDetailDialog target={detail} onClose={() => setDetail(null)} /> : null}
      {importOpen ? <SkillImportDialog onClose={() => setImportOpen(false)} /> : null}
      {pendingUninstall ? (
        <ConfirmDialog
          title="卸载技能"
          description={`确定卸载技能“${pendingUninstall.name}”吗？卸载后将无法在当前会话中使用，可稍后重新安装。`}
          confirmLabel="确认卸载"
          danger
          onConfirm={confirmUninstall}
          onCancel={() => setPendingUninstall(null)}
        />
      ) : null}
    </main>
  );
}
