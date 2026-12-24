-- Carga única de um estado verificado. A origem não fica armazenada no banco.
create function cimento_core.importar_firestore(p_texto text, p_sha256 text)
returns jsonb language plpgsql security invoker set search_path='' as $import$
declare
  dados jsonb;
  revisao bigint;
  resultado jsonb;
  chave text;
begin
  if p_texto is null or encode(sha256(convert_to(p_texto,'UTF8')),'hex') is distinct from p_sha256 then
    raise exception 'Checksum inválido';
  end if;
  dados := p_texto::jsonb;
  foreach chave in array array['orders','customers','stock','stockEntries','notes','movements',
    'receivables','financialAccounts','freightRates','drivers','salespeople','sellerCities',
    'paymentMethods','paymentTerms','paymentRules'] loop
    if jsonb_typeof(dados->chave) is distinct from 'array' then
      raise exception 'Coleção ausente ou inválida %', chave;
    end if;
  end loop;
  select revision into strict revisao from cimento_app.workspace where id for update;
  if exists(select 1 from cimento_core.migracoes_relacionais_log where sha256=p_sha256) then
    return (select resumo from cimento_core.migracoes_relacionais_log where sha256=p_sha256)
      || '{"ja_importado":true}'::jsonb;
  end if;
  if exists(select from cimento_core.configuracoes_operacionais where core_revision>0)
    or exists(select from cimento_core.pedidos) or exists(select from cimento_core.clientes)
    or exists(select from cimento_core.migracoes_relacionais_log) then
    raise exception 'Destino já populado. Use uma base relacional nova para outra origem.';
  end if;
  insert into cimento_app.perfis_importados(usuario,nome,email,perfil,permissoes,atualizado_em)
    select x->>'user',x->>'name',x->>'email',x->>'role',coalesce(x->'permissions','{}'),x->>'updatedAt'
    from jsonb_array_elements(dados->'usersConfig') x;
  dados := dados - 'usersConfig';
  update cimento_app.workspace set revision=revision+1,key_revisions='{}',updated_at=now()
    where id returning revision into revisao;
  perform set_config('cimento.importacao','on',true);
  perform cimento_core.aplicar_estado_relacional(dados,null,revisao);
  perform set_config('cimento.importacao','off',true);
  resultado := cimento_core.validar_integridade_migracao(dados);
  if (resultado->>'integridade_ok')::boolean is not true then
    raise exception 'Divergência na carga' using detail=resultado::text;
  end if;
  insert into cimento_core.migracoes_relacionais_log(origem,sha256,workspace_revision,status,resumo)
    values('firestore',p_sha256,revisao,'sucesso',resultado);
  return resultado;
end $import$;
revoke all on function cimento_core.importar_firestore(text,text) from public,anon,authenticated,service_role,cimento_api;
