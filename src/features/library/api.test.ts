import { expect, it } from "vitest";
import { filterPapers, type Paper } from "./api";
const paper = (title: string, authors: string, tags: string[]): Paper => ({
  id: title,
  title,
  authors,
  tags,
  bytes: null,
  pages: null,
  created: "",
  identifier: null,
  warning: "",
  htmlAvailable: false,
});
it("按作者和标签搜索，并保留原书架顺序", () => {
  const papers = [paper("Z", "Li", ["物理"]), paper("A", "Alice", ["数学"])];
  expect(filterPapers(papers, "LI", "title").map((x) => x.title)).toEqual([
    "A",
    "Z",
  ]);
  expect(filterPapers(papers, "物理", "oldest")).toEqual([papers[0]]);
  expect(papers[0].title).toBe("Z");
});
