// Perdas de estoque (migração 0027): vencidos, quebras, preparo errado, cortesias. Valorizadas pelo custo do insumo
// gravado quando a perda foi anotada. Regras puras, para a tela e os testes. Valores em centavos.

export const MOTIVOS_PERDA = [
  { valor: "vencido", rotulo: "Vencido" },
  { valor: "quebra", rotulo: "Quebra ou dano" },
  { valor: "preparo", rotulo: "Preparo errado" },
  { valor: "cortesia", rotulo: "Cortesia" },
  { valor: "outro", rotulo: "Outro" },
] as const;
export type MotivoPerda = (typeof MOTIVOS_PERDA)[number]["valor"];
export const rotuloMotivo = (m: string) => MOTIVOS_PERDA.find((x) => x.valor === m)?.rotulo ?? m;

export type Perda = {
  id: string;
  data: string;
  item_id: string;
  quantidade: number;
  motivo: MotivoPerda;
  custo_unitario: number | null;
  observacao: string | null;
  // 0028: perda de produto pronto. As linhas do mesmo produto perdido têm o mesmo grupo; undefined antes da migração.
  produto_id?: string | null;
  produto_quantidade?: number | null;
  grupo?: string | null;
};

export const valorPerda = (p: Pick<Perda, "quantidade" | "custo_unitario">) =>
  p.custo_unitario === null ? 0 : Math.round(p.quantidade * p.custo_unitario * 100);

// Total, total por motivo (na ordem da lista) e quantas perdas ficaram sem valor (insumo sem custo).
export function resumoPerdas(perdas: Pick<Perda, "quantidade" | "custo_unitario" | "motivo">[]) {
  const porMotivo = new Map<string, number>();
  let total = 0;
  let semCusto = 0;
  for (const p of perdas) {
    const v = valorPerda(p);
    total += v;
    if (p.custo_unitario === null) semCusto++;
    porMotivo.set(p.motivo, (porMotivo.get(p.motivo) ?? 0) + v);
  }
  return {
    total,
    semCusto,
    porMotivo: MOTIVOS_PERDA.filter((m) => porMotivo.has(m.valor)).map((m) => ({ motivo: m.valor, rotulo: m.rotulo, valor: porMotivo.get(m.valor)! })),
  };
}

// Perda de produto pronto (0028): uma linha por insumo da ficha, na unidade do insumo (ficha × quantidade perdida).
export function linhasDaPerdaProduto(ficha: { item_id: string; quantidade: number }[], quantidade: number) {
  return ficha
    .map((l) => ({ item_id: l.item_id, quantidade: Math.round(Number(l.quantidade) * quantidade * 1e6) / 1e6 }))
    .filter((l) => l.quantidade > 0);
}

export type EntradaPerdas =
  | { tipo: "insumo"; perda: Perda }
  | {
      tipo: "produto";
      grupo: string;
      produto_id: string;
      produto_quantidade: number;
      data: string;
      motivo: MotivoPerda;
      observacao: string | null;
      linhas: Perda[];
      valor: number;
      semCusto: number;
    };

// Lista da tela: as linhas do mesmo produto perdido viram uma entrada só, na posição da primeira.
export function agruparPerdas(perdas: Perda[]): EntradaPerdas[] {
  const saida: EntradaPerdas[] = [];
  const grupos = new Map<string, Extract<EntradaPerdas, { tipo: "produto" }>>();
  for (const p of perdas) {
    if (!p.grupo || !p.produto_id) {
      saida.push({ tipo: "insumo", perda: p });
      continue;
    }
    let g = grupos.get(p.grupo);
    if (!g) {
      g = {
        tipo: "produto",
        grupo: p.grupo,
        produto_id: p.produto_id,
        produto_quantidade: Number(p.produto_quantidade ?? 0),
        data: p.data,
        motivo: p.motivo,
        observacao: p.observacao,
        linhas: [],
        valor: 0,
        semCusto: 0,
      };
      grupos.set(p.grupo, g);
      saida.push(g);
    }
    g.linhas.push(p);
    g.valor += valorPerda(p);
    if (p.custo_unitario === null) g.semCusto++;
  }
  return saida;
}
