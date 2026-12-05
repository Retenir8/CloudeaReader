import idle from "../../assets/golden-pet/idle.png";
import listening from "../../assets/golden-pet/listening.png";
import thinking from "../../assets/golden-pet/thinking.png";
import streaming from "../../assets/golden-pet/streaming.png";
import completed from "../../assets/golden-pet/completed.png";
import sleeping from "../../assets/golden-pet/sleeping.png";
import error from "../../assets/golden-pet/error.png";
import type { PetState } from "./state";

export const portraits: Record<PetState, string> = {
  idle,
  listening,
  thinking,
  streaming,
  completed,
  sleeping,
  error,
};
