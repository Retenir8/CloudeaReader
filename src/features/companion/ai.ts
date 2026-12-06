import type { Anchor } from "../reading-tools/anchors";
export type Action = "ask" | "translate" | "explain" | "analyze";
export type Scope = "selection" | "viewport" | "nearby";
export type Preview = {
  id: string;
  endpoint: string;
  model: string;
  system: string;
  prompt: string;
  maxOutput: number;
};
export type Citation = { label: string; anchor: Anchor };
export type Sentence = {
  originalSentence: string;
  translation: string;
  mainStructure: string;
  explanation: string;
  components: { text: string; role: string; explanation: string }[];
};
export type Turn = {
  id: string;
  question: string;
  answer: string;
  citations: Citation[];
  missing: boolean;
  analysis: Sentence | null;
};

export type AiEvent =
  | { type: "started" }
  | { type: "delta"; text: string }
  | { type: "usage"; inputTokens: number; outputTokens: number }
  | {
      type: "completed";
      turn: Turn;
      saved: boolean;
    }
  | { type: "cancelled" }
  | { type: "error"; error: { message: string } };
