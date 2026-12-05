export type PetState =
  | "idle"
  | "listening"
  | "thinking"
  | "streaming"
  | "completed"
  | "sleeping"
  | "error";
export type PetAction =
  | "open"
  | "close"
  | "sleep"
  | "wake"
  | "send"
  | "delta"
  | "done"
  | "cancel"
  | "error";

export function transition(state: PetState, action: PetAction): PetState {
  if (action === "close") return "idle";
  if (action === "open") return "listening";
  switch (state) {
    case "idle":
      return action === "sleep" ? "sleeping" : state;
    case "sleeping":
      return action === "wake" ? "idle" : state;
    case "listening":
      return action === "send" ? "thinking" : state;
    case "thinking":
      if (action === "delta") return "streaming";
      if (action === "done") return "completed";
      if (action === "error") return "error";
      if (action === "cancel") return "idle";
      return state;
    case "streaming":
      if (action === "done" || action === "cancel") return "completed";
      if (action === "error") return "error";
      return state;
    default:
      return state;
  }
}
