import { Channel, invoke } from "@tauri-apps/api/core";
export interface Paper {
  id: string;
  title: string;
  authors: string;
  pages: number | null;
  created: string;
  bytes: number | null;
  tags: string[];
  identifier: string | null;
  htmlAvailable: boolean;
  warning: string;
  folderId?: string | null;
  year?: number | null;
  progress?: number | null;
  difficulty?: number | null;
}
export type Folder = {
  id: string;
  parentId: string | null;
  name: string;
  count: number;
};
export type Tag = {
  id: string;
  name: string;
  color: string | null;
  count: number;
};
export type Sidebar = {
  folders: Folder[];
  tags: Tag[];
  total: number;
  unfiled: number;
  collapsed: string[];
};
export type Placement = { folderId: string | null; tagIds: string[] };
export type LibraryPage = { papers: Paper[]; total: number };
export type Choice = { token: string; name: string };
export type Source =
  | { type: "local"; token: string; target: string | null }
  | { type: "remote"; value: string };
type Event =
  | { type: "progress"; stage: string }
  | { type: "finished"; id: string; duplicate: boolean }
  | { type: "failed"; error: { message: string } };
export function startImport(
  input: Source,
  update: (e: Event) => void,
  placement?: Placement,
) {
  const events = new Channel<Event>();
  events.onmessage = update;
  return invoke<string>("start_import", { input, events, placement });
}
export function filterPapers(papers: Paper[], query: string, sort: string) {
  const q = query.trim().toLocaleLowerCase();
  const result = papers.filter((p) =>
    [p.title, p.authors, p.identifier, ...p.tags].some((t) =>
      t?.toLocaleLowerCase().includes(q),
    ),
  );
  if (sort === "title") result.sort((a, b) => a.title.localeCompare(b.title));
  if (sort === "oldest") result.reverse();
  return result;
}
