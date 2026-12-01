"use client";

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { interpretPurchaseQuery } from "@/lib/purchase-search/browser-ai";
import { purchasesSearchUrl, readPurchaseFilters, SEARCH_INPUT_LIMIT, type PurchaseFilters } from "@/lib/purchase-search/filters";
import { VoiceInputButton } from "./voice-input-button";

const conditionLabels: Record<keyof PurchaseFilters, string> = {
  q: "검색어", from: "시작일", to: "종료일", card: "카드", payment: "결제수단",
  minTotal: "최소 금액", maxTotal: "최대 금액", currency: "통화",
};

export function PurchaseNaturalSearch({ today, initialQuery = "" }: { today: string; initialQuery?: string }) {
  const router = useRouter();
  const running = useRef<AbortController | null>(null);
  const [query, setQuery] = useState(initialQuery);
  const [suggestion, setSuggestion] = useState<PurchaseFilters | null>(null);
  const [aiStatus, setAiStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => () => running.current?.abort(), []);

  function stopAnalysis() {
    running.current?.abort();
    running.current = null;
    setBusy(false);
  }

  function changeQuery(text: string) {
    stopAnalysis();
    setQuery(text.slice(0, SEARCH_INPUT_LIMIT));
    setSuggestion(null);
    setAiStatus("");
  }

  async function analyze() {
    if (running.current) {
      stopAnalysis();
      setAiStatus("AI 분석을 중단했습니다.");
      return;
    }
    const text = query.trim();
    if (!text) return;
    const controller = new AbortController();
    running.current = controller;
    setSuggestion(null);
    setAiStatus("브라우저에서 검색 조건을 분석하는 중입니다. 처음 사용할 때는 모델 다운로드가 필요할 수 있습니다.");
    setBusy(true);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]);
    const filters = await interpretPurchaseQuery(text, today, signal, true);
    if (running.current !== controller) return;
    running.current = null;
    setBusy(false);
    setSuggestion(filters);
    setAiStatus(filters ? "해석한 조건을 확인한 뒤 적용할 수 있습니다." : "이 환경에서 AI 분석을 사용할 수 없습니다. 검색 버튼으로 기본 검색을 계속할 수 있습니다.");
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    stopAnalysis();
    router.push(purchasesSearchUrl(suggestion ?? readPurchaseFilters(query, today)));
  }

  return (
    <form action="/app/purchases" onSubmit={submit} role="search" aria-label="구매내역 자연어 검색">
      <label htmlFor="purchase-question" className="mb-2 block text-sm font-semibold">구매내역 자연어 검색</label>
      <div className="flex flex-wrap items-center gap-2">
        <input id="purchase-question" name="q" type="search" maxLength={SEARCH_INPUT_LIMIT} value={query} onChange={(event) => changeQuery(event.currentTarget.value)}
          placeholder="지난달 현대카드로 산 5만 원 이상 주문" className="min-h-11 min-w-0 flex-[1_0_100%] rounded-lg border border-line-strong bg-surface px-3 text-sm sm:flex-[1_1_14rem]" />
        <Button type="submit"><Search size={16} aria-hidden />{suggestion ? "조건 적용" : "검색"}</Button>
        <VoiceInputButton onTranscript={changeQuery} />
        <Button type="button" variant="secondary" onClick={analyze} disabled={!query.trim()}>{busy ? "AI 분석 중단" : "AI로 조건 찾기"}</Button>
      </div>
      {suggestion ? (
        <ul className="mt-3 flex flex-wrap gap-2" aria-label="검색 조건">
          {(Object.entries(suggestion) as [keyof PurchaseFilters, string][]).map(([key, value]) => (
            <li key={key} className="rounded-lg bg-surface-2 px-2 py-1 text-sm"><span className="text-muted">{conditionLabels[key]} </span>{value}</li>
          ))}
        </ul>
      ) : null}
      {aiStatus ? <p role="status" className="mt-2 text-xs text-muted">{aiStatus}</p> : null}
    </form>
  );
}
