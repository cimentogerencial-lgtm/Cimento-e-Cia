-- Filtrar os pedidos antes de projetar itens. Usa o mesmo lock, ACL e
-- paginação de ler_modulo. As movimentações continuam independentes do período.
do $migration$
declare
  corpo text := pg_get_functiondef('cimento_app.ler_modulo(text[],integer,integer,date,text)'::regprocedure);
  alvo text := 'if k=''orderPage'' then';
begin
  if strpos(corpo, alvo)=0 then raise exception 'Contrato de leitura alterado.'; end if;
  corpo := replace(corpo, alvo, $sql$
    if k='orders' and p_dia is not null and p_busca like 'logistica:%' then
      if not (membro.administrator or membro.permissions @> '{"logistica":true}') then
        raise insufficient_privilege using message='Sem acesso à logística.';
      end if;
      if not isfinite(p_dia) or not isfinite(substr(p_busca,11)::date) or substr(p_busca,11)::date < p_dia then
        raise sqlstate '22023' using message='Período inválido.';
      end if;
      select coalesce(jsonb_agg(p.codigo order by p.data_pedido desc,p.codigo desc),'[]') into valor from (
        select codigo,data_pedido from cimento_core.pedidos
        where data_pedido between p_dia and substr(p_busca,11)::date
        order by data_pedido desc,codigo desc limit p_tamanho+1 offset p_inicio
      ) p;
      if jsonb_array_length(valor)>p_tamanho then
        mais:=array_append(mais,k);
        valor:=valor-p_tamanho;
      end if;
      valor:=cimento_core.projetar_pagina('orders',0,null,array(select jsonb_array_elements_text(valor)),null);
      dados:=dados||jsonb_build_object('orders',valor);
    elsif k='orderPage' then$sql$);
  execute corpo;
end $migration$;
