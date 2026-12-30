"use client";
import { X } from "lucide-react";
import { Dialog } from "radix-ui";
import type { ReactElement } from "react";
import { useDash } from "@/components/dashboard/state";
import { Chat } from "@/components/spend/chat";
import { int } from "@/lib/format";
import { modelName } from "@/lib/model-names";
import { priceFor } from "@/lib/pricing";
import type { SessionWire, TokenCounts } from "@/lib/session-list";
import { stamp } from "@/lib/spend-format";
import { estimate, ToolMark } from "./summary";
import h from "./history.module.css";
import s from "./usage.module.css";

type Counts = { [K in keyof TokenCounts | "tokens"]?: number | null };

export function TokenKinds({ counts: c }: { counts: Counts }) {
  const parts = [["Fresh input", c.input], ["Cache reads", c.cache_read], ["Cache writes", c.cache_write], ["Output", c.output]] as const;
  const count = (v?: number | null) => v == null ? "unknown" : int(v);
  const percent = (v?: number | null) => {
    if (v == null || !c.tokens) return null;
    return v > 0 && v / c.tokens < .005 ? "<1%" : Math.round(v / c.tokens * 100) + "%";
  };
  return (
    <ul aria-label="By kind of token" data-testid="token-kinds">
      {parts.map(([label, value]) => (
        <li key={label}>
          <div className={h.part}>
            <span>{label}</span><strong>{count(value)}</strong><small>{percent(value)}</small>
          </div>
          {label === "Output" && c.thinking !== 0 && (
            <div className={h.reason}><span>of which reasoning</span><span>{count(c.thinking)}</span></div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Use this row's account, time slice and filters. The session API covers the whole conversation. */
export function SessionDetails({ row, children }: { row: SessionWire; children: ReactElement }) {
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>{children}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className={h.overlay} />
        <Dialog.Content className={s.card + " " + h.dialog}>
          <Details row={row} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Details({ row }: { row: SessionWire }) {
  const { tool, tz, viewOnly } = useDash();
  const missing = !row.models.length || row.models.some((key) => !priceFor(key));
  const api = estimate(row.cost, row.tokens, missing);
  return (
    <>
      <div className={s.between}>
        <div className={s.row}>
          <ToolMark tool={tool} />
          <Dialog.Title>{row.project} / {tool.name}</Dialog.Title>
        </div>
        <Dialog.Close className={h.close} aria-label="Close details"><X size={18} /></Dialog.Close>
      </div>
      <Dialog.Description className={s.muted + " mt-2 mb-5"}>
        {row.pc}{row.last_active && <> · <time dateTime={row.last_active}>{stamp(row.last_active, tz)} {tz}</time></>}
      </Dialog.Description>
      <div className={h.item}>
        <span>{row.models.length === 1 ? "Model" : "Models"}</span>
        <strong>{row.models.map(modelName).join(", ") || "—"}</strong>
      </div>
      <TokenKinds counts={{ ...row.counts, tokens: row.tokens }} />
      <div className={h.item}><span>Total tokens</span><strong>{int(row.tokens)}</strong></div>
      <div className={h.item}><span>Est. API equivalent</span><strong>{api}</strong></div>
      <p className={h.note}>
        Totals reflect the current selection. {missing && "Models without a price are excluded. "}
        The estimate uses listed API rates. Your bill may differ.
      </p>
      {!viewOnly && row.own && <div className={h.chat}><Chat id={row.session_id} pc={row.pc} /></div>}
    </>
  );
}
