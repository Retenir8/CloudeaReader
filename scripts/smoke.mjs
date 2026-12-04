// Run with the CDP URL of the dedicated CloudeaReader debug process.
import assert from "node:assert/strict";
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
    "系统朗读结束",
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
  await waitFor(() => read("document.querySelector('[aria-label=本地资料库] select') !== null"));
  await read("document.querySelector('[aria-label=本地资料库] button').click()");
  await waitFor(() => read("document.querySelector('[aria-label=本地资料库] [role=status]').textContent.includes('完整性检查完成')"));
  console.log(await read("document.querySelector('[aria-label=本地资料库] [role=status]').textContent"));
} finally {
  ws.close();
}
