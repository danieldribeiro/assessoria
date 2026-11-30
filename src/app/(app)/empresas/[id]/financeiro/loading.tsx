// Enquanto o financeiro carrega pela primeira vez (vindo de outra página), um esqueleto no lugar da tela em branco.
export default function CarregandoFinanceiro() {
  return (
    <div aria-busy="true" aria-label="Carregando o financeiro" className="animate-pulse space-y-6">
      <div className="space-y-2">
        <div className="h-4 w-32 rounded bg-slate-200" />
        <div className="h-7 w-48 rounded bg-slate-200" />
      </div>
      <div className="lg:grid lg:grid-cols-[12.5rem_minmax(0,1fr)] lg:gap-8">
        <div className="hidden space-y-2 lg:block">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="h-8 rounded-lg bg-slate-100" />
          ))}
        </div>
        <div className="space-y-4">
          <div className="h-10 w-72 rounded-lg bg-slate-100" />
          <div className="h-64 rounded-xl bg-slate-100" />
        </div>
      </div>
    </div>
  );
}
