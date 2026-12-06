import { readerFixture } from "./reader-fixture.mjs";
import { checkReaderRefinements } from "./reader-refinements.mjs";
// Run with the CDP URL of the dedicated CloudeaReader debug process.
import assert from "node:assert/strict";
import { mkdtemp, writeFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
const base = process.argv[2];
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base ?? ""))
  throw Error("Expected a loopback debug URL");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(read) {
  const start = Date.now();
  while (Date.now() - start < 30000) {
    const value = await read();
    if (value) return value;
    await delay(150);
  }
  throw Error("Desktop smoke check timed out");
}
const target = await waitFor(async () => {
  try {
    return (await (await fetch(base + "/json/list")).json()).find(
      (t) => t.type === "page" && /tauri\.localhost/.test(t.url),
    );
  } catch {
    return false;
  }
});
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
let id = 0;
const pending = new Map();
ws.onmessage = ({ data }) => {
  const msg = JSON.parse(data);
  const cb = pending.get(msg.id);
  if (cb) {
    pending.delete(msg.id);
    msg.error
      ? cb.reject(Error(cb.method + ": " + msg.error.message))
      : cb.resolve(msg.result);
  }
};
function send(method, params) {
  return new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject, method });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function read(expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
  });
  if (result.exceptionDetails)
    throw Error(
      result.exceptionDetails.exception?.description ??
        result.exceptionDetails.text,
    );
  return result.result.value;
}
async function ipc(command, args) {
  const result = await send("Runtime.evaluate", {
    expression: `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify(args)})`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails)
    throw Error(command + ": " + result.exceptionDetails.text);
  return result.result.value;
}
async function capture(name) {
  if (process.env.CLOUDEA_UI_SCREENSHOTS !== "1") return;
  const snapshot = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(
    `.runtime/ui-v3-${name}.png`,
    Buffer.from(snapshot.data, "base64"),
  );
}
desktopRun: try {
  const click = async (label, scope = "document") => {
    const expr = `[...${scope}.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(label)} && !b.disabled)`;
    await waitFor(() => read(`Boolean(${expr})`));
    await read(`${expr}.click()`);
  };
  const mode = process.argv[4] ?? "full";
  const key =
    mode === "full"
      ? "Cloudea-smoke-" + randomUUID()
      : "Cloudea-upgrade-fixture";
  const dir = await mkdtemp(path.join(tmpdir(), "cloudea-shelf-"));
  const file = path.join(dir, key + ".pdf");
  const sample = readerFixture(key, mode === "refinements");
  await writeFile(file, sample, "latin1");
  try {
    const card = `[...document.querySelectorAll('article')].find(a=>a.querySelector('h2')?.textContent===${JSON.stringify(key)})`;
    for (let pass = 0; mode !== "upgrade" && pass < 2; pass++) {
      await click("＋ 导入文献");
      await click("选择本地 PDF");
      execFileSync(
        "python",
        ["scripts/select-test-pdf.py", process.argv[3], file],
        { timeout: 15000 },
      );
      await waitFor(() =>
        read(
          `Boolean(${card}) && document.body.innerText.includes('${pass ? "该文献已在书架中" : "已加入书架"}')`,
        ),
      );
    }
    await waitFor(() => read(`Boolean(${card})`));
    if (mode === "full") {
      const parent = await ipc("save_folder", {
        id: null,
        name: "Research fixture",
        parentId: null,
      });
      const child = await ipc("save_folder", {
        id: null,
        name: "Nested fixture",
        parentId: parent,
      });
      const tag = await ipc("save_library_tag", {
        id: null,
        name: "Peer review",
        color: "sage",
      });
      const second = await ipc("save_library_tag", {
        id: null,
        name: "Methods fixture",
        color: null,
      });
      const {
        papers: [paper],
      } = await ipc("query_library", {
        query: {
          scope: "all",
          tagIds: [],
          sort: "recent",
          search: key,
          offset: 0,
        },
      });
      await ipc("organize_documents", {
        request: {
          ids: [paper.id],
          moveFolder: true,
          folderId: child,
          addTags: [tag, second],
          removeTags: [],
        },
      });
      const result = await ipc("query_library", {
        query: {
          scope: parent,
          tagIds: [tag, second],
          sort: "recent",
          search: key,
          offset: 0,
        },
      });
      assert.equal(result.total, 1);
      assert.equal(result.papers[0].folderId, child);
      await ipc("delete_folder", { id: parent });
      await ipc("delete_folder", { id: child });
      await ipc("delete_library_tag", { id: tag });
      await ipc("delete_library_tag", { id: second });
      console.log(
        "Nested collections, two-tag AND query and preserved PDF passed",
      );
    }
    if (mode === "refinements") {
      await checkReaderRefinements({ read, send, waitFor, click, ipc, card });
      break desktopRun;
    }
    const started = performance.now();
    await click("打开原文", card);
    await waitFor(() =>
      read(
        `document.body.innerText.includes('${mode === "upgrade" ? "64" : "1"} / 128') && document.querySelector('.pdfViewer canvas')?.width>0`,
      ),
    );
    await waitFor(() =>
      read(
        "document.querySelector('.pdfViewer .textLayer')?.textContent.includes('Reading in context')",
      ),
    );
    console.log(
      "10 MiB / 128 pages, first text layer (ms):",
      Math.round(performance.now() - started),
    );
    if (mode === "upgrade") {
      console.log("Reopened previous-version encrypted PDF at saved page 64");
      break desktopRun;
    }
    if (mode === "seed") {
      await read(
        "document.querySelector('.pdfViewer .page[data-page-number=\"64\"]').scrollIntoView()",
      );
      await waitFor(() => read("document.body.innerText.includes('64 / 128')"));
      await delay(500);
      await click("← 返回书架");
      console.log("Saved previous-version encrypted PDF at page 64");
      break desktopRun;
    }
    assert.equal(
      await read("document.querySelector('.companion').dataset.petState"),
      "idle",
    );
    assert.ok(await read("!document.querySelector('.pet-bubble')"));
    await waitFor(() =>
      read(
        "Number(document.querySelector('.companion').dataset.viewportBlocks)>0",
      ),
    );
    await send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    assert.equal(
      await read(
        "getComputedStyle(document.querySelector('.pet-body img')).animationName",
      ),
      "none",
    );
    await send("Emulation.setEmulatedMedia", { features: [] });
    await read(`(()=>{
      const node=[...document.querySelectorAll('.page[data-page-number="1"] .textLayer span')].find(e=>e.textContent.startsWith('Reading')&&e.firstChild?.nodeType===3);
      const r=document.createRange();r.setStart(node.firstChild,0);r.setEnd(node.firstChild,7);
      getSelection().removeAllRanges();getSelection().addRange(r);
      node.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
    })()`);
    await click("高光");
    await read(
      "document.querySelector('button[aria-label=浅玫瑰高光]').click()",
    );
    await waitFor(() =>
      read("!!document.querySelector('.annotation-paint [data-color=rose]')"),
    );
    await click("阅读设置");
    await click("旋转 90°");
    await waitFor(() =>
      read(
        "(()=>{const r=document.querySelector('.annotation-paint [data-color=rose]')?.getBoundingClientRect();return !!r && r.height>r.width})()",
      ),
    );
    for (let i = 0; i < 3; i++) await click("旋转 90°");
    await waitFor(() =>
      read(
        "(()=>{const r=document.querySelector('.annotation-paint [data-color=rose]')?.getBoundingClientRect();return !!r && r.width>r.height})()",
      ),
    );
    await click("撤销");
    await waitFor(() =>
      read("!document.querySelector('.annotation-paint [data-mark]')"),
    );
    await click("框选文字");
    const box = await read(`(()=>{
      const layer=document.querySelector('.page[data-page-number="1"] .textLayer');
      const span=[...layer.querySelectorAll('span')].find(node=>node.firstChild?.nodeType===3 && node.textContent.startsWith('Reading'));
      const run=document.createRange();run.setStart(span.firstChild,0);run.setEnd(span.firstChild,7);
      const r=run.getBoundingClientRect();return [r.left-3,r.top-3,r.right+3,r.bottom+3];
    })()`);
    for (const [type, x, y, buttons] of [
      ["mousePressed", box[0], box[1], 1],
      ["mouseMoved", box[2], box[3], 1],
      ["mouseReleased", box[2], box[3], 0],
    ]) {
      await send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons,
        clickCount: 1,
      });
    }
    await click("问金毛");
    await waitFor(() =>
      read(
        "document.querySelector('.pet-attachment blockquote')?.textContent==='Reading'",
      ),
    );
    await click("移除选区");
    await read(
      "document.querySelector('.pet-bubble button[aria-label]').click()",
    );
    await click("阅读设置");
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1.5,
      mobile: false,
    });
    for (let i = 0; i < 4; i++) await click("缩小");
    await read(`document.querySelector('.pdf-host').scrollTop=0`);
    await waitFor(() =>
      read(
        `[1,2].every(n => document.querySelector('.page[data-page-number="'+n+'"] .textLayer')?.textContent.includes("Reading"))`,
      ),
    );
    await delay(300);
    await read(`(() => {
      const line = n => [...document.querySelectorAll('.page[data-page-number="'+n+'"] .textLayer span')]
        .find(span => span.firstChild?.nodeType === 3 && span.textContent.startsWith("Reading"));
      const first = line(1), next = line(2);
      const range = document.createRange();
      range.setStart(first.firstChild, 11);
      range.setEnd(next.firstChild, 7);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      next.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    })()`);
    await delay(100);
    if (!(await read("!!document.querySelector('.selection-tools')"))) {
      throw Error(
        "Cross-page PDF selection was not captured: " +
          JSON.stringify(
            await read(`(() => {
        const selected=getSelection(), r=selected.rangeCount && selected.getRangeAt(0);
        return { selected: selected.toString(), scroll: document.querySelector('.pdf-host').scrollTop,
          pages: [...document.querySelectorAll('.page')].slice(0,2).map(e=>e.getBoundingClientRect().toJSON()),
          fragments: r && [...r.getClientRects()].map(e=>e.toJSON()) };
      })()`),
          ),
      );
    }
    await click("高光");
    await read(
      "document.querySelector('button[aria-label=鼠尾草高光]').click()",
    );
    await waitFor(() =>
      read(
        "document.querySelectorAll('.annotation-paint [data-mark]').length===2",
      ),
    );
    const multi = await ipc("list_annotations", {
      document: (await ipc("list_documents", {})).find(
        (paper) => paper.title === key,
      ).id,
    });
    assert.deepEqual(
      multi[0].spans.map((item) => item.anchor.pageIndex),
      [0, 1],
    );
    await click("撤销");
    await waitFor(() =>
      read("!document.querySelector('.annotation-paint [data-mark]')"),
    );
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await click("适应宽度");
    await delay(500);
    await click("阅读设置");
    console.log(
      "Cross-page PDF highlighter persisted separate coordinates at WebView DPR 1.5",
    );
    await read(
      "document.querySelector('.pdfViewer .page[data-page-number=\"64\"]').scrollIntoView()",
    );
    await waitFor(() => read("document.body.innerText.includes('64 / 128')"));
    assert.ok(
      await read("document.querySelectorAll('.pdfViewer canvas').length<20"),
    );
    await delay(400);
    await click("重排");
    await waitFor(() =>
      read(
        "document.querySelector('.reflow article')?.textContent.includes('Robustness is shown in Table I.')",
      ),
    );
    await waitFor(() =>
      read(
        "document.querySelector('.reference-link')?.textContent==='Table I'",
      ),
    );
    const viewport = (width, height, deviceScaleFactor = 1) =>
      send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor,
        mobile: false,
      });
    const geometry = (selector, scrollSelector = ".reflow") =>
      read(`(()=> {
        const r=document.querySelector('${selector}').getBoundingClientRect();
        return [r.x,r.width,document.querySelector('${scrollSelector}').scrollTop];
      })()`);
    const renderedReference =
      "document.querySelector('.reference-card canvas:not([hidden])')?.width>100";
    for (const [width, height] of [
      [1440, 900],
      [1280, 800],
      [1180, 760],
      [1000, 760],
      [800, 560],
    ]) {
      const wide = width >= 1180;
      await viewport(width, height);
      await delay(200);
      const before = await geometry(".reflow article");
      await read("document.querySelector('.reference-link').focus()");
      await waitFor(() =>
        read(
          wide
            ? renderedReference
            : "!!document.querySelector('.reference-peek')",
        ),
      );
      if (!wide) await click("查看 Table I");
      await waitFor(() => read(renderedReference));
      if (wide) await click("固定");
      const bounds = await geometry(".reference-card");
      assert.deepEqual(await geometry(".reflow article"), before);
      assert.equal(
        await read("document.querySelector('.reference-card').dataset.docked"),
        String(wide),
      );
      if (wide)
        assert.ok(
          bounds[0] + bounds[1] <= before[0],
          "left card must stay outside text",
        );
      await read("document.querySelector('.pet-body').click()");
      await waitFor(() => read("!!document.querySelector('.pet-bubble')"));
      assert.deepEqual(await geometry(".reflow article"), before);
      if (wide) {
        const chat = await geometry(".pet-bubble");
        assert.ok(
          chat[0] >= before[0] + before[1],
          "AI panel must stay outside text",
        );
        assert.ok(await read("!!document.querySelector('.reference-card')"));
        if (width === 1440) await capture("reflow-wide");
        await read(
          "document.querySelector('.reference-card button[aria-label]').click()",
        );
      } else
        await waitFor(() => read("!document.querySelector('.reference-card')"));
      await read("document.querySelector('.pet-body').click()");
      await waitFor(() => read("!document.querySelector('.pet-bubble')"));
      assert.deepEqual(await geometry(".reflow article"), before);
      await read("document.activeElement.blur()");
    }
    await viewport(1440, 900);
    await delay(150);
    await read("document.querySelector('.reference-link').focus()");
    await waitFor(() => read(renderedReference));
    await click("固定");
    await read(
      "document.querySelector('.reference-card').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))",
    );
    await waitFor(() =>
      read(
        "!document.querySelector('.reference-card') && document.activeElement.matches('.reference-link')",
      ),
    );
    await read("document.querySelector('.reference-link').click()");
    await waitFor(() => read(renderedReference));
    await click("查看原文 · 第 64 页");
    await waitFor(() =>
      read(
        "!!document.querySelector('.source-highlight span') && !document.querySelector('.reflow')",
      ),
    );
    await waitFor(() =>
      read(
        "!!document.querySelector('.page[data-page-number=\"64\"] .textLayer')",
      ),
    );
    const paperPage = '.page[data-page-number="64"]';
    const paperBefore = await geometry(".pdfViewer " + paperPage, ".pdf-host");
    await click("阅读设置");
    await click("本页引用", "document.querySelector('.reader-menu')");
    await click("Table I", "document.querySelector('.reader-references')");
    await waitFor(() => read(renderedReference));
    assert.deepEqual(
      await geometry(".pdfViewer " + paperPage, ".pdf-host"),
      paperBefore,
    );
    await read("document.querySelector('.pet-body').click()");
    await waitFor(() => read("!!document.querySelector('.pet-bubble')"));
    assert.deepEqual(
      await geometry(".pdfViewer " + paperPage, ".pdf-host"),
      paperBefore,
    );
    await capture("pdf-wide");
    await read("document.querySelector('.pet-body').click()");
    await read(
      "document.querySelector('.reference-card button[aria-label]').click()",
    );
    await click("阅读设置");
    for (const theme of ["green", "dark", "paper"]) {
      await read(`(()=> {
        const t=document.querySelector('.reader-menu select');
        t.value='${theme}';t.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await waitFor(() =>
        read(`!!document.querySelector('.reading.theme-${theme}')`),
      );
      assert.deepEqual(
        await geometry(".pdfViewer " + paperPage, ".pdf-host"),
        paperBefore,
      );
      if (theme !== "paper") await capture(theme);
    }
    await click("阅读设置");
    await click("返回阅读位置");
    await waitFor(() =>
      read(
        "document.querySelector('.reference-link')?.textContent==='Table I'",
      ),
    );
    await waitFor(() =>
      read('!!document.querySelector("[data-flow-page=\\"65\\"]")'),
    );
    console.log(
      "Reference focus, PDF crop, return to reflow, continuous pages, and unchanged geometry at five viewport widths passed",
    );
    const selectTerm = () =>
      read(`(()=>{
      const p=[...document.querySelectorAll('[data-reflow-text]')].find(e=>e.textContent.startsWith('Robustness'));
      const text=p.firstChild.firstChild;
      const range=document.createRange();range.setStart(text,0);range.setEnd(text,10);
      const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);
      p.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
    })()`);
    await selectTerm();
    await click("高光");
    await read("document.querySelector('button[aria-label=雾蓝高光]').click()");
    await waitFor(() =>
      read(
        "!!document.querySelector('.annotation-paint [data-color=mistBlue]')",
      ),
    );
    await click("撤销");
    await waitFor(() =>
      read("!document.querySelector('.annotation-paint [data-mark]')"),
    );
    await selectTerm();
    await click("高光");
    await read("document.querySelector('button[aria-label=琥珀高光]').click()");
    await waitFor(() =>
      read("!!document.querySelector('.annotation-paint [data-mark]')"),
    );
    await selectTerm();
    await click("批注");
    await read(
      "(()=>{const t=document.querySelector('.note-editor textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'实测页边批注');t.dispatchEvent(new Event('input',{bubbles:true}));})()",
    );
    await click("保存批注");
    await waitFor(() =>
      read(
        "!!document.querySelector('.margin-note') && !document.querySelector('.note-editor')",
      ),
    );
    const notes = await ipc("list_annotations", {
      document: (await ipc("list_documents", {})).find((p) => p.title === key)
        .id,
    });
    assert.equal(notes.length, 1);
    assert.equal(notes[0].note, "实测页边批注");
    assert.equal(notes[0].color, "amber");
    await selectTerm();
    await click("更多");
    console.log(
      "Reflow highlighter, undo and persisted margin annotation passed",
    );
    const lookupTimes = [];
    for (let i = 0; i < 5; i++) {
      const result = await send("Runtime.evaluate", {
        expression:
          "(async()=>{const t=performance.now();const entry=await window.__TAURI_INTERNALS__.invoke('lookup_word',{text:'Robustness'});return [entry.word,performance.now()-t]})()",
        awaitPromise: true,
        returnByValue: true,
      });
      assert.equal(result.result.value?.[0], "robustness");
      lookupTimes.push(result.result.value[1]);
    }
    console.log(
      "Offline dictionary IPC (ms):",
      lookupTimes.map((n) => n.toFixed(1)).join(", "),
    );
    await click("查词");
    await waitFor(() =>
      read(
        "document.querySelector('.definition')?.textContent.includes('鲁棒性')",
      ),
    );
    await click("收藏");
    await waitFor(() =>
      read(
        "document.querySelector('.selection-tools [role=status]')?.textContent==='已收藏'",
      ),
    );
    await click("问金毛");
    await waitFor(() =>
      read(
        "document.querySelector('.pet-attachment blockquote')?.textContent==='Robustness'",
      ),
    );
    assert.ok(
      await read(
        "document.querySelector('.pet-location').textContent.includes('64')",
      ),
    );
    assert.ok(
      await read(
        "document.querySelector('.pet-body img[data-state=listening]')?.naturalWidth===384 && !document.querySelector('.ai-choices')",
      ),
    );
    await click("隐藏", "document.querySelector('.pet-bubble')");
    await waitFor(() => read("!document.querySelector('.pet-body')"));
    await read(
      "window.dispatchEvent(new KeyboardEvent('keydown',{key:'j', ctrlKey:true, bubbles:true, cancelable:true}))",
    );
    await waitFor(() => read("!!document.querySelector('.pet-bubble')"));
    await read(
      "document.querySelector('.pet-bubble button[aria-label]').click()",
    );
    await click("查看原版");
    await click("← 返回书架");
    const license = await ipc("license_status", {});
    assert.match(license.machineCode, /^[a-f0-9]{64}$/);
    assert.equal(license.licensed, false);
    let calls = 0;
    let cancelled = false;
    const model = createServer(async (req, res) => {
      assert.equal(req.url, "/v1/chat/completions");
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      assert.equal(body.model, "cloudea-fixture");
      assert.ok(body.messages[1].content.includes("Robustness"));
      calls++;
      await delay(450);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(
        'data: {"choices":[{"delta":{"content":"已验证 [S1] "}}]}\r\n\r\n',
      );
      if (calls === 2) {
        res.once("close", () => {
          cancelled = !res.writableEnded;
        });
        await delay(3000);
        if (res.destroyed) return;
      }
      await delay(150);
      res.end(
        'data: {"choices":[{"delta":{"content":"[S999]"}}],"usage":{"prompt_tokens":18,"completion_tokens":5}}\n\ndata: [DONE]\n\n',
      );
    });
    try {
      model.listen(0, "127.0.0.1");
      await once(model, "listening");
      await ipc("save_ai_profile", {
        tier: "light",
        profile: {
          protocol: "ollama",
          model: "cloudea-fixture",
          enabledOffline: true,
          baseUrl: `http://127.0.0.1:${model.address().port}/v1`,
        },
        key: null,
      });
      await click("打开原文", card);
      await waitFor(() => read("document.body.innerText.includes('64 / 128')"));
      await click("重排");
      await waitFor(() =>
        read(
          "document.querySelector('[data-reflow-text]')?.textContent.startsWith('Robustness')",
        ),
      );
      await read(`(()=>{
        const p=document.querySelector('[data-reflow-text]');
        const walker=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);const text=walker.nextNode();
        const r=document.createRange();r.setStart(text,0);r.setEnd(text,10);
        const s=getSelection();s.removeAllRanges();s.addRange(r);
        p.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
      })()`);
      await click("问金毛");
      await waitFor(() => read("!!document.querySelector('.ai-choices')"));
      await read(`(()=>{
        const select=document.querySelector('.ai-choices select');
        select.value='explain';select.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await click("预览发送内容");
      await waitFor(() =>
        read(
          "document.querySelector('.ai-preview pre')?.textContent.includes('Robustness')",
        ),
      );
      assert.equal(calls, 0, "preview must never send requests");
      await click("确认发送");
      await waitFor(() =>
        read("!!document.querySelector('.pet-body img[data-state=thinking]')"),
      );
      await waitFor(() =>
        read(
          "document.querySelector('.companion')?.dataset.petState==='completed'",
        ),
      );
      assert.equal(calls, 1);
      assert.equal(
        await read("document.querySelector('.pet-answer').textContent"),
        "已验证 [S1] ",
      );
      await click("预览发送内容");
      await click("确认发送");
      await waitFor(() =>
        read(
          "document.querySelector('.companion')?.dataset.petState==='streaming'",
        ),
      );
      await click("停止", "document.querySelector('.pet-bubble')");
      await waitFor(() => Promise.resolve(cancelled));
      await waitFor(() =>
        read("!!document.querySelector('.pet-body img[data-state=listening]')"),
      );
      await click("预览发送内容");
      await click("确认发送");
      await waitFor(() =>
        read(
          "!![...document.querySelectorAll('.pet-bubble button')].find(b=>b.textContent==='原文 S1')",
        ),
      );
      assert.equal(calls, 3);
      await click("原文 S1");
      await waitFor(() =>
        read("!!document.querySelector('.source-highlight span')"),
      );
      await click("← 返回书架");
      console.log(
        "BYOK loopback SSE, exact preview, transport cancellation, validated citation and source jump passed",
      );
    } finally {
      await ipc("remove_ai_profile", { tier: "light" });
      model.close();
    }
    await click("生词本");
    await waitFor(() =>
      read(
        "document.querySelector('.word-book blockquote')?.textContent==='Robustness is shown in Table I.'",
      ),
    );
    await click("编辑", "document.querySelector('.word-book')");
    await read(
      "document.querySelector('.word-book select[name=mastery]').value='2'; document.querySelector('.word-book input[name=tags]').value='methods'",
    );
    await click("保存", "document.querySelector('.word-book')");
    await waitFor(() =>
      read(
        "document.querySelector('.word-book header')?.textContent.includes('methods')",
      ),
    );
    await capture("vocabulary");
    await click(key, "document.querySelector('.word-book')");
    await waitFor(() =>
      read(
        "document.querySelector('.source-highlight span') && document.body.innerText.includes('64 / 128')",
      ),
    );
    console.log(
      "Offline vocabulary, annotated reference preview, bookmark editing and source jump passed",
    );
    await click("← 返回书架");
    await click("打开原文", card);
    await waitFor(() => read("document.body.innerText.includes('64 / 128')"));
    await read("document.querySelector('.pet-body').click()");
    await waitFor(() => read("!!document.querySelector('.pet-bubble')"));
    assert.ok(await read("!document.querySelector('.pet-attachment')"));
    console.log(
      "Silent companion, viewport context, PDF frame selection, reflow feed, streaming/cancel, reduced motion and session reset passed",
    );
    await click("← 返回书架");
    const reading = await ipc("reading_statistics", {});
    assert.ok(Number.isFinite(reading.activeMs));
    console.log("Foreground reading recorded (ms):", reading.activeMs);
    await click("阅读记录");
    await waitFor(() =>
      read("document.querySelectorAll('.reading-heatmap span').length === 84"),
    );
    if (reading.recent.length)
      assert.ok(
        await read("!!document.querySelector('.recent-reading button')"),
      );
    await capture("statistics");
    await click("文献库");
    await capture("library");
    await click("删除", card);
    await read("document.querySelector('dialog input[type=checkbox]').click()");
    await click("确认删除");
    await waitFor(() => read(`!(${card})`));
    await click("阅读记录");
    await waitFor(() =>
      read("document.querySelectorAll('.reading-heatmap span').length === 84"),
    );
    await click("文献库");
    console.log(
      "Native picker, PDF metadata, deduplication, preview and deletion passed",
    );
  } finally {
    await unlink(file);
    await rmdir(dir);
  }
  await click("设置");
  await waitFor(() =>
    read(
      "!!document.querySelector('.settings-page .model-settings input[type=password]')",
    ),
  );
  await capture("settings");
  await click("离线授权");
  await waitFor(() =>
    read("document.querySelector('.machine-code input')?.value.length===64"),
  );
  await read(
    "document.querySelector('.machine-code input').style.color='transparent'",
  );
  try {
    await capture("activation");
  } finally {
    await read(
      "document.querySelector('.machine-code input').style.removeProperty('color')",
    );
  }
  await read(`(() => {
    const t=document.querySelector('.activation-card textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'invalid-license');
    t.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await click("验证授权");
  await waitFor(() =>
    read(
      "document.querySelector('.activation-card [role=status]')?.textContent.includes('无效')",
    ),
  );
  assert.equal((await ipc("license_status", {})).licensed, false);
  await click("返回设置");
  await click("内核验证");
  await waitFor(() =>
    read("document.body.innerText.includes('桌面内核已连接')"),
  );
  await waitFor(() =>
    read(
      "document.querySelector('.textLayer span')?.textContent.includes('Reading')",
    ),
  );
  const hasInk = await read(
    "Array.from(document.querySelector('canvas').getContext('2d').getImageData(0,0,520,160).data).some((v,i)=>i%4===0 && v<100)",
  );
  assert.ok(hasInk, "rendered PDF must contain ink");
  const alignment = await read(`(()=>{
  const canvas=document.querySelector('.paper canvas'),base=canvas.getBoundingClientRect();
  const ink=canvas.getContext('2d').getImageData(0,0,canvas.width,75).data;
  let left=canvas.width,right=0;
  for(let i=0;i<ink.length;i+=4)if(ink[i]<80){left=Math.min(left,(i/4)%canvas.width);right=Math.max(right,(i/4)%canvas.width)}
  const rect=document.querySelector('.textLayer span').getBoundingClientRect();
  return [Math.abs(rect.left-base.left-left),Math.abs(rect.right-base.left-right)];
 })()`);
  assert.ok(
    alignment.every((diff) => diff < 5),
    "text layer must align with visible ink: " + alignment,
  );
  console.log("Text layer edge error (CSS px):", alignment);
  const pos = await read(
    "(()=>{const r=document.querySelector('.textLayer span').getBoundingClientRect();return [r.left+1,r.right-1,r.top+r.height/2]})()",
  );
  for (const [type, x, buttons] of [
    ["mouseMoved", pos[0], 0],
    ["mousePressed", pos[0], 1],
    ["mouseMoved", pos[0] + 10, 1],
    ["mouseMoved", pos[1], 1],
    ["mouseReleased", pos[1], 0],
  ]) {
    await send("Input.dispatchMouseEvent", {
      type,
      x,
      y: pos[2],
      button: "left",
      buttons,
      clickCount: 1,
    });
  }
  const selected = await read("window.getSelection().toString()");
  assert.equal(selected, "Reading in context");
  console.log("PDF selection:", selected);
  for (const [i, wanted] of [
    "首字 R",
    "错误密钥读取失败",
    "回读并清除",
  ].entries()) {
    await read('document.querySelectorAll("button")[' + i + "].click()");
    await waitFor(() => read('!document.querySelector("button").disabled'));
    const value = await read(
      'document.querySelector("output[aria-live]").innerText',
    );
    assert.ok(
      value.includes("开始验证") &&
        value.includes("验证结束") &&
        value.includes(wanted),
      value,
    );
    console.log(value);
  }
  await waitFor(() =>
    read("document.querySelector('[aria-label=本地资料库] select') !== null"),
  );
  await read(
    "document.querySelector('[aria-label=本地资料库] button').click()",
  );
  await waitFor(() =>
    read(
      "document.querySelector('[aria-label=本地资料库] [role=status]').textContent.includes('完整性检查完成')",
    ),
  );
  console.log(
    await read(
      "document.querySelector('[aria-label=本地资料库] [role=status]').textContent",
    ),
  );
} finally {
  ws.close();
}
