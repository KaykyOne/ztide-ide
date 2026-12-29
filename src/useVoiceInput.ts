// Speech into one text field, on a button: press, talk, press again. The mic
// and the speech model are the local dictation ones (dictation.rs), so nothing
// leaves this computer and nothing runs until the button is pressed.
import { useCallback, useEffect, useRef, useState } from "react";
import * as ipc from "./ipc";
import { getSettings } from "./settings";
import { normalizeLevel } from "./waveStyles";

export type VoicePhase = "idle" | "downloading" | "loading" | "recording" | "transcribing";

/** Put spoken text where the caret is, spaced from the words around it. */
export function insertSpoken(
  draft: string,
  start: number,
  end: number,
  spoken: string,
): { text: string; caret: number } {
  const before = draft.slice(0, start);
  const after = draft.slice(end);
  const lead = before && !/\s$/.test(before) ? " " : "";
  const trail = after && !/^[\s.,;:!?)]/.test(after) ? " " : "";
  const head = before + lead + spoken.trim() + trail;
  return { text: head + after, caret: head.length };
}

export function useVoiceInput(onText: (text: string) => void, onLevel: (level: number) => void) {
  const [supported, setSupported] = useState(false);
  const [phase, setPhaseState] = useState<VoicePhase>("idle");
  const [detail, setDetail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const phaseRef = useRef<VoicePhase>("idle");
  /** Bumped by cancel and unmount: whatever an older press was waiting for no
   *  longer belongs to anyone. */
  const attempt = useRef(0);
  const handlers = useRef({ onText, onLevel });
  handlers.current = { onText, onLevel };

  const setPhase = useCallback((next: VoicePhase) => {
    phaseRef.current = next;
    setPhaseState(next);
    setDetail("");
  }, []);

  useEffect(() => {
    let live = true;
    void ipc.dictationSupported().then(
      (ok) => live && setSupported(ok),
      () => {},
    );
    return () => {
      live = false;
      attempt.current += 1;
      // While still loading there is no recording to cancel yet; `start` sees
      // the new attempt when it resolves and closes the mic itself.
      if (phaseRef.current === "recording") void ipc.dictationCancel().catch(() => {});
      phaseRef.current = "idle";
    };
  }, []);

  // Listening only while in use: levels arrive thirty times a second.
  const active = phase !== "idle";
  useEffect(() => {
    if (!active) return;
    const progress = ipc.onDictationProgress((p) => {
      if (p.phase === "error") {
        if (phaseRef.current !== "downloading") return;
        setPhase("idle");
        setError(p.message ?? "The voice model could not be downloaded.");
      } else if (p.phase === "ready") {
        if (phaseRef.current === "downloading") setPhase("idle");
      } else if (p.phase === "download" || p.phase === "transcribe") {
        setDetail(`${Math.floor(p.pct)}%`);
      }
    });
    const levels = ipc.onDictationLevel((rms) => {
      if (phaseRef.current === "recording") handlers.current.onLevel(normalizeLevel(rms));
    });
    return () => {
      for (const pending of [progress, levels]) void pending.then((off) => off()).catch(() => {});
    };
  }, [active, setPhase]);

  const start = useCallback(async () => {
    const mine = ++attempt.current;
    setError(null);
    setPhase("loading");
    try {
      const s = getSettings();
      const result = await ipc.dictationStart(s.dictationModel, false, s.dictationLanguage, s.dictationMuteOutput);
      if (attempt.current !== mine) {
        if (result === "recording") void ipc.dictationCancel().catch(() => {});
        return;
      }
      setPhase(result === "recording" ? "recording" : "downloading");
    } catch (e) {
      if (attempt.current !== mine) return;
      setPhase("idle");
      setError(String(e));
    }
  }, [setPhase]);

  const stop = useCallback(async () => {
    const mine = attempt.current;
    setPhase("transcribing");
    try {
      const text = await ipc.dictationStop(getSettings().dictationLanguage);
      if (attempt.current !== mine) return;
      setPhase("idle");
      handlers.current.onText(text);
    } catch (e) {
      if (attempt.current !== mine) return;
      setPhase("idle");
      setError(String(e));
    }
  }, [setPhase]);

  /** Drop the recording without transcribing it. */
  const cancel = useCallback(() => {
    if (phaseRef.current !== "recording" && phaseRef.current !== "loading") return;
    const recording = phaseRef.current === "recording";
    attempt.current += 1;
    setPhase("idle");
    if (recording) void ipc.dictationCancel().catch(() => {});
  }, [setPhase]);

  const toggle = useCallback(() => {
    if (phaseRef.current === "idle") void start();
    else if (phaseRef.current === "recording") void stop();
    else cancel();
  }, [start, stop, cancel]);

  return { supported, phase, detail, error, toggle, cancel };
}
