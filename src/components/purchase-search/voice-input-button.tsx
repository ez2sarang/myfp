"use client";

import { Mic, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

type LocalSpeech = EventTarget & {
  lang: string;
  processLocally?: boolean;
  start: () => void;
  abort: () => void;
};
type SpeechOptions = { langs: string[]; processLocally: true };
type LocalSpeechConstructor = {
  new (): LocalSpeech;
  available?: (options: SpeechOptions) => Promise<string>;
  install?: (options: SpeechOptions) => Promise<boolean>;
};
type SpeechGlobal = { SpeechRecognition?: LocalSpeechConstructor; webkitSpeechRecognition?: LocalSpeechConstructor };
type SpeechResult = Event & { results?: ArrayLike<ArrayLike<{ transcript: string }>> };

const speechOptions: SpeechOptions = { langs: ["ko-KR"], processLocally: true };

export function VoiceInputButton({ onTranscript }: { onTranscript: (text: string) => void }) {
  const session = useRef<LocalSpeech | null>(null);
  const [phase, setPhase] = useState<"idle" | "preparing" | "listening">("idle");
  const [message, setMessage] = useState("");

  useEffect(() => () => {
    const active = session.current;
    session.current = null;
    active?.abort();
  }, []);

  async function listen() {
    if (session.current) {
      const active = session.current;
      session.current = null;
      if (phase === "listening") active.abort();
      setPhase("idle");
      setMessage("음성 입력을 중단했습니다.");
      return;
    }
    const platform = globalThis as typeof globalThis & SpeechGlobal;
    const SpeechRecognition = platform.SpeechRecognition ?? platform.webkitSpeechRecognition;
    if (!SpeechRecognition?.available) {
      setMessage("이 브라우저는 기기 내 한국어 음성 입력을 지원하지 않습니다. 검색어를 입력해 주세요.");
      return;
    }
    const recognition = new SpeechRecognition();
    if (!("processLocally" in recognition)) {
      setMessage("이 브라우저는 기기 내 음성 입력을 지원하지 않습니다. 검색어를 입력해 주세요.");
      return;
    }
    session.current = recognition;
    recognition.lang = "ko-KR";
    recognition.processLocally = true;
    setPhase("preparing");
    setMessage("한국어 음성 입력을 준비하는 중입니다.");
    function finish(text?: string) {
      if (session.current !== recognition) return;
      session.current = null;
      setPhase("idle");
      if (text) setMessage(text);
    }
    recognition.addEventListener("result", (event) => {
      if (session.current !== recognition) return;
      const transcript = (event as SpeechResult).results?.[0]?.[0]?.transcript.trim();
      if (transcript) {
        onTranscript(transcript);
        finish("음성 입력을 반영했습니다. 검색어를 확인해 주세요.");
      }
    });
    recognition.addEventListener("error", (event) => {
      const code = (event as Event & { error?: string }).error;
      finish(code === "not-allowed" ? "브라우저에서 이 사이트의 마이크를 허용하거나 검색어를 입력해 주세요." : "음성을 읽지 못했습니다. 다시 말하거나 검색어를 입력해 주세요.");
    });
    recognition.addEventListener("end", () => finish("음성 입력이 끝났습니다. 검색어를 확인해 주세요."));
    try {
      const available = await SpeechRecognition.available(speechOptions);
      if (session.current !== recognition) return;
      if (available === "downloadable" || available === "downloading") {
        setMessage("기기 내 한국어 음성 모델을 내려받는 중입니다.");
        if (!await SpeechRecognition.install?.(speechOptions)) {
          finish("기기 내 한국어 음성 모델을 불러오지 못했습니다. 검색어를 입력해 주세요.");
          return;
        }
      } else if (available !== "available") {
        finish("이 브라우저에서 기기 내 한국어 음성 입력을 사용할 수 없습니다. 검색어를 입력해 주세요.");
        return;
      }
      if (session.current !== recognition) return;
      recognition.start();
      setPhase("listening");
      setMessage("듣는 중입니다. 검색할 내용을 말해 주세요.");
    } catch {
      finish("음성 입력을 시작할 수 없습니다. 마이크 권한을 확인하거나 검색어를 입력해 주세요.");
    }
  }

  return (
    <div className="contents">
      <Button type="button" variant="secondary" onClick={listen} aria-pressed={phase !== "idle"}>
        {phase === "idle" ? <Mic size={16} aria-hidden /> : <Square size={14} aria-hidden />}
        {phase === "idle" ? "음성 입력" : "음성 중단"}
      </Button>
      <p aria-live="polite" className={message ? "basis-full text-xs text-muted" : "sr-only"}>{message}</p>
    </div>
  );
}
