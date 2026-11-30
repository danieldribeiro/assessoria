"use client";

import { useLinkStatus } from "next/link";

// Dentro de um <Link>: um girador aparece assim que o clique acontece, enquanto a próxima tela carrega.
export function LinkPendente() {
  const { pending } = useLinkStatus();
  return (
    <span
      aria-hidden
      className={`ml-auto size-3.5 shrink-0 rounded-full border-2 border-slate-300 border-t-marca-600 ${pending ? "animate-spin opacity-100" : "opacity-0"}`}
    />
  );
}
