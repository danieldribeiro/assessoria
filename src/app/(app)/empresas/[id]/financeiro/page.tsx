import { ChevronRight, FileText } from "lucide-react";
import Link from "next/link";
import { classeBotao } from "@/components/ui";
import { carregarBaseFinanceira } from "@/lib/financeiro/consultas";
import { TelaFinanceiro } from "./tela";

export async function generateMetadata({ params }: PageProps<"/empresas/[id]/financeiro">) {
  const { id } = await params;
  const { empresa } = await carregarBaseFinanceira(id);
  return { title: `Financeiro · ${empresa.nome}` };
}

export default async function PaginaFinanceiro({ params, searchParams }: PageProps<"/empresas/[id]/financeiro">) {
  const { id } = await params;
  const busca = await searchParams;
  const valor = (k: string) => (typeof busca[k] === "string" ? (busca[k] as string) : undefined);
  const dados = await carregarBaseFinanceira(id);
  const { empresa } = dados;

  return (
    <>
      <div className="mb-6">
        <Link
          href={`/empresas/${empresa.id}`}
          className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900"
        >
          {empresa.nome}
          <ChevronRight className="size-3.5" />
        </Link>
        <div className="mt-0.5 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Financeiro</h1>
          <Link href={`/empresas/${empresa.id}/relatorio-mensal`} className={classeBotao("secundario")}>
            <FileText />
            Relatório do mês
          </Link>
        </div>
        <p className="mt-1 text-sm text-slate-500">
          {dados.naCentral
            ? "Quem tem acesso à central da clínica vê o financeiro. Só lança e edita quem a equipe deixou editar, no card Central da clínica."
            : "Só a equipe vê e lança. Nada daqui aparece na central da clínica."}
        </p>
      </div>

      <TelaFinanceiro dados={dados} valor={valor} caminho={`/empresas/${empresa.id}/financeiro`} />
    </>
  );
}
