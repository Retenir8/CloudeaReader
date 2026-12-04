import { Channel, invoke } from "@tauri-apps/api/core";
export type Probe = "storage" | "pdfium" | "keyring" | "tts";
export function runProbe(kind: Probe, onEvent: (value: string) => void) {
  const events = new Channel<string>();
  events.onmessage = onEvent;
  return invoke<string>("run_probe", { kind, events });
}
export function errorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error)
    return String(error.message);
  return String(error);
}
