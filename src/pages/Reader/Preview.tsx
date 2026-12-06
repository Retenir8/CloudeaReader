import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  EventBus,
  PDFLinkService,
  PDFViewer,
} from "pdfjs-dist/web/pdf_viewer.mjs";
import { DocumentFind } from "../../features/reading-tools/DocumentFind";
import { AnnotatedExport } from "../../features/reading-tools/AnnotatedExport";
import {
  TranslationDialog,
  type Translation,
  type TranslationSource,
} from "../../features/reading-tools/TranslationDialog";
import {
  ReaderNavigation,
  type NavigationTab,
} from "../../features/reading-tools/ReaderNavigation";
import {
  useNavigationHistory,
  type Bookmark,
  type OutlineItem,
  type Position,
  type ReaderView,
  type Snapshot,
} from "../../features/reading-tools/navigation";
import type { SearchHit } from "../../features/reading-tools/search";
import { loadPaper } from "./load";
import { errorMessage } from "../../services/ipc";
import type { Paper } from "../../features/library/api";
import "pdfjs-dist/web/pdf_viewer.css";
import {
  Reflow,
  type Block,
  type FlowPosition,
} from "../../features/reflow-reader/Reflow";
import {
  captureSelection,
  type Anchor,
  type Capture,
  type Rect,
  type SelectedText,
} from "../../features/reading-tools/anchors";
import { SelectionTools } from "../../features/reading-tools/SelectionTools";
import {
  referenceUnderPointer,
  ReferencePreview,
  useMentions,
  useReferencePreview,
} from "../../features/reading-tools/references";
import { useDocumentIndex } from "../../features/reading-tools/useDocumentIndex";
import { OcrLayer, useOcrPages } from "../../features/reading-tools/OcrLayer";
import { OcrPanel } from "../../features/reading-tools/OcrPanel";
import { ReadingReport } from "../../features/reading-tools/ReadingReport";
import { Pet, type Feed } from "../../features/companion/Pet";
import type { ImageFeed } from "../../features/companion/ai";
import {
  FrameSelection,
  type FrameCrop,
} from "../../features/companion/FrameSelection";
import { useReadingContext } from "../../features/companion/useReadingContext";
import { useReadingClock } from "../../features/statistics/useReadingClock";
import { ReadingDetail } from "../../features/statistics/Statistics";
import { AnnotationLayer } from "../../features/reading-tools/AnnotationLayer";
import {
  MarkCard,
  NoteEditor,
  type Editor,
} from "../../features/reading-tools/AnnotationCards";
import {
  useAnnotations,
  type Annotation,
} from "../../features/reading-tools/annotations";
import { fromPdfRect, toPdfRect } from "../../features/reading-tools/geometry";
import { useReaderViewport } from "./useReaderViewport";
import { useWheelZoom } from "./useWheelZoom";
import {
  matchesShortcut,
  type Shortcuts,
} from "../../features/settings/shortcuts";
import type { Mention } from "../../features/reading-tools/references";
import {
  readingAppearance,
  themes,
  type Theme,
} from "../../features/settings/appearance";
type ReturnPosition = { pdf: Position; flow?: FlowPosition };
export function Preview({
  paper,
  back,
  initialAnchor,
  shortcuts,
  view,
  active = true,
  split = false,
  workspace,
}: {
  paper: Paper;
  back: () => void;
  initialAnchor?: Anchor;
  shortcuts: Shortcuts;
  view?: ReaderView;
  active?: boolean;
  split?: boolean;
  workspace?: () => void;
}) {
  const entry = useRef(view?.point);
  const [reflow, setReflow] = useState(!!entry.current?.flow);
  const [flowFont, setFlowFont] = useState(entry.current?.flowFont ?? 19);
  const [exporting, setExporting] = useState(false);
  const [ocrOpen, setOcrOpen] = useState(false);
  const [report, setReport] = useState<"panel" | "source">();
  const reportSession = useRef<string | undefined>(undefined);
  const [translationSource, setTranslationSource] =
    useState<TranslationSource>();
  const [bilingual, setBilingual] = useState(false);
  const [translation, setTranslation] = useState<{
    group: string;
    records: Translation[];
  }>({ group: "", records: [] });
  const translationViewport = useRef<{ id: string; y: number } | undefined>(
    undefined,
  );
  function markTranslationViewport() {
    const paragraph = reflow ? visibleFlow() : undefined;
    translationViewport.current = paragraph?.dataset.block
      ? {
          id: paragraph.dataset.block,
          y: paragraph.getBoundingClientRect().top,
        }
      : undefined;
  }
  useLayoutEffect(() => {
    const before = translationViewport.current;
    translationViewport.current = undefined;
    if (!before) return;
    const element = root.current?.querySelector<HTMLElement>(
      `.reflow [data-block="${CSS.escape(before.id)}"]`,
    );
    const host = element?.closest<HTMLElement>(".reflow");
    if (host && element)
      host.scrollTop += element.getBoundingClientRect().top - before.y;
  }, [bilingual, translation]);
  function translateSource(selected?: SelectedText, block?: Block) {
    if (!active) return;
    const visible = reflow ? visibleFlow() : undefined;
    setTranslationSource({
      pageIndex: selected?.pageIndex ?? block?.pageIndex ?? page - 1,
      blockId: selected?.blockId ?? block?.id ?? visible?.dataset.block,
      selection: selected,
    });
    if (find) closeFind();
    if (navTab) closeNavigation();
    setMenu(false);
    clearSelection();
  }
  function updateTranslations(group: string, records: Translation[]) {
    markTranslationViewport();
    setBilingual(true);
    setTranslation((old) => ({
      group,
      records: [
        ...(old.group === group
          ? old.records.filter(
              (item) => !records.some((newItem) => newItem.key === item.key),
            )
          : []),
        ...records,
      ],
    }));
  }
  const flowZoomAnchor = useRef<
    { block: HTMLElement; fraction: number; y: number } | undefined
  >(undefined);
  const [find, setFind] = useState(view?.search?.open ?? false);
  const [findBus, setFindBus] = useState<EventBus | null>(null);
  const [findHits, setFindHits] = useState<SearchHit[]>([]);
  const [currentFind, setCurrentFind] = useState<SearchHit>();
  const findTrigger = useRef<HTMLButtonElement>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const [navTab, setNavTab] = useState<NavigationTab>();
  const [bookmarkRequest, setBookmarkRequest] = useState(0);
  const bookmarkSelection = useRef<SelectedText | undefined>(undefined);
  const navTrigger = useRef<HTMLButtonElement>(null);
  const link = useRef<PDFLinkService | null>(null);
  const history = useNavigationHistory(paper.id, view);
  const pendingFind = useRef<{ point?: Snapshot; query: string } | undefined>(
    undefined,
  );
  function visibleFlow() {
    const threshold = paneTop() + 116;
    return Array.from(
      root.current?.querySelectorAll<HTMLElement>(".reflow [data-block]") ?? [],
    ).find((element) => element.getBoundingClientRect().bottom >= threshold);
  }
  function paneTop() {
    return root.current?.getBoundingClientRect().top ?? 0;
  }
  function snapshot(): Snapshot | undefined {
    const position = latest.current;
    if (!position) return;
    const block = reflow ? visibleFlow() : undefined;
    const flow = block?.dataset.block
      ? {
          page: Number(block.dataset.page) + 1,
          block: block.dataset.block,
          offset: block.getBoundingClientRect().top - paneTop(),
        }
      : undefined;
    return {
      pdf: { ...position },
      flow,
      flowFont: reflow ? flowFont : undefined,
    };
  }
  function rememberPositionInView() {
    const current = snapshot();
    if (view && current && (!reflow || current.flow)) view.point = current;
  }
  const rememberPosition = useEffectEvent(rememberPositionInView);
  const reportPdfPage = useEffectEvent((pageNumber: number) => {
    if (!reflow) setPage(pageNumber);
  });
  useLayoutEffect(() => {
    rememberPosition();
  }, [reflow, flowFont]);
  function restoreSnapshot(point: Snapshot) {
    const v = viewer.current;
    if (!v) return;
    navigation.current++;
    const { pdf, flow, flowFont } = point;
    reference.close();
    setHighlight(undefined);
    clearSelection();
    if (v.currentScaleValue !== pdf.zoom) {
      setManualZoom(pdf.zoom !== "page-width");
      v.currentScaleValue = pdf.zoom;
    }
    const number = flow?.page ?? pdf.pageIndex + 1;
    v.scrollPageIntoView({
      pageNumber: number,
      destArray: [null, { name: "XYZ" }, pdf.left, pdf.top, null],
    });
    setPage(number);
    setResumeFlow(flow);
    setFlowEntry((n) => n + 1);
    if (flowFont !== undefined) setFlowFont(flowFont);
    setReflow(!!flow);
  }
  function historyJump(index: number) {
    const point = history.restore(index, snapshot());
    if (point) restoreSnapshot(point);
  }
  function openNavigation(tab: NavigationTab, compose = false) {
    setMenu(false);
    reference.close();
    if (find) closeFind();
    if (!gutter.docked) closeChat.current?.();
    setNavTab(tab);
    if (compose) {
      bookmarkSelection.current ??= selection?.text;
      setBookmarkRequest((n) => n + 1);
    }
  }
  function closeNavigation() {
    setNavTab(undefined);
    setBookmarkRequest(0);
    bookmarkSelection.current = undefined;
    navTrigger.current?.focus({ preventScroll: true });
  }
  function jumpFlow(anchor: Anchor) {
    const paragraph = root.current?.querySelector<HTMLElement>(
      `.reflow [data-block="${CSS.escape(anchor.blockId)}"]`,
    );
    if (paragraph) {
      const container = paragraph.closest<HTMLElement>(".reflow");
      if (container)
        container.scrollTop +=
          paragraph.getBoundingClientRect().top - paneTop() - 122;
    } else {
      setPage(anchor.pageIndex + 1);
      setResumeFlow({
        page: anchor.pageIndex + 1,
        block: anchor.blockId,
        offset: 122,
      });
      setFlowEntry((n) => n + 1);
    }
  }
  function outlineJump(item: OutlineItem) {
    if (item.destination && link.current) {
      history.remember(snapshot(), item.title);
      navigation.current++;
      setHighlight(undefined);
      clearSelection();
      setReflow(false);
      void link.current
        .goToDestination(item.destination)
        .catch(() => setToolError("无法打开目录位置"));
    } else if (item.anchor) {
      if (reflow) {
        history.remember(snapshot(), item.title);
        jumpFlow(item.anchor);
      } else jumpToAnchor(item.anchor, item.title);
    }
  }
  function bookmarkJump(item: Bookmark) {
    if (!item.available) return;
    if (item.needsReview)
      setToolError("书签的文字位置已变更，已打开保存时的原页");
    if (item.anchor && reflow && item.anchor.blockId) {
      history.remember(snapshot(), item.name);
      jumpFlow(item.anchor);
    } else if (item.anchor) jumpToAnchor(item.anchor, item.name);
    else {
      history.remember(snapshot(), item.name, { pdf: item.position });
      restoreSnapshot({ pdf: item.position });
    }
  }
  async function saveBookmark(name: string) {
    const current = snapshot();
    if (!current) throw new Error("请等待原文页面加载完成");
    let selected = bookmarkSelection.current ?? selection?.text;
    if (!selected && reflow) {
      const block = visibleFlow();
      const quote = Array.from(
        block?.querySelector("[data-reflow-text]")?.textContent ?? "",
      )
        .slice(0, 120)
        .join("")
        .trimEnd();
      if (block?.dataset.block && quote) {
        selected = {
          quote,
          blockId: block.dataset.block,
          pageIndex: Number(block.dataset.page),
          startOffset: 0,
          endOffset: Array.from(quote).length,
          regions: [],
        };
      }
    }
    const pageIndex =
      selected?.pageIndex ?? (reflow ? page - 1 : current.pdf.pageIndex);
    const position =
      pageIndex === current.pdf.pageIndex
        ? current.pdf
        : { ...current.pdf, pageIndex, left: 0, top: 0 };
    const save = (selection?: SelectedText) =>
      invoke<Bookmark>("create_bookmark", {
        document: paper.id,
        input: { name, position, selection },
      });
    try {
      return await save(selected);
    } catch (error) {
      if (
        !selected ||
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        error.code !== "INVALID_DOCUMENT"
      )
        throw error;
      setToolError("无法保存文字锚点，书签将定位到原页");
      return save();
    } finally {
      bookmarkSelection.current = undefined;
    }
  }
  const root = useRef<HTMLElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [selection, setSelection] = useState<Capture | null>(null);
  const [highlight, setHighlight] = useState<{
    pageIndex: number;
    regions: Rect[];
  }>();
  const [toolError, setToolError] = useState("");
  const [petHidden, setPetHidden] = useState(false);
  const [framing, setFraming] = useState<false | "text" | "image">(false);
  const [feed, setFeed] = useState<Feed>();
  const [imageFeed, setImageFeed] = useState<ImageFeed>();
  const feedNumber = useRef(0);
  const [indexRequested, setIndexRequested] = useState(false);
  const [editor, setEditor] = useState<Editor>();
  const [chatOpen, setChatOpen] = useState(false);
  const closeChat = useRef<(() => void) | null>(null);
  const [markCard, setMarkCard] = useState<{
    records: Annotation[];
    box: DOMRect;
  }>();
  const [quietMarks, setQuietMarks] = useState(false);
  const reference = useReferencePreview();
  const [returnPosition, setReturnPosition] = useState<ReturnPosition>();
  const [resumeFlow, setResumeFlow] = useState<FlowPosition | undefined>(
    entry.current?.flow,
  );
  const [flowEntry, setFlowEntry] = useState(0);
  const exitReflow = useRef<(() => void) | null>(null);
  const navigation = useRef(0);
  function toggleReflow() {
    reference.close();
    setResumeFlow(undefined);
    if (exitReflow.current) exitReflow.current();
    else setReflow(true);
  }
  function goTo(
    pageIndex: number,
    region: Rect,
    regions: Rect[] = [],
    label?: string,
  ) {
    if (label) history.remember(snapshot(), label);
    setReflow(false);
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    const request = ++navigation.current;
    const view = viewer.current;
    const pageView = view?.getPageView(pageIndex);
    if (!pageView || !view) return;
    const jump = (source: NonNullable<typeof pageView.pdfPage>) => {
      if (viewer.current !== view || request !== navigation.current) return;
      if (!pageView.pdfPage) pageView.setPdfPage(source);
      const viewport = source.getViewport({ scale: 1 });
      const [x, y] = viewport.convertToPdfPoint(
        region.x * viewport.width,
        region.y * viewport.height,
      );
      view.scrollPageIntoView({
        pageNumber: pageIndex + 1,
        destArray: [null, { name: "XYZ" }, x, y, null],
      });
      if (host.current) host.current.scrollTop -= 72;
      setHighlight(regions.length ? { pageIndex, regions } : undefined);
    };
    if (pageView.pdfPage) jump(pageView.pdfPage);
    else
      void view.pdfDocument
        ?.getPage(pageIndex + 1)
        .then(jump)
        .catch(() => {
          if (request === navigation.current)
            setToolError("无法打开引用所在页");
        });
  }
  function original(b?: Block) {
    if (b) goTo(b.pageIndex, b.rect, [], "查看原版位置");
    else setReflow(false);
  }
  function jumpToAnchor(anchor: Anchor, label?: string) {
    reference.close();
    if (anchor.regions[0])
      goTo(anchor.pageIndex, anchor.regions[0], anchor.regions, label);
  }
  function openFind() {
    setMenu(false);
    if (navTab) closeNavigation();
    setFind(true);
    findInput.current?.focus({ preventScroll: true });
  }
  function closeFind() {
    setFind(false);
    if (view?.search) view.search.open = false;
    pendingFind.current = undefined;
    setFindHits([]);
    setCurrentFind(undefined);
    findTrigger.current?.focus({ preventScroll: true });
  }
  function visitFind(hit: SearchHit) {
    const anchor = hit.anchor;
    if (!anchor) return;
    setCurrentFind(hit);
    if (!reflow && (hit.confidence ?? 0) >= 0.55) {
      jumpToAnchor(anchor, `查找 · ${anchor.quote}`);
      return;
    }
    if ((hit.confidence ?? 0) < 0.55) {
      setToolError("该命中所在位置只能在原版核对");
      goTo(
        anchor.pageIndex,
        { x: 0, y: 0, w: 0, h: 0 },
        [],
        `查找 · ${anchor.quote}`,
      );
      return;
    }
    history.remember(snapshot(), `查找 · ${anchor.quote}`);
    jumpFlow(anchor);
  }
  function jumpToReference(
    anchor: Anchor,
    region: Rect | null,
    keepOpen = false,
  ) {
    if (latest.current && !returnPosition) {
      setReturnPosition({
        pdf: { ...latest.current },
        flow: snapshot()?.flow,
      });
    }
    if (!keepOpen) reference.close();
    const target = region ?? anchor.regions[0];
    if (target)
      goTo(
        anchor.pageIndex,
        target,
        region ? [region] : anchor.regions,
        anchor.quote.slice(0, 90) || "文内引用",
      );
  }
  function beginFrame(kind: "text" | "image") {
    clearSelection();
    setToolError("");
    setMenu(false);
    setFraming(kind);
  }
  function previewFrame(crop: FrameCrop | null) {
    setFraming(false);
    const viewport = crop && viewports(crop.pageIndex);
    if (!crop || !viewport) {
      setToolError("请在原版 PDF 页面内框选要显示的图像");
      return;
    }
    const region = fromPdfRect(
      toPdfRect(crop.rect, viewport.current),
      viewport.original,
    );
    closeChat.current?.();
    reference.openPicture({ pageIndex: crop.pageIndex, region }, crop.box);
  }
  function returnToReading() {
    if (!returnPosition || !viewer.current) return;
    navigation.current++;
    reference.close();
    const { pdf: saved, flow } = returnPosition;
    viewer.current.scrollPageIntoView({
      pageNumber: saved.pageIndex + 1,
      destArray: [null, { name: "XYZ" }, saved.left, saved.top, null],
    });
    setPage(flow?.page ?? saved.pageIndex + 1);
    setHighlight(undefined);
    setReturnPosition(undefined);
    setResumeFlow(flow);
    setReflow(!!flow);
  }
  function jumpPage(n: number) {
    if (n !== page) history.remember(snapshot(), `第 ${n} 页`);
    if (viewer.current) viewer.current.currentPageNumber = n;
    setResumeFlow(undefined);
    setFlowEntry((entry) => entry + 1);
  }
  function readSelection() {
    if (root.current && !editor) {
      const captured = captureSelection(root.current, viewports);
      setSelection(captured);
      if (captured) setMarkCard(undefined);
    }
  }
  async function askPet(text: SelectedText) {
    if (!active) return;
    setImageFeed(undefined);
    const token = ++feedNumber.current;
    window.getSelection()?.removeAllRanges();
    setSelection(null);
    setPetHidden(false);
    const anchor = await invoke<Anchor>("selection_anchor", {
      id: paper.id,
      selection: text,
    }).catch(() => null);
    if (token === feedNumber.current) setFeed({ text, anchor, token });
  }
  const host = useRef<HTMLDivElement>(null),
    viewer = useRef<PDFViewer | null>(null);
  const viewports = useCallback((pageIndex: number) => {
    const view = viewer.current?.getPageView(pageIndex);
    if (!view?.pdfPage) return;
    return {
      current: view.viewport,
      original: view.pdfPage.getViewport({ scale: 1 }),
    };
  }, []);
  const [appearance] = useState(readingAppearance);
  const latest = useRef<Position | null>(null),
    themeRef = useRef<Theme>(appearance.theme);
  const [theme, setTheme] = useState<Theme>(appearance.theme),
    [page, setPage] = useState(
      entry.current?.flow?.page ?? (entry.current?.pdf.pageIndex ?? 0) + 1,
    ),
    [pages, setPages] = useState(0),
    [error, setError] = useState(""),
    [bar, setBar] = useState(true),
    [menu, setMenu] = useState(false);
  const [manualZoom, setManualZoom] = useState(false);
  const completePdfFind = useEffectEvent(
    (event: { rawQuery?: string; state: number }, matched: boolean) => {
      const pending = pendingFind.current;
      if (!pending || pending.query !== event.rawQuery || event.state === 3)
        return;
      if (event.state === 1) {
        pendingFind.current = undefined;
        return;
      }
      if (!matched) return;
      pendingFind.current = undefined;
      history.remember(pending.point, `查找 · ${pending.query}`);
    },
  );
  const [showReferences, setShowReferences] = useState(false);
  const readerSettings = useRef<HTMLButtonElement>(null);
  const gutter = useReaderViewport(root, page, reflow);
  function openReference(
    mention: Mention,
    box: DOMRect,
    pin: boolean,
    source?: HTMLElement,
  ) {
    if (editor || framing || (navTab && !pin)) return;
    if (navTab) closeNavigation();
    if (!gutter.docked && chatOpen) {
      if (!pin) return;
      closeChat.current?.();
    }
    reference.open(mention, box, pin, source);
  }
  useEffect(() => {
    if (chatOpen && !gutter.docked) {
      reference.close();
      setNavTab(undefined);
      setBookmarkRequest(0);
      bookmarkSelection.current = undefined;
    }
  }, [chatOpen, gutter.docked]);
  useEffect(() => {
    if (editor) reference.close();
  }, [editor]);
  useEffect(() => {
    if (!reference.shown) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      reference.close(true);
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    document.addEventListener("keydown", dismiss, true);
    return () => document.removeEventListener("keydown", dismiss, true);
  }, [reference.shown]);
  const index = useDocumentIndex(paper.id, indexRequested || reflow);
  const ocr = useOcrPages(paper.id, index.ready);
  const ocrPage = ocr.pages[page - 1];
  const indexedPdf = ocr.pages.some((status) => status.state === "recognized");
  function openOcr() {
    if (!active) return;
    if (find) closeFind();
    if (navTab) closeNavigation();
    setMenu(false);
    reference.close();
    closeChat.current?.();
    setIndexRequested(true);
    setOcrOpen(true);
  }
  function openReport() {
    if (!active || !pet.session) return;
    reportSession.current = pet.session;
    if (find) closeFind();
    if (navTab) closeNavigation();
    setMenu(false);
    setOcrOpen(false);
    setIndexRequested(true);
    reference.close();
    closeChat.current?.();
    setReport("panel");
  }
  async function reportSource(anchor: Anchor, region?: Rect) {
    try {
      const resolved = await invoke<Anchor>("resolve_anchor", { anchor });
      if (resolved.documentId !== paper.id) return false;
      setReport("source");
      if (region)
        goTo(resolved.pageIndex, region, [region], "精读报告的架构图");
      else jumpToAnchor(resolved, "精读报告的原文证据");
      return true;
    } catch {
      return false;
    }
  }
  function refreshOcr() {
    ocr.refresh();
    if (reflow) {
      setResumeFlow(snapshot()?.flow);
      setFlowEntry((value) => value + 1);
    }
  }
  const marks = useAnnotations(paper.id, index.ready);
  function clearSelection() {
    window.getSelection()?.removeAllRanges();
    setSelection(null);
  }
  function jumpMark(record: Annotation) {
    const span = record.spans.find((s) => s.anchor.regions.length > 0);
    if (!span) return;
    const v = viewports(span.anchor.pageIndex);
    const rectangles =
      span.pdfRegions.length && v
        ? span.pdfRegions.map((r) => fromPdfRect(r, v.original))
        : span.anchor.regions;
    setMarkCard(undefined);
    goTo(span.anchor.pageIndex, rectangles[0], rectangles, "已保存批注");
  }
  const mentions = useMentions(paper.id, page - 1, index.ready);
  const otherPageMentions = useMentions(
    paper.id,
    selection?.text.pageIndex ?? 0,
    index.ready && !!selection && selection.text.pageIndex !== page - 1,
  );
  const selectedReference =
    selection &&
    (selection.text.pageIndex === page - 1 ? mentions : otherPageMentions).find(
      (item) =>
        /^(figure|table):/.test(item.key) &&
        selection.text.quote
          .trim()
          .replace(/[.,;。]+$/, "")
          .toLowerCase() === item.label.toLowerCase(),
    );
  const pet = useReadingContext({
    id: paper.id,
    root,
    page,
    reflow,
    indexed: index.ready,
    selectedAnchor: feed?.anchor ?? null,
    enabled: active,
  });
  useReadingClock(pet.session, page, pages > 0 && active);
  useEffect(() => {
    if (active) return;
    setChatOpen(false);
    setMenu(false);
    setNavTab(undefined);
    setFraming(false);
    setTranslationSource(undefined);
    setExporting(false);
    setOcrOpen(false);
    setImageFeed(undefined);
    reference.close();
    // Only dismiss transient panels when focus leaves this document.
  }, [active]);
  useEffect(() => {
    if (!highlight || !host.current) return;
    const node = host.current.querySelector<HTMLElement>(
      `[data-page-number="${highlight.pageIndex + 1}"]`,
    );
    if (!node) return;
    const overlay = document.createElement("div");
    overlay.className = "source-highlight";
    const transform = viewports(highlight.pageIndex);
    for (const source of highlight.regions) {
      const region = transform
        ? fromPdfRect(toPdfRect(source, transform.original), transform.current)
        : source;
      const span = document.createElement("span");
      Object.assign(span.style, {
        left: `${region.x * 100}%`,
        top: `${region.y * 100}%`,
        width: `${region.w * 100}%`,
        height: `${region.h * 100}%`,
      });
      overlay.append(span);
    }
    node.append(overlay);
    const timer = setTimeout(() => overlay.remove(), 3500);
    return () => {
      clearTimeout(timer);
      overlay.remove();
    };
  }, [highlight, viewports]);
  const hide = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function wake() {
    setBar(true);
    clearTimeout(hide.current);
    hide.current = setTimeout(() => setBar(false), 1500);
  }
  useEffect(() => {
    wake();
  }, []);
  const changeTheme = (t: Theme) => {
    setTheme(t);
    themeRef.current = t;
    if (latest.current) latest.current.theme = t;
  };
  const fit = () => {
    if (reflow) {
      setFlowFont(19);
      return;
    }
    setManualZoom(false);
    requestAnimationFrame(() => {
      if (viewer.current) viewer.current.currentScaleValue = "page-width";
    });
  };
  const zoom = (factor: number, origin?: [number, number]) => {
    if (reflow) {
      const desired = flowFont * factor;
      const size = Math.max(15, Math.min(26, Math.round(desired * 10) / 10));
      if (size === flowFont) return desired <= 15 || desired >= 26;
      const y = origin?.[1] ?? paneTop() + 115;
      const block = Array.from(
        root.current?.querySelectorAll<HTMLElement>(".reflow [data-block]") ??
          [],
      ).find((element) => element.getBoundingClientRect().bottom >= y);
      if (block) {
        const box = block.getBoundingClientRect();
        flowZoomAnchor.current = {
          block,
          fraction: Math.max(0, (y - box.top) / Math.max(1, box.height)),
          y,
        };
      }
      setFlowFont(size);
      return true;
    }
    const view = viewer.current;
    if (view?.currentScale) {
      const desired = view.currentScale * factor;
      const next = Math.max(0.25, Math.min(4, Math.round(desired * 100) / 100));
      if (next === view.currentScale) return desired <= 0.25 || desired >= 4;
      setManualZoom(true);
      const pane = root.current?.getBoundingClientRect();
      const localOrigin =
        origin && pane
          ? ([origin[0] - pane.left, origin[1] - pane.top] as [number, number])
          : origin;
      view.updateScale({
        scaleFactor: next / view.currentScale,
        origin: localOrigin,
        drawingDelay: origin ? 90 : undefined,
      });
    }
    return true;
  };
  useLayoutEffect(() => {
    const anchor = flowZoomAnchor.current;
    const scroller = root.current?.querySelector<HTMLElement>(".reflow");
    if (!anchor || !scroller) return;
    flowZoomAnchor.current = undefined;
    const box = anchor.block.getBoundingClientRect();
    scroller.scrollTop += box.top + box.height * anchor.fraction - anchor.y;
  }, [flowFont]);
  useWheelZoom(root, zoom);
  const full = async () => {
    try {
      const w = getCurrentWindow();
      await w.setFullscreen(!(await w.isFullscreen()));
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  useEffect(() => {
    let live = true,
      ready = false;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let saving = Promise.resolve();
    const persist = () => {
      const p = latest.current;
      if (p) {
        const position = { ...p };
        saving = saving
          .then(() =>
            invoke<void>("save_reading_progress", { id: paper.id, position }),
          )
          .catch((e) => {
            if (live) setError(errorMessage(e));
          });
      }
    };
    const loading = loadPaper(paper, (s) => {
      if (live) setError(s);
    });
    loading.onPassword = () => {
      if (live) setError("此 PDF 需要密码，请导入已解锁副本");
      void loading.destroy();
    };
    async function open() {
      const [doc, saved, mod] = await Promise.all([
        loading.promise,
        invoke<Position | null>("get_reading_progress", { id: paper.id }),
        import("pdfjs-dist/web/pdf_viewer.mjs"),
      ]);
      const previous = entry.current?.pdf ?? saved;
      if (!live || !host.current) return;
      const bus = new mod.EventBus();
      const linkService = new mod.PDFLinkService({ eventBus: bus });
      const findController = new mod.PDFFindController({
        linkService,
        eventBus: bus,
        delay: 200,
      });
      const options = {
        container: host.current,
        eventBus: bus,
        linkService,
        findController,
        removePageBorders: true,
        annotationMode: 0,
        maxCanvasPixels: 8000000,
        abortSignal: abort.signal,
      };
      const v = new mod.PDFViewer(options);
      linkService.setViewer(v);
      linkService.setDocument(doc);
      link.current = linkService;
      viewer.current = v;
      setPdf(doc);
      setFindBus(bus);
      setPages(doc.numPages);
      bus.on("pagesinit", () => {
        setManualZoom(!!previous && !isNaN(Number(previous.zoom)));
        v.currentScaleValue = previous?.zoom ?? "page-width";
        if (previous) {
          changeTheme(previous.theme);
          v.scrollPageIntoView({
            pageNumber: Math.min(doc.numPages, previous.pageIndex + 1),
            destArray: [
              null,
              { name: "XYZ" },
              previous.left,
              previous.top,
              null,
            ],
          });
        }
        ready = true;
        if (initialAnchor && !entry.current) {
          void invoke<Anchor>("resolve_anchor", { anchor: initialAnchor })
            .then((anchor) => {
              if (live) jumpToAnchor(anchor);
            })
            .catch(() => {
              if (live) setToolError("此条目的原文位置已无法可靠定位");
            });
        }
      });
      bus.on("pagechanging", (e: { pageNumber: number }) =>
        reportPdfPage(e.pageNumber),
      );
      bus.on(
        "updatefindcontrolstate",
        (event: { rawQuery?: string; state: number }) => {
          const match = findController.selected;
          completePdfFind(
            event,
            !!match && match.pageIdx >= 0 && match.matchIdx >= 0,
          );
        },
        { signal: abort.signal },
      );
      bus.on("textlayerrendered", () => setIndexRequested(true), {
        once: true,
      });
      let width = host.current.clientWidth;
      const resize = new ResizeObserver(() => {
        const container = host.current;
        if (!ready || !container || container.clientWidth === width) return;
        width = container.clientWidth;
        if (v.currentScaleValue === "page-width")
          v.currentScaleValue = "page-width";
      });
      resize.observe(host.current);
      abort.signal.addEventListener("abort", () => resize.disconnect(), {
        once: true,
      });
      bus.on(
        "updateviewarea",
        (e: {
          location: { pageNumber: number; top: number; left: number };
        }) => {
          if (!ready || !live) return;
          latest.current = {
            pageIndex: e.location.pageNumber - 1,
            top: e.location.top,
            left: e.location.left,
            zoom: v.currentScaleValue,
            theme: themeRef.current,
          };
          rememberPosition();
          clearTimeout(timer);
          timer = setTimeout(persist, 200);
        },
      );
      v.setDocument(doc);
    }
    void open().catch((e) => {
      if (live) setError(errorMessage(e));
    });
    return () => {
      live = false;
      clearTimeout(timer);
      clearTimeout(hide.current);
      persist();
      abort.abort();
      viewer.current?.cleanup();
      viewer.current = null;
      link.current = null;
      void loading.destroy();
    };
    // Reader sessions remount when the paper changes.
  }, [paper, initialAnchor]);
  const readerKey = useEffectEvent((e: KeyboardEvent) => {
    if (!active || e.defaultPrevented || report === "panel") return;
    if (matchesShortcut(e, shortcuts.fullscreen)) {
      e.preventDefault();
      if (!e.repeat) void full();
    } else if (e.key === "Escape") {
      if (ocrOpen) {
        setOcrOpen(false);
        return;
      }
      if (navTab) {
        closeNavigation();
        return;
      }
      if (find) {
        closeFind();
        return;
      }
      if (selection) {
        clearSelection();
        return;
      }
      setMenu(false);
      setFraming(false);
      void getCurrentWindow()
        .setFullscreen(false)
        .catch(() => {});
    } else if (matchesShortcut(e, shortcuts.settings)) {
      e.preventDefault();
      if (!e.repeat) setMenu((open) => !open);
    } else if (matchesShortcut(e, shortcuts.reflow)) {
      e.preventDefault();
      if (!e.repeat) {
        setFraming(false);
        toggleReflow();
      }
    } else if (matchesShortcut(e, shortcuts.zoomIn)) {
      e.preventDefault();
      zoom(1.25);
    } else if (matchesShortcut(e, shortcuts.zoomOut)) {
      e.preventDefault();
      zoom(0.8);
    } else if (matchesShortcut(e, shortcuts.fit)) {
      e.preventDefault();
      if (!e.repeat) fit();
    } else if (matchesShortcut(e, "Ctrl+KeyF")) {
      e.preventDefault();
      if (!e.repeat) openFind();
    }
  });
  useEffect(() => {
    const key = (event: KeyboardEvent) => readerKey(event);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  return (
    <main
      ref={root}
      className={
        "reading editorial theme-" +
        theme +
        (manualZoom ? " manual-zoom" : "") +
        (appearance.reduceMotion ? " reduce-motion" : "")
      }
      onPointerMove={(event) => {
        if (event.clientY < paneTop() + 70) wake();
      }}
      onFocus={(e) => {
        if (e.target.closest(".reading-toolbar")) wake();
      }}
      onPointerUp={(event) => {
        if (!(
          event.target instanceof Element &&
          event.target.closest(
            ".reading-popover,.companion,.annotation-edge,.annotation-feedback,.document-find,.reader-navigation",
          )
        ))
          readSelection();
      }}
      onKeyUp={(event) => {
        if (event.shiftKey && event.key.startsWith("Arrow")) readSelection();
      }}
      onScrollCapture={(event) => {
        if (
          event.target === host.current ||
          (event.target instanceof Element && event.target.matches(".reflow"))
        ) {
          rememberPositionInView();
          setSelection(null);
          reference.leave();
        }
      }}
    >
      <div
        className={"pdf-host" + (reflow ? " behind-reflow" : "")}
        aria-hidden={reflow}
        ref={host}
        onPointerMove={(e) => {
          if (!mentions.length || e.buttons) return;
          const hit = referenceUnderPointer(
            e.target,
            e.clientX,
            e.clientY,
            mentions,
          );
          if (hit) openReference(hit.mention, hit.box, false);
          else reference.leave();
        }}
        onPointerLeave={reference.leave}
        onClick={(e) => {
          if (window.getSelection()?.isCollapsed === false) return;
          const hit = referenceUnderPointer(
            e.target,
            e.clientX,
            e.clientY,
            mentions,
          );
          if (hit)
            openReference(
              hit.mention,
              hit.box,
              true,
              readerSettings.current ?? undefined,
            );
        }}
      >
        <div className="pdfViewer" />
      </div>
      {!reflow &&
        ocr.pages
          .filter(
            (status) =>
              status.state === "recognized" &&
              Math.abs(status.pageIndex - page + 1) <= 2,
          )
          .map((status) => (
            <OcrLayer
              key={status.pageIndex}
              id={paper.id}
              status={status}
              host={host}
              viewports={viewports}
              revision={ocr.version}
            />
          ))}
      {reflow && (
        <Reflow
          key={flowEntry}
          exitRef={exitReflow}
          ready={index.ready}
          indexMessage={index.message}
          onReference={openReference}
          leaveReference={reference.leave}
          id={paper.id}
          page={page}
          pages={pages}
          resume={resumeFlow}
          font={flowFont}
          setFont={setFlowFont}
          findHits={findHits}
          currentFind={currentFind}
          translations={bilingual ? translation.records : undefined}
          translateBlock={(block) => translateSource(undefined, block)}
          initialY={(() => {
            const el = host.current?.querySelector<HTMLElement>(
              `[data-page-number="${page}"]`,
            );
            return el
              ? Math.max(
                  0,
                  (80 - el.getBoundingClientRect().top) / el.clientHeight,
                )
              : 0;
          })()}
          original={original}
          jump={jumpPage}
          onPage={(n) => {
            if (viewer.current) viewer.current.currentPageNumber = n;
          }}
        />
      )}
      <header
        className={
          "reading-toolbar " + (bar || menu || find || navTab ? "shown" : "")
        }
      >
        <button onClick={back}>← 返回书架</button>
        <button
          aria-label="阅读后退"
          title="阅读后退"
          disabled={history.cursor <= 0}
          onClick={() => historyJump(history.cursor - 1)}
        >
          ←
        </button>
        <button
          aria-label="阅读前进"
          title="阅读前进"
          disabled={history.cursor >= history.entries.length - 1}
          onClick={() => historyJump(history.cursor + 1)}
        >
          →
        </button>
        <button
          disabled={!pages}
          onClick={() => {
            setFraming(false);
            toggleReflow();
          }}
        >
          {reflow ? "原版" : "重排"}
        </button>
        <span className="reader-title" title={paper.title}>
          {paper.title}
        </span>
        <button
          className="reader-find-trigger"
          ref={findTrigger}
          aria-expanded={find}
          onClick={find ? closeFind : openFind}
        >
          查找
        </button>
        <button
          ref={navTrigger}
          aria-expanded={!!navTab}
          onClick={() =>
            navTab ? closeNavigation() : openNavigation("outline")
          }
        >
          导航
        </button>
        <button
          title="中英双语"
          aria-label="中英双语"
          disabled={!pet.session}
          aria-pressed={bilingual && reflow}
          onClick={() => {
            if (bilingual && reflow) {
              markTranslationViewport();
              setBilingual(false);
            } else if (reflow && translation.records.length) {
              markTranslationViewport();
              setBilingual(true);
            } else translateSource();
          }}
        >
          中 / EN
        </button>
        <button
          aria-label="新增书签"
          title="新增书签"
          onPointerDown={() => {
            bookmarkSelection.current = selection?.text;
          }}
          onClick={() => openNavigation("bookmarks", true)}
        >
          ☆
        </button>
        <button
          ref={readerSettings}
          aria-expanded={menu}
          onClick={() => {
            if (find) closeFind();
            if (navTab) closeNavigation();
            setMenu(!menu);
            setShowReferences(false);
          }}
        >
          阅读设置
        </button>
        <progress
          aria-label="阅读进度"
          max={pages || 1}
          value={pages ? page : 0}
        />
      </header>
      {find && (
        <DocumentFind
          id={paper.id}
          input={findInput}
          bus={findBus}
          reflow={reflow}
          indexedPdf={indexedPdf}
          ready={index.ready}
          active={active}
          draft={view?.search}
          onDraft={(draft) => {
            if (view) view.search = draft;
          }}
          close={closeFind}
          visit={visitFind}
          beforePdfVisit={(query) => {
            pendingFind.current = { point: snapshot(), query };
          }}
          showHits={(hits) => {
            setFindHits(hits);
            if (!hits.length) setCurrentFind(undefined);
          }}
        />
      )}
      {navTab && (
        <ReaderNavigation
          document={paper.id}
          pdf={pdf}
          tab={navTab}
          select={setNavTab}
          startBookmark={bookmarkRequest}
          page={page}
          ready={index.ready}
          indexMessage={index.message}
          entries={history.entries}
          cursor={history.cursor}
          keepHistory={history.keep}
          historyError={history.error}
          changeKeepHistory={history.changeKeep}
          close={closeNavigation}
          outlineJump={outlineJump}
          bookmarkJump={bookmarkJump}
          historyJump={historyJump}
          save={saveBookmark}
        />
      )}
      {translationSource && pet.session && (
        <TranslationDialog
          sessionId={pet.session}
          source={translationSource}
          close={() => setTranslationSource(undefined)}
          update={updateTranslations}
          clear={() => {
            markTranslationViewport();
            setTranslation({ group: "", records: [] });
          }}
        />
      )}
      {exporting && (
        <AnnotatedExport
          document={paper.id}
          close={() => setExporting(false)}
        />
      )}
      {active && ocrOpen && pet.session && (
        <OcrPanel
          session={pet.session}
          page={page}
          total={pages}
          pages={ocr.pages}
          ready={index.ready}
          refresh={refreshOcr}
          close={() => setOcrOpen(false)}
        />
      )}
      {report && reportSession.current && (
        <ReadingReport
          title={paper.title}
          total={pages}
          ready={index.ready}
          message={index.message}
          session={pet.session ?? reportSession.current}
          pdf={pdf}
          picture={
            imageFeed?.image && {
              pageIndex: imageFeed.image.pageIndex,
              region: imageFeed.image.region,
            }
          }
          visible={active && report === "panel"}
          close={() => setReport(undefined)}
          jump={reportSource}
          onDirty={(dirty) => {
            if (view) view.draft = dirty;
          }}
        />
      )}
      {active && report === "source" && (
        <button
          className="report-return quiet"
          onClick={() => setReport("panel")}
        >
          返回精读报告
        </button>
      )}
      <output
        className="reader-position"
        aria-label={reflow ? "重排页码" : "原版页码"}
      >
        {pages ? page + " / " + pages : "正在打开…"}
      </output>
      {active &&
        !ocrOpen &&
        !menu &&
        !editor &&
        !framing &&
        ocrPage &&
        ocrPage.state !== "native" &&
        (ocrPage.state !== "recognized" ||
          (ocrPage.confidence ?? 0) < 0.55) && (
          <button
            className="ocr-entry quiet"
            disabled={!pet.session}
            onClick={openOcr}
          >
            {ocrPage.state === "recognized"
              ? "OCR 置信度低 · 核对原图"
              : "扫描页 · 本地 OCR"}
          </button>
        )}
      {returnPosition && (
        <button className="reference-return" onClick={returnToReading}>
          返回阅读位置
        </button>
      )}
      {menu && (
        <section className="reader-menu">
          <h2>{paper.title}</h2>
          <ReadingDetail
            id={paper.id}
            jump={(n) => {
              jumpPage(n);
              setMenu(false);
            }}
          />
          <div className="actions">
            {workspace && (
              <button
                onClick={() => {
                  setMenu(false);
                  workspace();
                }}
              >
                文献标签与对照
              </button>
            )}
            <button onClick={() => zoom(0.8)}>缩小</button>
            <button disabled={!pet.session} onClick={openOcr}>
              识别扫描页
            </button>
            <button onClick={() => zoom(1.25)}>放大</button>
            <button onClick={fit}>
              {reflow ? "恢复默认字号" : "适应宽度"}
            </button>
            <button
              onClick={() => {
                if (viewer.current)
                  viewer.current.pagesRotation =
                    (viewer.current.pagesRotation + 90) % 360;
              }}
            >
              旋转 90°
            </button>
            <button
              aria-pressed={quietMarks}
              onClick={() => setQuietMarks(!quietMarks)}
            >
              隐藏页边批注
            </button>
            <button onClick={full}>全屏</button>
            <button
              onClick={() => {
                setMenu(false);
                setExporting(true);
              }}
            >
              导出带标注 PDF
            </button>
            {!reflow && mentions.length > 0 && (
              <button
                onClick={() => setShowReferences(!showReferences)}
                aria-expanded={showReferences}
              >
                本页引用
              </button>
            )}
            {!reflow && (
              <>
                <button onClick={() => beginFrame("text")}>框选文字</button>
                <button onClick={() => beginFrame("image")}>框选图像</button>
              </>
            )}
            <label>
              跳页{" "}
              <input
                type="number"
                min="1"
                max={pages}
                value={page}
                onChange={(e) => {
                  if (
                    viewer.current &&
                    +e.target.value >= 1 &&
                    +e.target.value <= pages
                  )
                    jumpPage(+e.target.value);
                }}
              />
            </label>
            <label>
              主题{" "}
              <select
                value={theme}
                onChange={(e) => changeTheme(e.target.value as Theme)}
              >
                {themes.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            {petHidden && (
              <button onClick={() => setPetHidden(false)}>显示伴读宠物</button>
            )}
          </div>
          {menu && !reflow && showReferences && (
            <ul className="reader-references">
              {Array.from(
                new Map(
                  mentions.map((mention) => [mention.key, mention]),
                ).values(),
              ).map((mention) => (
                <li key={mention.key}>
                  <button
                    onClick={(event) => {
                      openReference(
                        mention,
                        event.currentTarget.getBoundingClientRect(),
                        true,
                        readerSettings.current ?? undefined,
                      );
                      setMenu(false);
                    }}
                  >
                    {mention.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {framing === "text" && (
        <FrameSelection
          cancel={() => setFraming(false)}
          complete={(capture) => {
            setFraming(false);
            setSelection(capture);
            if (!capture)
              setToolError("这个区域没有可选文字，请在有文字的页面重试");
          }}
        />
      )}
      {framing === "image" && (
        <FrameSelection
          kind="image"
          cancel={() => setFraming(false)}
          complete={previewFrame}
          browse={(x, y, mode) => {
            const frame = host.current;
            if (frame) {
              const unit =
                mode === 1 ? 16 : mode === 2 ? frame.clientHeight : 1;
              frame.scrollBy(x * unit, y * unit);
            }
          }}
        />
      )}
      {selection && (
        <SelectionTools
          key={JSON.stringify(selection.text)}
          id={paper.id}
          translate={pet.session ? translateSource : undefined}
          selected={selection}
          pane={root.current?.getBoundingClientRect()}
          ask={active ? (text) => void askPet(text) : undefined}
          close={clearSelection}
          previewVisual={
            selectedReference
              ? {
                  label: selectedReference.key.startsWith("table:")
                    ? "查看表格"
                    : "查看图像",
                  open: () => {
                    openReference(selectedReference, selection.box, true);
                    clearSelection();
                  },
                }
              : undefined
          }
          highlight={(color) =>
            void marks
              .create(selection.spans ?? [{ selection: selection.text }], color)
              .then((saved) => {
                if (saved) clearSelection();
              })
          }
          annotate={() => {
            setMarkCard(undefined);
            setEditor({ capture: selection, box: selection.box });
            clearSelection();
          }}
        />
      )}
      <AnnotationLayer
        root={root}
        records={marks.records}
        page={page}
        reflow={reflow}
        viewports={viewports}
        open={(records, box) => {
          if (!editor) {
            clearSelection();
            setMarkCard({ records, box });
          }
        }}
        compact={chatOpen}
        quiet={quietMarks}
      />
      {markCard && (
        <MarkCard
          {...markCard}
          pane={root.current?.getBoundingClientRect()}
          close={() => setMarkCard(undefined)}
          edit={(record) => {
            setEditor({ record, box: markCard.box });
            setMarkCard(undefined);
          }}
          choose={(record, color) =>
            void marks.amend(record, color).then((saved) => {
              if (saved) setMarkCard(undefined);
            })
          }
          remove={(record) =>
            void marks.remove(record.id).then((saved) => {
              if (saved) setMarkCard(undefined);
            })
          }
          jump={jumpMark}
        />
      )}
      {editor && (
        <NoteEditor
          source={editor}
          pane={root.current?.getBoundingClientRect()}
          onDirty={(dirty) => {
            if (view) view.draft = dirty;
          }}
          close={() => {
            if (view) view.draft = false;
            setEditor(undefined);
          }}
          busy={marks.pending}
          save={(note) =>
            "record" in editor
              ? marks.amend(editor.record, undefined, note)
              : marks.create(
                  editor.capture.spans ?? [{ selection: editor.capture.text }],
                  undefined,
                  note,
                )
          }
        />
      )}
      {marks.status && (
        <div className="annotation-feedback reading-popover" role="status">
          {marks.status}{" "}
          {marks.undo && (
            <button onClick={() => void marks.revert()}>撤销</button>
          )}
          <button aria-label="关闭标记提示" onClick={marks.dismiss}>
            ×
          </button>
        </div>
      )}
      {reference.shown && (
        <ReferencePreview
          key={reference.shown.key}
          id={paper.id}
          trigger={reference.shown}
          fixed={reference.fixed}
          pdf={pdf}
          close={() => reference.close(true)}
          jump={jumpToReference}
          frame={(anchor) => {
            jumpToReference(anchor, null);
            beginFrame("image");
          }}
          hold={reference.hold}
          leave={reference.leave}
          pin={reference.pin}
          cache={reference.cache}
          docked={gutter.docked}
          gutter={gutter.left}
          pane={root.current?.getBoundingClientRect()}
          reviewImage={
            active
              ? (image) => {
                  ++feedNumber.current;
                  setFeed(undefined);
                  setPetHidden(false);
                  reference.close();
                  setImageFeed(image);
                }
              : undefined
          }
        />
      )}
      {toolError && (
        <output className="selection-count" role="status">
          {toolError}
        </output>
      )}
      {active && (
        <Pet
          context={pet.context}
          onExpanded={setChatOpen}
          suspended={
            !!editor ||
            !!framing ||
            ocrOpen ||
            report === "panel" ||
            (split && (!!navTab || !!reference.shown))
          }
          closeRef={closeChat}
          openReport={openReport}
          jump={(anchor) => {
            void invoke<Anchor>("resolve_anchor", { anchor })
              .then((resolved) => jumpToAnchor(resolved, "金毛回答的原文证据"))
              .catch(() => setToolError("这条对话引用的原文位置已不可用"));
          }}
          session={pet.session}
          shortcut={shortcuts.pet}
          feed={feed}
          imageFeed={imageFeed}
          hidden={petHidden}
          setHidden={setPetHidden}
          removeFeed={() => {
            ++feedNumber.current;
            setFeed(undefined);
          }}
          removeImage={() => setImageFeed(undefined)}
        />
      )}
      {error && (
        <aside className="reader-error" role="alert">
          {error} <button onClick={back}>返回书架</button>
        </aside>
      )}
    </main>
  );
}
