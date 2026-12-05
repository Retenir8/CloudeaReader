import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "../../services/ipc";
import type { Anchor, Rect, SelectedText } from "./anchors";

export const colors = {
  amber: "琥珀",
  sage: "鼠尾草",
  mistBlue: "雾蓝",
  rose: "浅玫瑰",
};
export type Color = keyof typeof colors;
export type MarkSelection = {
  selection: SelectedText;
  pdfRegions?: Rect[];
  prefix?: string;
  suffix?: string;
};
export type Annotation = {
  id: string;
  documentId: string;
  note: string;
  color: Color;
  spans: {
    anchor: Anchor;
    pdfRegions: Rect[];
    prefix: string;
    suffix: string;
  }[];
};
type Saved = { record: Annotation; previous: Annotation | null };

export function useAnnotations(document: string, indexed: boolean) {
  const [records, setRecords] = useState<Annotation[]>([]);
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);
  const [undo, setUndo] = useState<{
    id: string;
    previous: Annotation | null;
  }>();
  const busy = useRef(false);
  const version = useRef(0);
  useEffect(() => {
    const request = version.current;
    let active = true;
    void invoke<Annotation[]>("list_annotations", { document })
      .then((items) => {
        if (active && request === version.current) setRecords(items);
      })
      .catch((e) => {
        if (active) setStatus(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [document, indexed]);
  const replace = (value: Annotation) =>
    setRecords((items) =>
      items.some((a) => a.id === value.id)
        ? items.map((a) => (a.id === value.id ? value : a))
        : [...items, value],
    );
  async function apply(operation: () => Promise<void>) {
    if (busy.current) return false;
    busy.current = true;
    version.current++;
    setPending(true);
    try {
      await operation();
      return true;
    } catch (e) {
      setStatus(errorMessage(e));
      return false;
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  async function create(spans: MarkSelection[], color?: Color, note?: string) {
    return apply(async () => {
      const { record, previous } = await invoke<Saved>("create_annotation", {
        document,
        spans,
        color,
        note,
      });
      replace(record);
      setUndo({ id: record.id, previous });
      setStatus(note ? "批注已保存" : "高光已保存");
    });
  }
  async function amend(current: Annotation, color?: Color, note?: string) {
    return apply(async () => {
      replace(
        await invoke<Annotation>("update_annotation", {
          document,
          id: current.id,
          color,
          note,
        }),
      );
      setUndo({ id: current.id, previous: current });
      setStatus("已保存更改");
    });
  }
  async function remove(id: string) {
    return apply(async () => {
      await invoke("delete_annotation", { document, id });
      setRecords((items) => items.filter((a) => a.id !== id));
      setUndo(undefined);
      setStatus("标记已删除");
    });
  }
  async function revert() {
    if (!undo) return;
    const { id, previous } = undo;
    await apply(async () => {
      if (previous)
        replace(
          await invoke<Annotation>("update_annotation", {
            document,
            id,
            color: previous.color,
            note: previous.note,
          }),
        );
      else {
        await invoke("delete_annotation", { document, id });
        setRecords((items) => items.filter((a) => a.id !== id));
      }
      setUndo(undefined);
      setStatus("已撤销");
    });
  }
  function dismiss() {
    setStatus("");
    setUndo(undefined);
  }
  return {
    records,
    status,
    pending,
    undo: !!undo,
    create,
    amend,
    remove,
    revert,
    dismiss,
  };
}
