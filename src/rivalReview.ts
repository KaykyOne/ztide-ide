// `canopy_call_rival`: one agent opens the other vendor's agent beside it to
// review its work. The chat itself is an ordinary spawned agent
// (startSpawnedAgent); this is only who the rival is and whether it can answer.

import { RIVAL_CLI } from "../shared/agentCliIdentity";
import { agentIdForCommand } from "./agentIdentity";
import { probeCli } from "./brainCall";
import type { PlanUsage } from "./ipc";
import { CRITICAL_PERCENT, renewsIn, usedNow, windowName } from "./planUsage";
import type { AgentCli } from "./projects";

export function rivalOf(command: string | undefined): string {
  const rival = RIVAL_CLI[agentIdForCommand(command) ?? ""];
  if (!rival) throw new Error("Só o Claude e o Codex têm rival para chamar.");
  return rival;
}

/** Throws, in words for the chat, when the rival has no quota or no sign-in.
 *  Asked of the CLI itself: a blocked request reports no usage, so the stored
 *  reading is out of date exactly when it matters. Any other failure lets the
 *  chat open, where the person can see what is wrong. */
export async function assertRivalAnswers(
  cli: AgentCli,
  env: [string, string][],
  cwd: string,
  plan: PlanUsage | null,
  now = Date.now(),
): Promise<void> {
  const blocked = await probeCli(cli, env, cwd);
  if (blocked === "signed-out")
    throw new Error(`Não dá pra chamar o ${cli.name} agora: ele está sem login. Avise o usuário no chat.`);
  if (blocked !== "rate-limited") return;
  const renews = (plan?.windows ?? [])
    .filter((w) => (usedNow(w, now) ?? 0) >= CRITICAL_PERCENT)
    .map((w) => `${windowName(w.label)}: ${renewsIn(w, now) ?? "sem horário informado"}`)
    .join("; ");
  throw new Error(
    `Não dá pra chamar o ${cli.name} agora, tem que esperar os limites voltarem${renews ? ` (${renews})` : ""}. ` +
      "Avise o usuário no chat com essa mensagem e pare: não tente de novo sozinho nem conte como revisado.",
  );
}
