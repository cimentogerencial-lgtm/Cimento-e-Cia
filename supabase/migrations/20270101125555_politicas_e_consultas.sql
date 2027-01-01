-- Cada papel mantém exatamente a disjunção de suas políticas anteriores.
-- authenticated não herda acesso comercial direto, reservado às funções da API.
do $$
declare
  par record;
  quantidade integer := 0;
begin
  for par in
    select base.tablename as tabela, extra.policyname as adicional,
      base.qual as leitura, extra.qual as complemento
    from pg_policies base
    join pg_policies extra using (schemaname, tablename, cmd)
    where base.schemaname='cimento_core' and base.cmd='SELECT'
      and base.policyname='rls_select' and extra.policyname in ('comercial_leitura','comercial_catalogo')
      and base.roles @> array['authenticated','cimento_api']::name[]
      and cardinality(base.roles)=2 and extra.roles=array['cimento_api']::name[]
      and base.permissive='PERMISSIVE' and extra.permissive='PERMISSIVE'
  loop
    execute format('alter policy rls_select on cimento_core.%I to authenticated',par.tabela);
    execute format('alter policy %I on cimento_core.%I using ((%s) or (%s))',
      par.adicional,par.tabela,par.leitura,par.complemento);
    quantidade := quantidade+1;
  end loop;
  if quantidade <> 11 then raise exception 'Políticas de leitura diferentes da base esperada.'; end if;
end $$;

alter policy rls_insert on cimento_core.marcas with check (
  (select cimento_app.rls_allowed('write','operacional')) or (select cimento_app.acesso_comercial())
);
drop policy comercial_marca on cimento_core.marcas;

-- As checagens de distribuição usam os códigos de origem, inclusive no legado sem FK.
create index alocacoes_por_carga on cimento_core.alocacoes_entrada (pedido_codigo,entrada_estoque_id)
  include (quantidade) where tipo='order';
create index entradas_por_transferencia on cimento_core.entradas_estoque (numero_nota)
  include (produto_id,unidade_estoque_id,data_entrada,quantidade) where numero_nota like 'TR-%';
