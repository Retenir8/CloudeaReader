import { invoke } from "@tauri-apps/api/core";
import {
  PDFDataRangeTransport,
  getDocument,
  GlobalWorkerOptions,
} from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { Paper } from "../../features/library/api";
import { errorMessage } from "../../services/ipc";
GlobalWorkerOptions.workerSrc = worker;
export function loadPaper(paper: Paper, onError: (s: string) => void) {
  const length = paper.bytes;
  if (!length) throw new Error("原文大小无效");
  const range = new PDFDataRangeTransport(length, null, true);
  let aborted = false;
  range.abort = () => {
    aborted = true;
  };
  range.requestDataRange = (begin, end) => {
    async function readRange() {
      const bytes = new Uint8Array(end - begin);
      for (let start = begin; start < end; start += 1048576) {
        if (aborted) return;
        const count = Math.min(1048576, end - start);
        const chunk = await invoke<ArrayBuffer>("read_pdf_range", {
          id: paper.id,
          start,
          count,
        });
        if (chunk.byteLength !== count) throw new Error("原文读取不完整");
        bytes.set(new Uint8Array(chunk), start - begin);
      }
      if (!aborted) range.onDataRange(begin, bytes);
    }
    void readRange().catch((error) => {
      if (!aborted) {
        onError(errorMessage(error));
        range.abort();
        void task?.destroy();
      }
    });
  };
  const task = getDocument({
    range,
    rangeChunkSize: 65536,
    disableStream: true,
    disableAutoFetch: true,
    useSystemFonts: true,
    enableXfa: false,
  });
  return task;
}
