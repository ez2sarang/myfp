"use client";

import { ExternalLink, Search } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { expandProductQuery } from "@/lib/purchase-search/browser-ai";
import { SEARCH_INPUT_LIMIT } from "@/lib/purchase-search/filters";
import { marketplaceLinks, productMarkets, readProductQuery, type ProductMarket, type ProductPrice, type ProductQuery, type ProductResponse, type ProductResult } from "@/lib/purchase-search/products";
import { VoiceInputButton } from "./voice-input-button";

function formatMoney(money: ProductPrice | undefined): string {
  if (!money) return "미확인";
  const value = new Intl.NumberFormat("ko-KR", { style: "currency", currency: money.currency, currencyDisplay: "code", maximumFractionDigits: 4 });
  return value.format(Number(money.amount));
}

function ProductCard({ item, criteria }: { item: ProductResult; criteria: ProductQuery }) {
  const budget = criteria.maxPrice && criteria.currency;
  return (
    <li className="min-w-0 rounded-xl border border-line bg-surface p-4 sm:p-5">
      <p className="break-words text-xs font-medium text-muted">{item.source}{item.seller ? ` · ${item.seller}` : ""}</p>
      <h3 className="mt-2 break-words font-semibold">
        <a href={item.url} target="_blank" rel="noopener noreferrer" className="hover:text-brand hover:underline">
          {item.title} <ExternalLink size={14} aria-hidden className="inline align-baseline" />
        </a>
      </h3>
      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <div><dt className="text-xs text-muted">상품 가격</dt><dd>{formatMoney(item.price)}</dd></div>
        <div><dt className="text-xs text-muted">표시 배송비</dt><dd>{formatMoney(item.shipping)}</dd></div>
        <div><dt className="text-xs text-muted">한국 배송</dt><dd>{item.koreaShipping === "provider-filtered" ? "판매처 검색 조건 충족" : "미확인"}</dd></div>
        <div><dt className="text-xs text-muted">상태</dt><dd>{item.condition ?? "미확인"}</dd></div>
        {budget ? <div><dt className="text-xs text-muted">상품 가격 예산</dt><dd>{item.price?.currency === criteria.currency ? "예산 이내" : "미확인"}</dd></div> : null}
      </dl>
    </li>
  );
}

export function ProductDiscovery() {
  const active = useRef<AbortController | null>(null);
  const [input, setInput] = useState("");
  const [market, setMarket] = useState<ProductMarket>("ALL");
  const [shipping, setShipping] = useState(false);
  const [useAI, setUseAI] = useState(false);
  const [criteria, setCriteria] = useState<ProductQuery | null>(null);
  const [response, setResponse] = useState<ProductResponse | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => () => active.current?.abort(), []);

  function cancel() {
    active.current?.abort();
    active.current = null;
    setBusy(false);
    setStatus("검색을 중단했습니다.");
  }

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = readProductQuery(input, market, shipping);
    if (!parsed) {
      setStatus("검색할 상품을 두 글자 이상 입력해 주세요.");
      return;
    }
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setCriteria(parsed);
    setResponse(null);
    setBusy(true);
    setStatus(useAI ? "검색어를 기기에서 분석하는 중입니다." : "연결된 검색 서비스에서 상품을 찾는 중입니다.");
    try {
      const aiSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]);
      const expanded = useAI ? await expandProductQuery(parsed.query, aiSignal, true) : null;
      if (active.current !== controller) return;
      const request = expanded && expanded !== parsed.query ? { ...parsed, expanded } : parsed;
      setCriteria(request);
      setStatus(useAI && !expanded ? "이 환경에서는 기본 검색어를 사용합니다. 상품을 찾는 중입니다." : "연결된 검색 서비스에서 상품을 찾는 중입니다.");
      const searchSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
      const result = await fetch("/api/purchases/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        signal: searchSignal,
      });
      if (active.current !== controller) return;
      if (result.status === 401 || result.status === 403) {
        setStatus("로그인 상태를 확인해 주세요. 아래 판매처 링크에서도 검색할 수 있습니다.");
        return;
      }
      if (!result.ok) throw new Error("Product search failed");
      const data: ProductResponse = await result.json();
      if (active.current !== controller) return;
      setResponse(data);
      const failed = data.providers.filter((provider) => provider.state === "unavailable").map((provider) => provider.name);
      if (!data.providers.length) setStatus("이 검색 지역에 연결된 검색 서비스가 없습니다. 아래 판매처 링크에서 검색할 수 있습니다.");
      else if (failed.length === data.providers.length) setStatus("연결된 검색 서비스에 접속하지 못했습니다. 아래 판매처 링크에서 다시 검색할 수 있습니다.");
      else setStatus(`${data.results.length ? `후보 ${data.results.length}개를 찾았습니다.` : "일치하는 후보를 찾지 못했습니다."}${failed.length ? ` ${failed.join(", ")}에 접속하지 못했습니다.` : ""}`);
    } catch {
      if (active.current === controller) setStatus("검색 요청을 마치지 못했습니다. 다시 시도하거나 아래 판매처 링크를 사용해 주세요.");
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <div className="space-y-6">
      <form onSubmit={search} role="search" aria-label="해외 상품 검색" className="space-y-4 rounded-xl border border-line bg-surface p-4 sm:p-5">
        <div>
          <label htmlFor="product-query" className="mb-2 block text-sm font-semibold">찾을 상품</label>
          <div className="flex flex-wrap items-center gap-2">
            <input id="product-query" type="search" value={input} maxLength={SEARCH_INPUT_LIMIT} required
              onChange={(event) => setInput(event.currentTarget.value)} placeholder="한국으로 배송되는 20만 원 이하 중고 후지 렌즈"
              className="min-h-11 min-w-0 flex-[1_0_100%] rounded-lg border border-line-strong bg-surface px-3 text-sm sm:flex-[1_1_14rem]" />
            <Button type="submit" disabled={busy}><Search size={16} aria-hidden />상품 찾기</Button>
            {busy ? <Button type="button" variant="secondary" onClick={cancel}>검색 중단</Button> : null}
            <VoiceInputButton onTranscript={(text) => setInput(text.slice(0, SEARCH_INPUT_LIMIT))} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <label className="flex items-center gap-2" htmlFor="product-market">
            검색 지역
            <select id="product-market" value={market} onChange={(event) => setMarket(event.currentTarget.value as ProductMarket)} className="min-h-11 rounded-lg border border-line-strong bg-surface px-2 text-sm">
              {productMarkets.map(({ code, name }) => <option value={code} key={code}>{name}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={shipping} onChange={(event) => setShipping(event.currentTarget.checked)} />한국 배송</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={useAI} onChange={(event) => setUseAI(event.currentTarget.checked)} />기기에서 AI로 검색어 보완</label>
        </div>
        {useAI ? <p className="text-xs text-muted">처음 사용할 때 브라우저가 AI 모델을 내려받을 수 있습니다.</p> : null}
      </form>
      {criteria ? (
        <section aria-labelledby="product-results" className="space-y-4">
          <h2 id="product-results" className="text-lg font-semibold">상품 후보</h2>
          <p className="text-sm text-muted">
            {criteria.query}{criteria.expanded ? ` · ${criteria.expanded}` : ""}{criteria.used ? " · 중고" : ""}{criteria.shippingToKorea ? " · 한국 배송 요청" : ""}
            {criteria.currency && criteria.maxPrice ? ` · 최대 ${formatMoney({ amount: criteria.maxPrice, currency: criteria.currency })}` : ""}
          </p>
          <p role="status" className="text-sm text-muted">{status}</p>
          {response?.results.length ? <>
            <p className="text-xs text-muted">배송비와 세금이 포함된 최종 금액과 배송 가능 주소는 판매처에서 확인할 수 있습니다.</p>
            <ul className="grid gap-3 md:grid-cols-2">{response.results.map((item) => <ProductCard key={item.url} item={item} criteria={criteria} />)}</ul>
          </> : null}
          <div className="rounded-xl border border-line bg-surface p-4 sm:p-5">
            <h3 className="font-semibold">판매처에서 직접 검색</h3>
            <ul className="mt-2 flex flex-wrap gap-3 text-sm">
              {marketplaceLinks(criteria).map((link) => (
                <li key={link.url}><a href={link.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1.5 text-brand hover:underline">
                  {link.label} <ExternalLink size={14} aria-hidden />
                </a></li>
              ))}
            </ul>
          </div>
        </section>
      ) : status ? <p role="status" className="text-sm text-muted">{status}</p> : null}
    </div>
  );
}
