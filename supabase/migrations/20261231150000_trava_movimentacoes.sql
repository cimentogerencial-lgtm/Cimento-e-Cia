-- O salvamento unitário inicializava o mapa anterior de entradas com {}.
-- Carregue apenas os códigos enviados sob o mesmo bloqueio de revisão dos pedidos.
do $migration$
declare
  corpo text := pg_get_functiondef('cimento_app.cimento_api_save(bigint,jsonb,text)'::regprocedure);
  alvo text := 'if chave=''orders'' then';
begin
  if regexp_count(corpo, alvo) <> 1 then
    raise exception 'Contrato de leitura da gravação unitária alterado.';
  end if;
  execute replace(corpo, alvo, 'if chave in (''orders'',''stockEntries'') then');
end $migration$;
