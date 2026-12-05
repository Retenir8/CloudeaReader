import { useState, type FormEvent, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../../services/ipc";
import type { Paper, Folder, Tag, Sidebar, Placement } from "./api";

export type Edit =
  | { view: "folder"; folder?: Folder }
  | { view: "tag"; tag?: Tag }
  | { view: "organize"; ids: string[]; paper?: Paper };

export function CollectionSidebar({
  sidebar,
  scope,
  tagIds,
  changeScope,
  toggleTag,
  edit,
  disabled,
  collapse,
}: {
  sidebar: Sidebar;
  scope: string;
  tagIds: string[];
  changeScope: (id: string) => void;
  toggleTag: (id: string) => void;
  edit: (modal: Edit) => void;
  disabled: boolean;
  collapse: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const children = new Map<string | null, Folder[]>();
  for (const folder of sidebar.folders) {
    const group = children.get(folder.parentId) ?? [];
    group.push(folder);
    children.set(folder.parentId, group);
  }
  const entries: [string, string, number][] = [
    ["all", "全部文献", sidebar.total],
    ["unfiled", "未归档", sidebar.unfiled],
  ];
  function button(id: string, title: string, count: number) {
    return (
      <button
        type="button"
        className="collection-item"
        aria-pressed={scope === id}
        onClick={() => changeScope(id)}
      >
        <span className="folder-icon" aria-hidden="true" />
        <span>{title}</span>
        <small>{count}</small>
      </button>
    );
  }
  function branch(parent: string | null): ReactNode {
    const group = children.get(parent);
    if (!group?.length) return null;
    return (
      <ul className="folder-level">
        {group.map((folder) => {
          const folded = sidebar.collapsed.includes(folder.id);
          return (
            <li key={folder.id}>
              <div className="collection-row">
                {children.has(folder.id) && (
                  <button
                    type="button"
                    className="collection-toggle"
                    aria-label={(folded ? "展开 " : "折叠 ") + folder.name}
                    aria-expanded={!folded}
                    onClick={() => collapse(folder.id)}
                  >
                    {folded ? "›" : "⌄"}
                  </button>
                )}
                {button(folder.id, folder.name, folder.count)}
                <button
                  type="button"
                  className="collection-edit"
                  aria-label={`管理文件夹 ${folder.name}`}
                  onClick={() => edit({ view: "folder", folder })}
                >
                  ⋯
                </button>
              </div>
              {!folded && branch(folder.id)}
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <aside
      className={"collections" + (expanded ? " collections-expanded" : "")}
      aria-label="文献分类"
    >
      <button
        className="collections-disclosure"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        目录与标签
      </button>
      <div className="collections-content">
        <div className="collection-heading">
          <h2>文献库</h2>
          <button
            disabled={disabled}
            title="新建文件夹"
            aria-label="新建文件夹"
            onClick={() => edit({ view: "folder" })}
          >
            ＋
          </button>
        </div>
        {entries.map(([id, label, count]) => (
          <div key={id} className="collection-row">
            {button(id, label, count)}
          </div>
        ))}
        {branch(null)}
        <div className="collection-heading collection-tags">
          <h2>标签</h2>
          <button
            disabled={disabled}
            title="新建标签"
            aria-label="新建标签"
            onClick={() => edit({ view: "tag" })}
          >
            ＋
          </button>
        </div>
        {sidebar.tags.map((tag) => (
          <div className="collection-row" key={tag.id}>
            <button
              className="collection-item"
              aria-pressed={tagIds.includes(tag.id)}
              onClick={() => toggleTag(tag.id)}
            >
              <i className="tag-dot" data-tint={tag.color ?? ""} />
              <span>{tag.name}</span>
              <small>{tag.count}</small>
            </button>
            <button
              className="collection-edit"
              aria-label={`管理标签 ${tag.name}`}
              onClick={() => edit({ view: "tag", tag })}
            >
              ⋯
            </button>
          </div>
        ))}
        {!!tagIds.length && (
          <button
            className="quiet clear-tags"
            onClick={() => tagIds.forEach(toggleTag)}
          >
            清除标签筛选
          </button>
        )}
      </div>
    </aside>
  );
}
function folderNames(folders: Folder[]) {
  const names = new Map(folders.map((f) => [f.id, f]));
  return (folder: Folder) => {
    const route = [folder.name];
    let ancestor = folder.parentId;
    const visited = new Set([folder.id]);
    while (ancestor && !visited.has(ancestor)) {
      visited.add(ancestor);
      const parent = names.get(ancestor);
      if (!parent) break;
      route.unshift(parent.name);
      ancestor = parent.parentId;
    }
    return route.join(" / ");
  };
}

export function FolderSelect({
  folders,
  value,
  change,
  root = "未归档",
  skip,
}: {
  folders: Folder[];
  value: string | null;
  change: (id: string | null) => void;
  root?: string;
  skip?: string;
}) {
  const label = folderNames(folders);
  return (
    <select
      value={value ?? ""}
      onChange={(event) => change(event.target.value || null)}
    >
      <option value="">{root}</option>
      {folders
        .filter((folder) => folder.id !== skip)
        .map((folder) => (
          <option key={folder.id} value={folder.id}>
            {label(folder)}
          </option>
        ))}
    </select>
  );
}

export function TagPicker({
  tags,
  selected,
  change,
}: {
  tags: Tag[];
  selected: string[];
  change: (ids: string[]) => void;
}) {
  return (
    <div className="tag-picker">
      {tags.map((tag) => (
        <label key={tag.id}>
          <input
            type="checkbox"
            checked={selected.includes(tag.id)}
            onChange={(event) =>
              change(
                event.target.checked
                  ? [...selected, tag.id]
                  : selected.filter((id) => id !== tag.id),
              )
            }
          />
          {tag.name}
        </label>
      ))}
    </div>
  );
}

export function PlacementEditor({
  sidebar,
  value,
  change,
}: {
  sidebar: Sidebar;
  value: Placement;
  change: (next: Placement) => void;
}) {
  return (
    <div className="placement-editor">
      <label>
        目标文件夹
        <FolderSelect
          folders={sidebar.folders}
          value={value.folderId}
          change={(folderId) => change({ ...value, folderId })}
        />
      </label>
      {!!sidebar.tags.length && (
        <fieldset>
          <legend>标签</legend>
          <TagPicker
            tags={sidebar.tags}
            selected={value.tagIds}
            change={(tagIds) => change({ ...value, tagIds })}
          />
        </fieldset>
      )}
    </div>
  );
}

export function CollectionDialog({
  modal,
  sidebar,
  scope,
  saved,
}: {
  modal: Edit;
  sidebar: Sidebar;
  scope: string;
  saved: (removed?: {
    id: string;
    parent: string | null;
    tag?: boolean;
  }) => void;
}) {
  const folder = modal.view === "folder" ? modal.folder : undefined;
  const tag = modal.view === "tag" ? modal.tag : undefined;
  const paper = modal.view === "organize" ? modal.paper : undefined;
  const [name, setName] = useState(folder?.name ?? tag?.name ?? "");
  const [parent, setParent] = useState<string | null>(
    modal.view === "folder"
      ? folder
        ? folder.parentId
        : (sidebar.folders.find((f) => f.id === scope)?.id ?? null)
      : (paper?.folderId ?? null),
  );
  const [color, setColor] = useState(tag?.color ?? "");
  const originalTags = sidebar.tags
    .filter((t) => paper?.tags.includes(t.name))
    .map((t) => t.id);
  const [tags, setTags] = useState(originalTags);
  const [changes, setChanges] = useState<Record<string, string>>({});
  const [move, setMove] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      if (modal.view === "folder")
        await invoke("save_folder", {
          id: folder?.id ?? null,
          name,
          parentId: parent,
        });
      if (modal.view === "tag")
        await invoke("save_library_tag", {
          id: tag?.id ?? null,
          name,
          color: color || null,
        });
      if (modal.view === "organize")
        await invoke("organize_documents", {
          request: {
            ids: modal.ids,
            moveFolder: !!paper || move,
            folderId: parent,
            addTags: paper
              ? tags.filter((t) => !originalTags.includes(t))
              : Object.keys(changes).filter((id) => changes[id] === "add"),
            removeTags: paper
              ? originalTags.filter((t) => !tags.includes(t))
              : Object.keys(changes).filter((id) => changes[id] === "remove"),
          },
        });
      saved();
    });
  }
  function remove() {
    void run(async () => {
      if (folder)
        saved({
          id: folder.id,
          parent: await invoke<string | null>("delete_folder", {
            id: folder.id,
          }),
        });
      if (tag) {
        await invoke("delete_library_tag", { id: tag.id });
        saved({ id: tag.id, parent: null, tag: true });
      }
    });
  }
  return (
    <form onSubmit={submit}>
      {error && <p role="alert">{error}</p>}
      {modal.view === "organize" ? (
        <>
          <p>{paper?.title ?? `${modal.ids.length} 篇文献`}</p>
          {!paper && (
            <label>
              <input
                type="checkbox"
                checked={move}
                onChange={(event) => setMove(event.target.checked)}
              />{" "}
              移动归档位置
            </label>
          )}
          {(paper || move) && (
            <label>
              目标文件夹
              <FolderSelect
                folders={sidebar.folders}
                value={parent}
                change={setParent}
              />
            </label>
          )}
          {!!sidebar.tags.length && (
            <fieldset>
              <legend>标签</legend>
              {paper ? (
                <TagPicker
                  tags={sidebar.tags}
                  selected={tags}
                  change={setTags}
                />
              ) : (
                sidebar.tags.map((item) => (
                  <label className="batch-tag" key={item.id}>
                    {item.name}
                    <select
                      value={changes[item.id] ?? ""}
                      onChange={(event) =>
                        setChanges({
                          ...changes,
                          [item.id]: event.target.value,
                        })
                      }
                    >
                      <option value="">保持</option>
                      <option value="add">添加</option>
                      <option value="remove">移除</option>
                    </select>
                  </label>
                ))
              )}
            </fieldset>
          )}
        </>
      ) : (
        <>
          <label>
            名称
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={40}
            />
          </label>
          {modal.view === "folder" && (
            <label>
              上级文件夹
              <FolderSelect
                folders={sidebar.folders}
                root="顶层"
                skip={folder?.id}
                value={parent}
                change={setParent}
              />
            </label>
          )}
          {modal.view === "tag" && (
            <label>
              颜色
              <select
                value={color}
                onChange={(event) => setColor(event.target.value)}
              >
                <option value="">默认</option>
                <option value="amber">琥珀</option>
                <option value="sage">鼠尾草</option>
                <option value="mistBlue">雾蓝</option>
                <option value="rose">浅玫瑰</option>
              </select>
            </label>
          )}
        </>
      )}
      <div className="actions">
        <button className="primary" disabled={busy}>
          {modal.view === "organize" ? "保存整理" : "保存"}
        </button>
        {(folder || tag) && !confirm && (
          <button
            type="button"
            className="quiet"
            onClick={() => setConfirm(true)}
            disabled={busy}
          >
            {folder ? "删除文件夹" : "删除标签"}
          </button>
        )}
      </div>
      {confirm && (
        <div>
          <p>
            {folder
              ? "直属文献与子文件夹将移至上级。"
              : "删除标签会解除文献关联。"}
          </p>
          <div className="actions">
            <button type="button" disabled={busy} onClick={remove}>
              确认删除分类
            </button>
            <button type="button" onClick={() => setConfirm(false)}>
              取消删除
            </button>
          </div>
        </div>
      )}
    </form>
  );
}
