import { readerFixture } from "./reader-fixture.mjs";
// Run with the CDP URL of the dedicated CloudeaReader debug process.
import assert from "node:assert/strict";
import { mkdtemp, writeFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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
    msg.error ? cb.reject(Error(msg.error.message)) : cb.resolve(msg.result);
  }
};
function send(method, params) {
  return new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function read(expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
  });
  if (result.exceptionDetails) throw Error(result.exceptionDetails.text);
  return result.result.value;
}
try {
  const click = async (label, scope = "document") => {
    const expr = `[...${scope}.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(label)} && !b.disabled)`;
    await waitFor(() => read(`Boolean(${expr})`));
    await read(`${expr}.click()`);
  };
  const key = "Cloudea-smoke-" + randomUUID();
  const dir = await mkdtemp(path.join(tmpdir(), "cloudea-shelf-"));
  const file = path.join(dir, key + ".pdf");
  const sample = readerFixture(key);
  await writeFile(file, sample, "latin1");
  try {
    const card = `[...document.querySelectorAll('article')].find(a=>a.querySelector('h2')?.textContent===${JSON.stringify(key)})`;
    for (let pass = 0; pass < 2; pass++) {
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
    const started = performance.now();
    await click("打开原文", card);
    await waitFor(() =>
      read(
        "document.body.innerText.includes('1 / 128') && document.querySelector('.pdfViewer canvas')?.width>0",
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
    await read("document.querySelector('.reference-link').click()");
    await waitFor(() =>
      read(
        "document.querySelector('.reference-card canvas:not([hidden])')?.width>100",
      ),
    );
    await read(
      "document.querySelector('.reference-card button[aria-label]').click()",
    );
    await read(`(()=>{
      const p=[...document.querySelectorAll('[data-reflow-text]')].find(e=>e.textContent.startsWith('Robustness'));
      const text=p.firstChild.firstChild;
      const range=document.createRange();range.setStart(text,0);range.setEnd(text,10);
      const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);
      p.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
    })()`);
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
    await read(
      "document.querySelector('.selection-tools button[aria-label]').click()",
    );
    await click("查看原版");
    await click("← 返回书架");
    await click("生词本");
    await waitFor(() =>
      read(
        "document.querySelector('.word-book blockquote')?.textContent==='Robustness is shown in Table I.'",
      ),
    );
    await click("编辑", "document.querySelector('.word-book')");
    await read(
      "document.querySelector('.word-book select').value='2'; document.querySelector('.word-book input[name=tags]').value='methods'",
    );
    await click("保存", "document.querySelector('.word-book')");
    await waitFor(() =>
      read(
        "document.querySelector('.word-book header')?.textContent.includes('methods')",
      ),
    );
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
    await click("← 返回书架");
    await click("删除", card);
    await read("document.querySelector('dialog input[type=checkbox]').click()");
    await click("确认删除");
    await waitFor(() => read(`!(${card})`));
    console.log(
      "Native picker, PDF metadata, deduplication, preview and deletion passed",
    );
  } finally {
    await unlink(file);
    await rmdir(dir);
  }
  await click("设置");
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
